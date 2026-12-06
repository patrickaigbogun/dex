import { lstatSync, realpathSync } from 'node:fs';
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

export interface SafeRelativePathOptions {
	allowRoot?: boolean;
}

function canonicalizeWithNearestAncestor(targetPath: string): string {
	const resolved = path.resolve(targetPath);
	const remainder: string[] = [];
	let current = resolved;

	while (true) {
		try {
			const real = realpathSync(current);
			return remainder.length > 0 ? path.join(real, ...remainder.reverse()) : real;
		} catch (err: any) {
			if (err?.code !== 'ENOENT') {
				throw err;
			}
			// Reject dangling symlinks rather than walking past them to an ancestor
			try {
				if (lstatSync(current).isSymbolicLink()) {
					throw new Error(`Invalid path "${targetPath}": unresolvable symbolic link.`);
				}
			} catch (lstatErr: any) {
				if (lstatErr?.code !== 'ENOENT') {
					throw lstatErr;
				}
			}
			const parent = path.dirname(current);
			if (parent === current) {
				return resolved;
			}
			remainder.push(path.basename(current));
			current = parent;
		}
	}
}

/**
 * Validates that `relPath` is a safe relative path (no null bytes, backslashes,
 * leading `/`, `..` traversal, or symlink escapes) and returns the canonicalized
 * path inside `rootDir`. Rejects paths equal to `rootDir` (such as `.`) unless
 * `allowRoot` is `true`.
 */
export function assertSafeRelativePath(
	rootDir: string,
	relPath: string,
	opts?: SafeRelativePathOptions | boolean
): string {
	if (typeof rootDir !== 'string' || rootDir.length === 0) {
		throw new Error('Invalid root directory: path must be a non-empty string.');
	}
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

	const allowRoot = typeof opts === 'boolean' ? opts : (opts?.allowRoot ?? false);
	const canonicalRoot = canonicalizeWithNearestAncestor(rootDir);
	const resolvedTarget = path.resolve(canonicalRoot, relPath);
	const canonicalTarget = canonicalizeWithNearestAncestor(resolvedTarget);

	if (canonicalTarget === canonicalRoot) {
		if (allowRoot) {
			return canonicalRoot;
		}
		throw new Error(
			`Invalid relative path "${relPath}": resolved path escapes base directory (root path is not allowed).`
		);
	}

	const rootPrefix = canonicalRoot.endsWith(path.sep) ? canonicalRoot : `${canonicalRoot}${path.sep}`;
	if (!canonicalTarget.startsWith(rootPrefix)) {
		throw new Error(`Invalid relative path "${relPath}": resolved path escapes base directory.`);
	}

	return canonicalTarget;
}
