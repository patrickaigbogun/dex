/**
 * Lazily reads an environment variable from `Bun.env` (falling back to `process.env`).
 */
export function lazyEnv(key: string): string | undefined {
	const bunVal = typeof Bun !== 'undefined' ? Bun.env?.[key] : undefined;
	if (bunVal !== undefined) {
		return bunVal;
	}
	if (typeof process !== 'undefined' && process.env) {
		return process.env[key];
	}
	return undefined;
}

/**
 * Resolves a value provided directly as a string, via a getter function, or by
 * falling back to `lazyEnv(envKey)`.
 */
export function resolveValueOrEnv(
	value: string | (() => string | undefined) | undefined,
	envKey: string
): string | undefined {
	const resolved = typeof value === 'function' ? value() : value;
	if (resolved !== undefined && resolved !== '') {
		return resolved;
	}
	return lazyEnv(envKey);
}
