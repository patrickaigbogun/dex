import path from 'node:path';

const UNSAFE_SCHEME_PREFIXES = ['javascript:', 'data:', 'vbscript:'] as const;
const PROTOCOL_RELATIVE_PREFIXES = ['//', '/\\', '\\/', '\\\\'] as const;

/**
 * Strips leading/embedded C0 control characters and whitespace, then rejects
 * dangerous schemes (`javascript:`, `data:`, `vbscript:`) and protocol-relative
 * or backslash bypass prefixes (`//`, `/\`, `\/`, `\\`).
 */
export function hasUnsafeUrlScheme(raw: string): boolean {
	if (!raw || typeof raw !== 'string') {
		return false;
	}
	const normalized = raw
		.replace(/^[\u0000-\u0020\u007f\s]+/, '')
		.replace(/[\u0000-\u0020\u007f\s]+/g, '')
		.toLowerCase();

	for (const prefix of PROTOCOL_RELATIVE_PREFIXES) {
		if (normalized.startsWith(prefix)) {
			return true;
		}
	}
	for (const scheme of UNSAFE_SCHEME_PREFIXES) {
		if (normalized.startsWith(scheme)) {
			return true;
		}
	}
	return false;
}

/**
 * Allows relative paths (excluding `//`, `/\`, `\/`, `\\`) or explicit `http:` / `https:` URLs.
 */
export function isSafeHttpUrl(raw: string): boolean {
	if (!raw || typeof raw !== 'string') {
		return false;
	}
	if (/[\u0000-\u001f\u007f]/.test(raw)) {
		return false;
	}
	const trimmed = raw.trim();
	if (!trimmed) {
		return false;
	}
	if (hasUnsafeUrlScheme(trimmed)) {
		return false;
	}

	const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);
	if (!hasScheme) {
		return true;
	}

	try {
		const parsed = new URL(trimmed);
		return parsed.protocol === 'http:' || parsed.protocol === 'https:';
	} catch {
		return false;
	}
}

/**
 * Validates that `relPath` is a safe relative path (no null bytes, backslashes,
 * leading `/`, or `..` traversal) and returns the resolved path inside `baseDir`.
 */
export function assertSafeRelativePath(baseDir: string, relPath: string): string {
	if (typeof relPath !== 'string' || relPath.length === 0) {
		throw new Error('Invalid relative path: path must be a non-empty string.');
	}
	if (relPath.includes('\0')) {
		throw new Error('Invalid relative path: null bytes are not allowed.');
	}
	if (relPath.includes('\\')) {
		throw new Error(`Invalid relative path "${relPath}": backslashes are not allowed.`);
	}
	if (relPath.startsWith('/')) {
		throw new Error(`Invalid relative path "${relPath}": leading slash is not allowed.`);
	}

	const segments = relPath.split('/');
	if (segments.includes('..')) {
		throw new Error(`Invalid relative path "${relPath}": path traversal ("..") is not allowed.`);
	}

	const resolvedBase = path.resolve(baseDir);
	const resolvedTarget = path.resolve(resolvedBase, relPath);
	const basePrefix = resolvedBase.endsWith(path.sep) ? resolvedBase : `${resolvedBase}${path.sep}`;

	if (!resolvedTarget.startsWith(basePrefix)) {
		throw new Error(`Invalid relative path "${relPath}": resolved path escapes base directory.`);
	}

	return resolvedTarget;
}
