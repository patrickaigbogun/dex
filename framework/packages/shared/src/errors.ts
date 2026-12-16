export const DEFAULT_DEX_SITE_URL = 'https://framework.dexx.systems';

export function getDexSiteUrl(): string {
	const raw = process.env.DEX_SITE_URL?.trim();
	const base = raw && raw.length > 0 ? raw : DEFAULT_DEX_SITE_URL;
	return base.replace(/\/+$/, '');
}

export function getDexDocsBaseUrl(): string {
	const raw = process.env.DEX_DOCS_URL?.trim();
	const base = raw && raw.length > 0 ? raw : `${getDexSiteUrl()}/docs`;
	return base.replace(/\/+$/, '');
}

export function dexDocsUrl(subpath?: string): string {
	const base = getDexDocsBaseUrl();
	if (!subpath) return base;
	const docPath = subpath.startsWith('/') ? subpath : `/${subpath}`;
	return `${base}${docPath}`;
}

export const DEX_DOCS_BASE_URL = dexDocsUrl();

export interface DexErrorOptions {
	message: string;
	fix?: string;
	docsPath?: string;
	cause?: unknown;
}

/**
 * Creates a standardized Dex `Error` with optional `Fix:` / `Docs:` guidance and `{ cause }`.
 */
export function formatDexError(opts: DexErrorOptions): Error {
	const lines = [opts.message];
	if (opts.fix) {
		lines.push(`Fix: ${opts.fix}`);
	}
	if (opts.docsPath) {
		lines.push(`Docs: ${dexDocsUrl(opts.docsPath)}`);
	}
	const message = lines.join('\n');
	return opts.cause !== undefined ? new Error(message, { cause: opts.cause }) : new Error(message);
}

/**
 * Creates an actionable error when an optional peer dependency is missing.
 */
export function missingPeerDepError(pkgName: string, feature: string): Error {
	return formatDexError({
		message: `Missing optional dependency '${pkgName}' required for ${feature}.`,
		fix: `Run 'dex construct' or 'bun add ${pkgName}'.`,
	});
}
