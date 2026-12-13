import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
	DEX_DOCS_BASE_URL,
	assertSafeRelativePath,
	formatDexError,
	hasUnsafeUrlScheme,
	isSafeHttpUrl,
	lazyEnv,
	loadConfigFile,
	missingPeerDepError,
	resolveValueOrEnv,
} from '../src/index';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'dex-shared-test-'): string {
	const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		rmSync(dir, { recursive: true, force: true });
	}
});

describe('@dex/shared env helpers', () => {
	it('lazyEnv reads Bun.env lazily and reflects mutations', () => {
		const key = 'DEX_SHARED_TEST_LAZY_ENV';
		const prev = Bun.env[key];
		delete Bun.env[key];
		try {
			expect(lazyEnv(key)).toBeUndefined();
			Bun.env[key] = 'first-value';
			expect(lazyEnv(key)).toBe('first-value');
			Bun.env[key] = 'updated-value';
			expect(lazyEnv(key)).toBe('updated-value');
			delete Bun.env[key];
			expect(lazyEnv(key)).toBeUndefined();
		} finally {
			if (prev === undefined) {
				delete Bun.env[key];
			} else {
				Bun.env[key] = prev;
			}
		}
	});

	it('lazyEnv reads variables set via process.env', () => {
		const key = 'DEX_SHARED_TEST_PROCESS_FALLBACK';
		const prevProc = process.env[key];
		delete process.env[key];
		try {
			expect(lazyEnv(key)).toBeUndefined();
			process.env[key] = 'from-process-env';
			expect(lazyEnv(key)).toBe('from-process-env');
		} finally {
			if (prevProc === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = prevProc;
			}
		}
	});

	it('resolveValueOrEnv resolves explicit string, lazy getter override, or env fallback', () => {
		const key = 'DEX_SHARED_TEST_RESOLVE_ENV';
		const prev = Bun.env[key];
		Bun.env[key] = 'from-env';
		try {
			expect(resolveValueOrEnv('explicit-str', key)).toBe('explicit-str');

			let dynamic = 'initial-getter';
			const getter = () => dynamic;
			expect(resolveValueOrEnv(getter, key)).toBe('initial-getter');
			dynamic = 'updated-getter';
			expect(resolveValueOrEnv(getter, key)).toBe('updated-getter');

			expect(resolveValueOrEnv(undefined, key)).toBe('from-env');
			expect(resolveValueOrEnv(() => undefined, key)).toBe('from-env');

			delete Bun.env[key];
			expect(resolveValueOrEnv(undefined, key)).toBeUndefined();
		} finally {
			if (prev === undefined) {
				delete Bun.env[key];
			} else {
				Bun.env[key] = prev;
			}
		}
	});
});

describe('@dex/shared error helpers', () => {
	it('exports DEX_DOCS_BASE_URL', () => {
		expect(DEX_DOCS_BASE_URL).toBe('https://framework.dexx.systems/docs');
	});

	it('formatDexError formats message, Fix, Docs, and preserves cause', () => {
		const rootCause = new Error('ENOENT');
		const err = formatDexError({
			message: 'Could not read config',
			fix: 'Create config/core/index.ts',
			docsPath: 'configuration',
			cause: rootCause,
		});

		expect(err).toBeInstanceOf(Error);
		expect(err.cause).toBe(rootCause);
		expect(err.message).toContain('Could not read config');
		expect(err.message).toContain('Fix: Create config/core/index.ts');
		expect(err.message).toContain('Docs: https://framework.dexx.systems/docs/configuration');

		const leadingSlash = formatDexError({
			message: 'Broken route',
			docsPath: '/routing',
		});
		expect(leadingSlash.message).toContain('Docs: https://framework.dexx.systems/docs/routing');
		expect(leadingSlash.message).not.toContain('Fix:');
	});

	it('missingPeerDepError produces actionable dex construct and bun add guidance', () => {
		const err = missingPeerDepError('drizzle-orm', 'database adapter');
		expect(err).toBeInstanceOf(Error);
		expect(err.message).toContain('drizzle-orm');
		expect(err.message).toContain('database adapter');
		expect(err.message).toContain('dex construct');
		expect(err.message).toContain('bun add drizzle-orm');
	});
});

