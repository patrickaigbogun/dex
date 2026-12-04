export const DEX_DOCS_BASE_URL = 'https://framework.dexx.systems/docs';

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
		const base = DEX_DOCS_BASE_URL.replace(/\/+$/, '');
		const docPath = opts.docsPath.startsWith('/') ? opts.docsPath : `/${opts.docsPath}`;
		lines.push(`Docs: ${base}${docPath}`);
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
