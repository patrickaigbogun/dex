export const DEV_RELOAD_SCRIPT = [
	'\t<script>',
	'\t\t(() => {',
	'\t\t\ttry {',
	"\t\t\t\tconst es = new EventSource('/__dev/reload')",
	"\t\t\t\tes.addEventListener('reload', () => location.reload())",
	'\t\t\t} catch {}',
	'\t\t})()',
	'\t</script>',
].join('\n')

/**
 * Inject the live-reload `<script>` into HTML before `</body>` unless already present.
 */
export function injectDevReloadScript(html: string): string {
	if (/\/__dev\/reload/.test(html)) return html
	if (/<\/body>/i.test(html)) {
		return html.replace(/<\/body>/i, () => `${DEV_RELOAD_SCRIPT}\n</body>`)
	}
	return `${html}\n${DEV_RELOAD_SCRIPT}\n`
}

export interface GenerateIndexHtmlOptions {
	dev?: boolean
	hasStyles?: boolean
}

/**
 * Generate a default HTML5 document shell for Dex web applications.
 */
export function generateIndexHtml(opts?: GenerateIndexHtmlOptions): string {
	const dev = opts?.dev === true
	const hasStyles = opts?.hasStyles !== false
	const headTags = [
		'\t<meta charset="UTF-8" />',
		'\t<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
	]
	if (hasStyles) {
		headTags.push('\t<link rel="stylesheet" href="/assets/styles.css" />')
	}

	const bodyTags = ['\t<div id="root"></div>']
	if (dev) {
		bodyTags.push(DEV_RELOAD_SCRIPT)
	}
	bodyTags.push('\t<script type="module" src="/assets/client.js"></script>')

	return [
		'<!doctype html>',
		'<html lang="en">',
		'<head>',
		...headTags,
		'</head>',
		'<body>',
		...bodyTags,
		'</body>',
		'</html>',
		'',
	].join('\n')
}
