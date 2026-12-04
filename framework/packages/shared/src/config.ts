import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { formatDexError } from './errors';

export interface LoadConfigOptions {
	docsPath?: string;
	label?: string;
}

export interface LoadedConfigFile<T = Record<string, unknown>> {
	path: string;
	config: T;
}

/**
 * Checks each candidate config path under `rootDir` in order and loads the first match.
 * Parses `.json` via `Bun.file(p).text()` and dynamically imports `.ts/.js/.mjs/.cjs`
 * modules with a cache-busting query string, unwrapping `default`, `dexConfig`, or `config`.
 * Returns `null` if no candidate file exists; throws via `formatDexError` if loading fails.
 */
export async function loadConfigFile<T = Record<string, unknown>>(
	rootDir: string,
	candidates: readonly string[],
	opts?: LoadConfigOptions
): Promise<LoadedConfigFile<T> | null> {
	for (const candidate of candidates) {
		const p = path.resolve(rootDir, candidate);
		if (!existsSync(p)) {
			continue;
		}
		try {
			if (!statSync(p).isFile()) {
				continue;
			}
		} catch {
			continue;
		}

		const isJson = p.toLowerCase().endsWith('.json');
		try {
			let config: unknown;
			if (isJson) {
				config = JSON.parse(await readFile(p, 'utf8'));
			} else {
				const mod: Record<string, unknown> | undefined = await import(
					`${pathToFileURL(p).href}?t=${Date.now()}`
				);
				if (mod && 'default' in mod) {
					config = mod.default;
				} else if (mod && 'dexConfig' in mod) {
					config = mod.dexConfig;
				} else if (mod && 'config' in mod) {
					config = mod.config;
				} else if (mod && 'adaptersConfig' in mod) {
					config = mod.adaptersConfig;
				} else {
					config = mod ?? {};
				}
			}
			if (config === null || typeof config !== 'object' || Array.isArray(config)) {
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
