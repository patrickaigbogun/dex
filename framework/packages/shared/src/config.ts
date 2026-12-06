import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { types } from 'node:util';
import { formatDexError } from './errors';

export interface LoadConfigOptions {
	docsPath?: string;
	label?: string;
	exportKeys?: readonly string[];
}

export interface LoadedConfigFile<T = Record<string, unknown>> {
	path: string;
	config: T;
}

/**
 * Checks each candidate config path under `rootDir` in order and loads the first match.
 * Parses `.json` via `readFile` and dynamically imports `.ts/.js/.mjs/.cjs` modules with
 * an `mtimeMs`-based cache-busting query string, returning the first matching export from
 * `opts.exportKeys` (default `['default']`).
 * Returns `null` if no candidate file exists; throws via `formatDexError` if loading fails.
 */
export async function loadConfigFile<T = Record<string, unknown>>(
	rootDir: string,
	candidates: readonly string[],
	opts?: LoadConfigOptions
): Promise<LoadedConfigFile<T> | null> {
	const exportKeys = opts?.exportKeys ?? ['default'];

	for (const candidate of candidates) {
		const p = path.resolve(rootDir, candidate);
		if (!existsSync(p)) {
			continue;
		}
		let mtimeMs: number | undefined;
		try {
			const st = statSync(p);
			if (!st.isFile()) {
				continue;
			}
			mtimeMs = st.mtimeMs;
		} catch {
			continue;
		}

		const isJson = p.toLowerCase().endsWith('.json');
		try {
			let config: unknown;
			if (isJson) {
				config = JSON.parse(await readFile(p, 'utf8'));
			} else {
				const cacheKey = mtimeMs !== undefined ? mtimeMs : Date.now();
				const mod: Record<string, unknown> | undefined = await import(
					`${pathToFileURL(p).href}?t=${cacheKey}`
				);
				let matched = false;
				if (mod && typeof mod === 'object') {
					for (const key of exportKeys) {
						if (key in mod && mod[key] !== undefined) {
							config = mod[key];
							matched = true;
							break;
						}
					}
				}
				if (!matched) {
					const expected =
						exportKeys.length > 0
							? exportKeys.map((k) => `'${k}'`).join(', ')
							: 'a valid export';
					throw new Error(`Configuration module must export ${expected}.`);
				}
			}
			if (
				config === null ||
				typeof config !== 'object' ||
				Array.isArray(config) ||
				types.isModuleNamespaceObject(config)
			) {
				throw new Error('Configuration must export a plain JSON object.');
			}
			return {
				path: p,
				config: config as T,
			};
		} catch (err) {
			const prefix = opts?.label ? `[${opts.label}] ` : '';
			const causeMessage = err instanceof Error ? err.message : String(err);
			throw formatDexError({
				message: `${prefix}Failed to load config at "${p}": ${causeMessage}`,
				fix: isJson
					? 'Verify the JSON syntax in this configuration file.'
					: 'Verify the file has valid syntax, all imports resolve, and it exports a valid config object.',
				docsPath: opts?.docsPath,
				cause: err,
			});
		}
	}

	return null;
}