describe('@dex/shared loadConfigFile', () => {
	it('returns null when no candidate files exist', async () => {
		const dir = makeTempDir();
		// Directory with candidate name should be ignored
		mkdirSync(path.join(dir, 'config', 'core', 'index.json'), { recursive: true });
		const result = await loadConfigFile(dir, ['config/core/index.ts', 'config/core/index.json']);
		expect(result).toBeNull();
	});

	it('loads valid JSON config and respects candidate order', async () => {
		const dir = makeTempDir();
		writeFileSync(path.join(dir, 'second.json'), JSON.stringify({ port: 9999 }), 'utf8');
		writeFileSync(path.join(dir, 'first.json'), JSON.stringify({ port: 4100, name: 'dex' }), 'utf8');

		const result = await loadConfigFile<{ port: number; name: string }>(dir, [
			'missing.ts',
			'first.json',
			'second.json',
		]);

		expect(result).not.toBeNull();
		expect(result!.path).toBe(path.join(dir, 'first.json'));
		expect(result!.config).toEqual({ port: 4100, name: 'dex' });
	});

	it('loads valid TS/JS configs unwrapping default, dexConfig, config, or module', async () => {
		const dir1 = makeTempDir();
		mkdirSync(path.join(dir1, 'config', 'core'), { recursive: true });
		writeFileSync(path.join(dir1, 'config/core/index.ts'), `export default { mode: 'spa', port: 3001 };\n`, 'utf8');
		const res1 = await loadConfigFile<{ mode: string; port: number }>(dir1, ['config/core/index.ts']);
		expect(res1?.config).toEqual({ mode: 'spa', port: 3001 });

		const dir2 = makeTempDir();
		mkdirSync(path.join(dir2, 'config', 'core'), { recursive: true });
		writeFileSync(path.join(dir2, 'config/core/index.ts'), `export const dexConfig = { port: 3002 };\n`, 'utf8');
		const res2 = await loadConfigFile<{ port: number }>(dir2, ['config/core/index.ts'], {
			exportKeys: ['default', 'dexConfig', 'config', 'adaptersConfig'],
		});
		expect(res2?.config).toEqual({ port: 3002 });

		const dir3 = makeTempDir();
		mkdirSync(path.join(dir3, 'config', 'core'), { recursive: true });
		writeFileSync(path.join(dir3, 'config/core/index.mjs'), `export const config = { port: 3003 };\n`, 'utf8');
		const res3 = await loadConfigFile<{ port: number }>(dir3, ['config/core/index.mjs'], {
			exportKeys: ['default', 'dexConfig', 'config', 'adaptersConfig'],
		});
		expect(res3?.config).toEqual({ port: 3003 });

		const dir4 = makeTempDir();
		writeFileSync(path.join(dir4, 'config.cjs'), `module.exports = { port: 3004 };\n`, 'utf8');
		const res4 = await loadConfigFile<{ port: number }>(dir4, ['config.cjs']);
		expect(res4?.config).toEqual({ port: 3004 });

		const dir5 = makeTempDir();
		writeFileSync(
			path.join(dir5, 'adapters.config.ts'),
			`export const adaptersConfig = { db: { driver: 'sqlite' } };\n`,
			'utf8'
		);
		const res5 = await loadConfigFile<{ db: { driver: string } }>(dir5, ['adapters.config.ts'], {
			exportKeys: ['default', 'dexConfig', 'config', 'adaptersConfig'],
		});
		expect(res5?.config).toEqual({ db: { driver: 'sqlite' } });
	});

	it('rejects ModuleNamespaceObject and missing expected exports', async () => {
		const dir1 = makeTempDir();
		mkdirSync(path.join(dir1, 'config', 'core'), { recursive: true });
		writeFileSync(path.join(dir1, 'config/core/index.ts'), `export const unrelated = { port: 4000 };\n`, 'utf8');
		await expect(loadConfigFile(dir1, ['config/core/index.ts'])).rejects.toThrow(
			/Configuration module must export 'default'/
		);

		const dir2 = makeTempDir();
		mkdirSync(path.join(dir2, 'config', 'core'), { recursive: true });
		writeFileSync(path.join(dir2, 'config/core/index.ts'), `export const unrelated = { port: 4000 };\n`, 'utf8');
		await expect(
			loadConfigFile(dir2, ['config/core/index.ts'], { exportKeys: ['dexConfig', 'config'] })
		).rejects.toThrow(/Configuration module must export 'dexConfig', 'config'/);

		const dir3 = makeTempDir();
		mkdirSync(path.join(dir3, 'config', 'core'), { recursive: true });
		writeFileSync(path.join(dir3, 'config/core/target.ts'), `export const port = 4001;\n`, 'utf8');
		writeFileSync(
			path.join(dir3, 'config/core/index.ts'),
			`import * as ns from './target.ts';\nexport default ns;\n`,
			'utf8'
		);
		await expect(loadConfigFile(dir3, ['config/core/index.ts'])).rejects.toThrow(
			/Configuration must export a plain JSON object/
		);
	});

	it('rejects non-object config exports and JSON primitives/arrays', async () => {
		const cases: Array<{ filename: string; content: string }> = [
			{ filename: 'null-default.ts', content: `export default null;\n` },
			{ filename: 'str-default.ts', content: `export default 'str';\n` },
			{ filename: 'null.json', content: `null\n` },
			{ filename: 'array.json', content: `[1, 2]\n` },
		];

		for (const { filename, content } of cases) {
			const dir = makeTempDir();
			writeFileSync(path.join(dir, filename), content, 'utf8');
			await expect(loadConfigFile(dir, [filename])).rejects.toThrow(
				/Configuration must export a plain JSON object/
			);
		}
	});

	it('throws formatted DexError on broken JSON config', async () => {
		const dir = makeTempDir();
		mkdirSync(path.join(dir, 'config', 'core'), { recursive: true });
		const cfgPath = path.join(dir, 'config', 'core', 'index.json');
		writeFileSync(cfgPath, '{ invalid json', 'utf8');

		let caught: unknown;
		try {
			await loadConfigFile(dir, ['config/core/index.json'], {
				label: 'dex-core',
				docsPath: '/configuration',
			});
		} catch (err) {
			caught = err;
		}

		expect(caught).toBeInstanceOf(Error);
		const error = caught as Error;
		expect(error.message).toContain('[dex-core]');
		expect(error.message).toContain(cfgPath);
		expect(error.message).toContain('Fix:');
		expect(error.message).toContain('Docs: https://framework.dexx.systems/docs/configuration');
		expect(error.cause).toBeInstanceOf(SyntaxError);
	});

	it('throws formatted DexError on broken TS config', async () => {
		const dir = makeTempDir();
		mkdirSync(path.join(dir, 'config', 'core'), { recursive: true });
		const cfgPath = path.join(dir, 'config', 'core', 'index.ts');
		writeFileSync(cfgPath, `throw new Error('boom in config');\n`, 'utf8');

		let caught: unknown;
		try {
			await loadConfigFile(dir, ['config/core/index.ts'], {
				label: 'dex-router',
				docsPath: 'configuration',
			});
		} catch (err) {
			caught = err;
		}

		expect(caught).toBeInstanceOf(Error);
		const error = caught as Error;
		expect(error.message).toContain('[dex-router]');
		expect(error.message).toContain(cfgPath);
		expect(error.message).toContain('boom in config');
		expect(error.message).toContain('Fix:');
		expect(error.message).toContain('Docs: https://framework.dexx.systems/docs/configuration');
		expect(error.cause).toBeInstanceOf(Error);
	});
});

