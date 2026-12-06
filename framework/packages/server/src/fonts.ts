export type DexFontSpec = {
	family: string
	variable?: string // e.g. '--font-sans'
	weights?: string // e.g. '100..900' or '400;700'
	ital?: boolean
	display?: 'swap' | 'auto' | 'block' | 'fallback' | 'optional'
	provider?: 'google' | 'none'
}

export type DexFontsConfig = Record<string, string | DexFontSpec>

type NormalizedFontSpec = {
	key: string
	family: string
	variable: string
	weights: string
	ital: boolean
	display: 'swap' | 'auto' | 'block' | 'fallback' | 'optional'
	provider: 'google' | 'none'
}

function sanitizeKey(key: string): string {
	return key.replace(/[^a-zA-Z0-9_-]/g, '')
}

function escapeCssString(val: string): string {
	return val
		.replace(/[\r\n\f\0]+/g, '')
		.replace(/\\/g, '\\\\')
		.replace(/'/g, "\\'")
		.replace(/"/g, '\\"')
		.replace(/</g, '\\3C ')
		.replace(/>/g, '\\3E ')
		.replace(/&/g, '\\26 ')
		.replace(/\//g, '\\2F ')
}

function escapeHtmlAttr(val: string): string {
	return val
		.replace(/&/g, '&amp;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
}

const VALID_DISPLAYS = new Set(['swap', 'auto', 'block', 'fallback', 'optional'])

function normalizeFonts(fonts?: DexFontsConfig): NormalizedFontSpec[] {
	if (!fonts || typeof fonts !== 'object') return []

	const result: NormalizedFontSpec[] = []
	for (const [rawKey, spec] of Object.entries(fonts)) {
		const key = sanitizeKey(rawKey)
		if (!key) continue

		if (typeof spec === 'string') {
			const family = spec.trim()
			if (!family) continue
			result.push({
				key,
				family,
				variable: `--font-${key}`,
				weights: '100..900',
				ital: false,
				display: 'swap',
				provider: 'google',
			})
		} else if (spec && typeof spec === 'object') {
			const family = (spec.family ?? '').trim()
			if (!family) continue
			const rawVar = spec.variable?.trim()
			const candidateVar = rawVar ? (rawVar.startsWith('--') ? rawVar : `--${rawVar}`) : `--font-${key}`
			const variable = /^--[a-zA-Z0-9_-]+$/.test(candidateVar) ? candidateVar : `--font-${key}`
			const rawWeights = spec.weights !== undefined ? spec.weights.trim() : '100..900'
			const weights = /^(?:\d+\.\.\d+|\d+(?:;\d+)*)$/.test(rawWeights) ? rawWeights : '100..900'
			const display = (spec.display && VALID_DISPLAYS.has(spec.display) ? spec.display : 'swap') as NormalizedFontSpec['display']
			result.push({
				key,
				family,
				variable,
				weights,
				ital: Boolean(spec.ital),
				display,
				provider: spec.provider ?? 'google',
			})
		}
	}

	return result
}

function buildFamilyParam(entry: NormalizedFontSpec): string {
	const encodedFamily = encodeURIComponent(entry.family).replace(/%20/g, '+')
	if (entry.ital) {
		if (entry.weights.includes('..')) {
			return `family=${encodedFamily}:ital,wght@0,${entry.weights};1,${entry.weights}`
		}
		if (entry.weights) {
			const weights = entry.weights
				.split(';')
				.map((w) => w.trim())
				.filter(Boolean)
			const tuples = [
				...weights.map((w) => `0,${w}`),
				...weights.map((w) => `1,${w}`),
			]
			return `family=${encodedFamily}:ital,wght@${tuples.join(';')}`
		}
		return `family=${encodedFamily}:ital@0;1`
	}
	if (entry.weights) {
		return `family=${encodedFamily}:wght@${entry.weights}`
	}
	return `family=${encodedFamily}`
}

/**
 * Build Google Fonts CSS2 stylesheet URLs grouped by `display` strategy.
 * Returns an empty array when no Google-hosted fonts are configured.
 */
export function buildGoogleFontsUrls(fonts: DexFontsConfig): string[] {
	const entries = normalizeFonts(fonts).filter((f) => f.provider !== 'none')
	if (entries.length === 0) return []

	const groups = new Map<NormalizedFontSpec['display'], string[]>()
	for (const entry of entries) {
		let params = groups.get(entry.display)
		if (!params) {
			params = []
			groups.set(entry.display, params)
		}
		params.push(buildFamilyParam(entry))
	}

	const urls: string[] = []
	for (const [display, familyParams] of groups.entries()) {
		urls.push(`https://fonts.googleapis.com/css2?${familyParams.join('&')}&display=${display}`)
	}
	return urls
}

/**
 * Build a Google Fonts CSS2 stylesheet URL from a Dex fonts config.
 * Returns null when no Google-hosted fonts are configured.
 */
export function buildGoogleFontsUrl(fonts: DexFontsConfig): string | null {
	return buildGoogleFontsUrls(fonts)[0] ?? null
}

/**
 * Inject Google Fonts links and CSS variable/utility definitions before </head>.
 */
export function injectGoogleFonts(html: string, fonts?: DexFontsConfig): string {
	const entries = normalizeFonts(fonts)
	if (entries.length === 0) return html

	let hasThemeStyle = false
	let hasPreconnectApi = false
	let hasPreconnectStatic = false
	new HTMLRewriter()
		.on('#dex-fonts-theme', {
			element() {
				hasThemeStyle = true
			},
		})
		.on('link[rel="preconnect"]', {
			element(el) {
				const href = el.getAttribute('href')
				if (href === 'https://fonts.googleapis.com') hasPreconnectApi = true
				if (href === 'https://fonts.gstatic.com') hasPreconnectStatic = true
			},
		})
		.transform(html)

	if (hasThemeStyle) return html

	const tags: string[] = []
	const urls = buildGoogleFontsUrls(fonts!)
	if (urls.length > 0) {
		if (!hasPreconnectApi) {
			tags.push('<link rel="preconnect" href="https://fonts.googleapis.com">')
		}
		if (!hasPreconnectStatic) {
			tags.push('<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>')
		}
		for (const url of urls) {
			tags.push(`<link rel="stylesheet" href="${escapeHtmlAttr(url)}">`)
		}
	}

	const rootVars = entries
		.map((f) => `  ${f.variable}: '${escapeCssString(f.family)}', sans-serif;`)
		.join('\n')
	const utilityClasses = entries
		.map((f) => `.font-${f.key} { font-family: var(${f.variable}); }`)
		.join('\n')

	tags.push(`<style id="dex-fonts-theme">\n:root {\n${rootVars}\n}\n${utilityClasses}\n</style>`)

	return new HTMLRewriter()
		.on('head', {
			element(el) {
				el.append(`\t\t${tags.join('\n\t\t')}\n\t`, { html: true })
			},
		})
		.transform(html)
}

/**
 * Generate a Tailwind v4 @theme CSS block mapping font theme variables.
 */
export function generateFontThemeCss(fonts: DexFontsConfig): string {
	const entries = normalizeFonts(fonts)
	if (entries.length === 0) return ''

	const lines = entries.map(
		(f) => `  ${f.variable}: '${escapeCssString(f.family)}', sans-serif;`
	)
	return `@theme {\n${lines.join('\n')}\n}\n`
}