describe('@dex/shared safety helpers', () => {
	it('hasUnsafeUrlScheme catches dangerous schemes, control chars, and protocol-relative/backslash bypasses', () => {
		expect(hasUnsafeUrlScheme('javascript:alert(1)')).toBe(true);
		expect(hasUnsafeUrlScheme('JAVASCRIPT:alert(1)')).toBe(true);
		expect(hasUnsafeUrlScheme('data:text/html,<script>alert(1)</script>')).toBe(true);
		expect(hasUnsafeUrlScheme('vbscript:msgbox(1)')).toBe(true);
		expect(hasUnsafeUrlScheme('\x00\x1f  javascript:alert(1)')).toBe(true);
		expect(hasUnsafeUrlScheme('java\tscript:alert(1)')).toBe(true);
		expect(hasUnsafeUrlScheme('da\x01ta:text/html,hi')).toBe(true);
		expect(hasUnsafeUrlScheme('//evil.com')).toBe(true);
		expect(hasUnsafeUrlScheme('/\\evil.com')).toBe(true);
		expect(hasUnsafeUrlScheme('\\/evil.com')).toBe(true);
		expect(hasUnsafeUrlScheme('\\\\evil.com')).toBe(true);
		expect(hasUnsafeUrlScheme('\x00\\\\evil.com')).toBe(true);
		expect(hasUnsafeUrlScheme('\x01\\/evil.com')).toBe(true);
		expect(hasUnsafeUrlScheme('  /\\evil.com')).toBe(true);

		expect(hasUnsafeUrlScheme('https://framework.dexx.systems/docs')).toBe(false);
		expect(hasUnsafeUrlScheme('http://localhost:3000/api')).toBe(false);
		expect(hasUnsafeUrlScheme('/safe/path')).toBe(false);
		expect(hasUnsafeUrlScheme('relative/path')).toBe(false);
		expect(hasUnsafeUrlScheme('mailto:hi@dex.dev')).toBe(false);
	});

	it('isSafeHttpUrl allows relative paths and http/https URLs while rejecting unsafe URLs', () => {
		expect(isSafeHttpUrl('https://framework.dexx.systems/docs')).toBe(true);
		expect(isSafeHttpUrl('http://localhost:3000/test?a=1#b')).toBe(true);
		expect(isSafeHttpUrl('/dashboard')).toBe(true);
		expect(isSafeHttpUrl('docs/getting-started')).toBe(true);
		expect(isSafeHttpUrl('./local')).toBe(true);
		expect(isSafeHttpUrl('?page=2')).toBe(true);
		expect(isSafeHttpUrl('#section')).toBe(true);

		expect(isSafeHttpUrl('')).toBe(false);
		expect(isSafeHttpUrl('   ')).toBe(false);
		expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
		expect(isSafeHttpUrl('data:text/plain,hi')).toBe(false);
		expect(isSafeHttpUrl('vbscript:x')).toBe(false);
		expect(isSafeHttpUrl('ftp://example.com')).toBe(false);
		expect(isSafeHttpUrl('file:///etc/passwd')).toBe(false);
		expect(isSafeHttpUrl('mailto:test@example.com')).toBe(false);
		expect(isSafeHttpUrl('//evil.com')).toBe(false);
		expect(isSafeHttpUrl('/\\evil.com')).toBe(false);
		expect(isSafeHttpUrl('\\/evil.com')).toBe(false);
		expect(isSafeHttpUrl('\\\\evil.com')).toBe(false);
		expect(isSafeHttpUrl('\x00https://example.com')).toBe(false);
		expect(isSafeHttpUrl('ht\ttp://example.com')).toBe(false);
	});

	it('assertSafeRelativePath accepts valid relative paths and rejects traversal/unsafe inputs', () => {
		const baseDir = realpathSync(makeTempDir());

		expect(assertSafeRelativePath(baseDir, 'app.ts')).toBe(path.join(baseDir, 'app.ts'));
		expect(assertSafeRelativePath(baseDir, 'src/routes/index.tsx')).toBe(
			path.join(baseDir, 'src/routes/index.tsx')
		);
		expect(assertSafeRelativePath(baseDir, './nested/file..v2.ts')).toBe(
			path.join(baseDir, 'nested/file..v2.ts')
		);
		expect(assertSafeRelativePath(baseDir, '.env.local')).toBe(path.join(baseDir, '.env.local'));

		expect(() => assertSafeRelativePath(baseDir, '')).toThrow(/non-empty string/i);
		expect(() => assertSafeRelativePath(baseDir, 'foo\0bar.ts')).toThrow(/null/i);
		expect(() => assertSafeRelativePath(baseDir, 'foo\\bar.ts')).toThrow(/backslash/i);
		expect(() => assertSafeRelativePath(baseDir, '..\\secret.txt')).toThrow(/backslash/i);
		expect(() => assertSafeRelativePath(baseDir, '/etc/passwd')).toThrow(/leading slash/i);
		expect(() => assertSafeRelativePath(baseDir, '..')).toThrow(/traversal/i);
		expect(() => assertSafeRelativePath(baseDir, '../outside.txt')).toThrow(/traversal/i);
		expect(() => assertSafeRelativePath(baseDir, 'src/../../outside.txt')).toThrow(/traversal/i);
		expect(() => assertSafeRelativePath(baseDir, 'src/../file.ts')).toThrow(/traversal/i);
		expect(() => assertSafeRelativePath(baseDir, '.')).toThrow(/escapes base directory/i);
		expect(() => assertSafeRelativePath(baseDir, '.', { allowRoot: false })).toThrow(/root path is not allowed/i);
		expect(assertSafeRelativePath(baseDir, '.', { allowRoot: true })).toBe(baseDir);
		expect(() => assertSafeRelativePath(baseDir, 'a/..')).toThrow(/traversal/i);
	});

	it('assertSafeRelativePath rejects symlink escapes and dangling symlinks', () => {
		const outer = makeTempDir();
		const rootDir = path.join(outer, 'workspace');
		const outsideDir = path.join(outer, 'outside');
		mkdirSync(rootDir, { recursive: true });
		mkdirSync(outsideDir, { recursive: true });
		writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret', 'utf8');
		writeFileSync(path.join(rootDir, 'inside.txt'), 'ok', 'utf8');

		symlinkSync(outsideDir, path.join(rootDir, 'escape-dir'));
		symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(rootDir, 'escape-file.txt'));
		symlinkSync(path.join(outsideDir, 'missing.txt'), path.join(rootDir, 'dangling-outside'));
		symlinkSync(path.join(rootDir, 'nonexistent'), path.join(rootDir, 'dangling-inside'));

		const canonicalRoot = realpathSync(rootDir);
		expect(assertSafeRelativePath(rootDir, 'inside.txt')).toBe(path.join(canonicalRoot, 'inside.txt'));
		expect(assertSafeRelativePath(rootDir, '.', { allowRoot: true })).toBe(canonicalRoot);
		expect(() => assertSafeRelativePath(rootDir, '.', { allowRoot: false })).toThrow(/root path is not allowed/i);

		expect(() => assertSafeRelativePath(rootDir, 'escape-dir/secret.txt')).toThrow(/escapes base directory/i);
		expect(() => assertSafeRelativePath(rootDir, 'escape-dir/new-file.txt')).toThrow(/escapes base directory/i);
		expect(() => assertSafeRelativePath(rootDir, 'escape-file.txt')).toThrow(/escapes base directory/i);
		expect(() => assertSafeRelativePath(rootDir, 'dangling-outside')).toThrow(/unresolvable symbolic link/i);
		expect(() => assertSafeRelativePath(rootDir, 'dangling-inside')).toThrow(/unresolvable symbolic link/i);
		expect(() => assertSafeRelativePath(rootDir, 'dangling-inside/nested.txt')).toThrow(
			/unresolvable symbolic link/i
		);
	});
});
