import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

export type GenerateApiOptions = {
	/** URL or local file path to OpenAPI specification (JSON or YAML) */
	spec: string | object
	/** Output file path. Defaults to '.dex/generated/api.ts' */
	outTs?: string
	/** Root directory for path resolution */
	root?: string
	/** Prefix to strip from route property tree (default: '/api') */
	prefix?: string
	/** Default API base URL to embed in generated client helper */
	defaultBaseUrl?: string
}

const MAX_SPEC_BYTES = 50 * 1024 * 1024

const TS_RESERVED_WORDS = new Set([
	'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
	'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
	'function', 'if', 'import', 'in', 'instanceof', 'new', 'null', 'return', 'super',
	'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while',
	'with', 'yield', 'let', 'static', 'implements', 'interface', 'package', 'private',
	'protected', 'public', 'any', 'boolean', 'number', 'string', 'symbol', 'type',
	'from', 'of',
])

const RESERVED_GENERATED_IDENTIFIERS = new Set([
	'createPie',
	'PieOptions',
	'PieResponse',
	'ApiRoutes',
	'createApiClient',
	'FormData',
	'Blob',
	'File',
	'Record',
	'Promise',
	'AbortSignal',
	'Headers',
	'URLSearchParams',
	'Array',
	'Object',
])

function sanitizeTsIdentifier(name: string): string {
	if (/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name) && !TS_RESERVED_WORDS.has(name)) {
		return name
	}
	return '_' + name.replace(/[^a-zA-Z0-9_$]/g, '_')
}

function sanitizeJsDoc(text: string): string {
	return text
		.replace(/[\r\n\u2028\u2029]+/g, ' ')
		.replace(/\*\//g, '* /')
		.trim()
}

function buildSchemaNameMap(components?: any): Map<string, string> {
	const map = new Map<string, string>()
	if (!components?.schemas || typeof components.schemas !== 'object') return map

	const used = new Set<string>(RESERVED_GENERATED_IDENTIFIERS)
	for (const rawName of Object.keys(components.schemas)) {
		const base = sanitizeTsIdentifier(rawName)
		let candidate = base
		if (used.has(candidate)) {
			candidate = `_${base}`
			let suffix = 2
			while (used.has(candidate)) {
				candidate = `${base}_${suffix++}`
			}
		}
		used.add(candidate)
		map.set(rawName, candidate)
	}
	return map
}

function resolveLocalRef(spec: any, obj: any, seen = new Set<string>()): any {
	if (!obj || typeof obj !== 'object') return obj
	const ref = obj.$ref
	if (typeof ref !== 'string' || !ref.startsWith('#/')) return obj
	if (seen.has(ref)) return obj
	seen.add(ref)

	const pointer = ref.slice(2).split('/')
	let curr: any = spec
	for (const rawSeg of pointer) {
		if (!curr || typeof curr !== 'object') return obj
		const seg = rawSeg.replace(/~1/g, '/').replace(/~0/g, '~')
		if (!Object.prototype.hasOwnProperty.call(curr, seg)) return obj
		curr = curr[seg]
	}

	return resolveLocalRef(spec, curr, seen)
}

async function fetchOrReadSpec(spec: string | object, root: string): Promise<any> {
	if (typeof spec === 'object' && spec !== null) {
		return spec
	}

	const specStr = String(spec).trim()
	if (specStr.startsWith('http://') || specStr.startsWith('https://')) {
		const res = await fetch(specStr, {
			headers: { Accept: 'application/json, text/yaml, text/plain, */*' },
			signal: AbortSignal.timeout(30_000),
		})
		if (!res.ok) {
			throw new Error(`Failed to fetch OpenAPI spec from ${specStr}: ${res.status} ${res.statusText}`)
		}
		const contentLength = Number(res.headers.get('content-length') || 0)
		if (contentLength > MAX_SPEC_BYTES) {
			throw new Error(`OpenAPI spec from ${specStr} exceeds maximum allowed size of 50 MB`)
		}

		let text: string
		if (res.body) {
			const reader = res.body.getReader()
			const chunks: Uint8Array[] = []
			let totalBytes = 0
			while (true) {
				const { done, value } = await reader.read()
				if (done) break
				totalBytes += value.byteLength
				if (totalBytes > MAX_SPEC_BYTES) {
					await reader.cancel().catch(() => {})
					throw new Error(`OpenAPI spec from ${specStr} exceeds maximum allowed size of 50 MB`)
				}
				chunks.push(value)
			}
			const merged = new Uint8Array(totalBytes)
			let offset = 0
			for (const chunk of chunks) {
				merged.set(chunk, offset)
				offset += chunk.byteLength
			}
			text = new TextDecoder().decode(merged)
		} else {
			text = await res.text()
			if (new TextEncoder().encode(text).byteLength > MAX_SPEC_BYTES) {
				throw new Error(`OpenAPI spec from ${specStr} exceeds maximum allowed size of 50 MB`)
			}
		}

		try {
			return JSON.parse(text)
		} catch {
			return parseYaml(text)
		}
	}

	const fileAbs = path.isAbsolute(specStr) ? specStr : path.resolve(root, specStr)
	const content = await readFile(fileAbs, 'utf8')
	try {
		return JSON.parse(content)
	} catch {
		return parseYaml(content)
	}
}

function parseYaml(yamlStr: string): any {
	if (!yamlStr.trim()) return {}
	return Bun.YAML.parse(yamlStr) ?? {}
}

function resolveRefName(ref?: string, schemaNameMap?: Map<string, string>): string {
	if (!ref) return 'any'
	const parts = ref.split('/')
	const raw = parts[parts.length - 1]
	if (!raw) return 'any'
	let decoded = raw
	try {
		decoded = decodeURIComponent(raw)
	} catch {
		// keep raw
	}
	decoded = decoded.replace(/~1/g, '/').replace(/~0/g, '~')
	if (schemaNameMap?.has(raw)) return schemaNameMap.get(raw)!
	if (schemaNameMap?.has(decoded)) return schemaNameMap.get(decoded)!
	return sanitizeTsIdentifier(decoded)
}

function applyNullable(typeStr: string, nullable?: boolean): string {
	if (!nullable || typeStr === 'any' || typeStr === 'unknown' || typeStr === 'null') {
		return typeStr
	}
	if (/(?:^|\|\s*)null(?:\s*\||$)/.test(typeStr)) {
		return typeStr
	}
	return `${typeStr} | null`
}

function resolveSchemaType(
	schema: any,
	schemaNameMap?: Map<string, string>
): { type: string; isInterface: boolean } {
	if (!schema || typeof schema !== 'object') return { type: 'any', isInterface: false }

	const nullable = schema.nullable === true

	if (schema.$ref) {
		return {
			type: applyNullable(resolveRefName(schema.$ref, schemaNameMap), nullable),
			isInterface: false,
		}
	}

	if (Array.isArray(schema.type)) {
		const parts: string[] = []
		for (const t of schema.type) {
			if (t === 'null') {
				parts.push('null')
			} else {
				const resolved = resolveSchemaType({ ...schema, type: t, nullable: false }, schemaNameMap)
				parts.push(resolved.type)
			}
		}
		const combined = [...new Set(parts)].join(' | ') || 'any'
		return {
			type: applyNullable(combined, nullable),
			isInterface: false,
		}
	}

	if (schema.allOf && Array.isArray(schema.allOf)) {
		const parts: string[] = schema.allOf.map((sub: any) => {
			const subType = resolveSchemaType(sub, schemaNameMap).type
			return subType.includes('|') ? `(${subType})` : subType
		})
		if (schema.properties || schema.additionalProperties !== undefined) {
			const inlineType = resolveSchemaType(
				{ ...schema, allOf: undefined, nullable: false },
				schemaNameMap
			).type
			if (inlineType !== 'any') {
				parts.push(inlineType.includes('|') ? `(${inlineType})` : inlineType)
			}
		}
		const combined = parts.join(' & ') || 'any'
		return {
			type: applyNullable(combined, nullable),
			isInterface: false,
		}
	}

	if (schema.oneOf || schema.anyOf) {
		const list = schema.oneOf || schema.anyOf
		const combined = Array.isArray(list) && list.length > 0
			? list.map((sub: any) => resolveSchemaType(sub, schemaNameMap).type).join(' | ')
			: 'any'
		return {
			type: applyNullable(combined, nullable),
			isInterface: false,
		}
	}

	if (schema.enum && Array.isArray(schema.enum)) {
		const enumStr = schema.enum.map((e: any) => JSON.stringify(e)).join(' | ') || 'any'
		return {
			type: applyNullable(enumStr, nullable),
			isInterface: false,
		}
	}

	const type = schema.type
	if (type === 'string') {
		return {
			type: applyNullable(schema.format === 'binary' ? 'Blob | File' : 'string', nullable),
			isInterface: false,
		}
	}
	if (type === 'number' || type === 'integer') {
		return { type: applyNullable('number', nullable), isInterface: false }
	}
	if (type === 'boolean') {
		return { type: applyNullable('boolean', nullable), isInterface: false }
	}
	if (type === 'null') {
		return { type: 'null', isInterface: false }
	}

	if (type === 'array') {
		const itemsType = schema.items ? resolveSchemaType(schema.items, schemaNameMap).type : 'any'
		const needsParens = itemsType.includes(' ') || itemsType.includes('|') || itemsType.includes('&')
		const arrType = `${needsParens ? `(${itemsType})` : itemsType}[]`
		return {
			type: applyNullable(arrType, nullable),
			isInterface: false,
		}
	}

	if (type === 'object' || schema.properties || schema.additionalProperties !== undefined) {
		const hasAdditional = schema.additionalProperties !== undefined && schema.additionalProperties !== false
		const additionalType = hasAdditional
			? typeof schema.additionalProperties === 'object'
				? resolveSchemaType(schema.additionalProperties, schemaNameMap).type
				: 'any'
			: null

		if (!schema.properties) {
			if (schema.additionalProperties === false) {
				return { type: applyNullable('Record<string, never>', nullable), isInterface: false }
			}
			return {
				type: applyNullable(`Record<string, ${additionalType ?? 'any'}>`, nullable),
				isInterface: false,
			}
		}

		const props = schema.properties || {}
		const required = new Set<string>(schema.required || [])
		const lines: string[] = []

		for (const [propName, propSchema] of Object.entries(props)) {
			const isReq = required.has(propName)
			const tsType = resolveSchemaType(propSchema, schemaNameMap).type
			const safeProp = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(propName) ? propName : JSON.stringify(propName)
			lines.push(`  ${safeProp}${isReq ? '' : '?'}: ${tsType}`)
		}

		if (lines.length === 0) {
			if (schema.additionalProperties === false) {
				return { type: applyNullable('{}', nullable), isInterface: false }
			}
			return {
				type: applyNullable(`Record<string, ${additionalType ?? 'any'}>`, nullable),
				isInterface: false,
			}
		}

		const objLiteral = `{\n${lines.join('\n')}\n}`
		if (hasAdditional) {
			return {
				type: applyNullable(`${objLiteral} & Record<string, ${additionalType}>`, nullable),
				isInterface: false,
			}
		}

		if (nullable) {
			return {
				type: applyNullable(objLiteral, true),
				isInterface: false,
			}
		}

		return { type: objLiteral, isInterface: true }
	}

	return { type: 'any', isInterface: false }
}

function schemaToTsType(schema: any, schemaNameMap?: Map<string, string>): string {
	return resolveSchemaType(schema, schemaNameMap).type
}

function generateComponentSchemas(components?: any, schemaNameMap?: Map<string, string>): string {
	if (!components || !components.schemas) return ''
	const lines: string[] = []

	for (const [name, schema] of Object.entries(components.schemas)) {
		const safeName = schemaNameMap?.get(name) ?? sanitizeTsIdentifier(name)
		const { type: tsType, isInterface } = resolveSchemaType(schema, schemaNameMap)

		if (isInterface) {
			lines.push(`export interface ${safeName} ${tsType}\n`)
		} else {
			lines.push(`export type ${safeName} = ${tsType}\n`)
		}
	}

	return lines.join('\n')
}

type OperationNode = {
	method: string
	operationId?: string
	summary?: string
	queryParams?: Record<string, { type: string; required: boolean }>
	pathParams?: Record<string, { type: string; required: boolean }>
	bodyType?: string
	bodyRequired?: boolean
	responseType?: string
	errorType?: string
}

type TreeNode = {
	staticChildren: Map<string, TreeNode>
	dynamicChild?: {
		paramName: string
		paramTypes: Set<string>
		node: TreeNode
	}
	operations: OperationNode[]
}

function createTreeNode(): TreeNode {
	return {
		staticChildren: new Map(),
		operations: [],
	}
}

function isJsonMediaType(mediaType: string): boolean {
	const mime = mediaType.split(';')[0]?.trim().toLowerCase() ?? ''
	return mime === 'application/json' || mime === 'application/*+json' || mime.endsWith('+json')
}

function extractTypeFromContent(content?: any, schemaNameMap?: Map<string, string>): string {
	if (!content || typeof content !== 'object') return 'any'

	const types: string[] = []
	const jsonMedia = content['application/json']
	if (jsonMedia?.schema) {
		types.push(schemaToTsType(jsonMedia.schema, schemaNameMap))
	} else {
		for (const [mediaType, mediaObj] of Object.entries<any>(content)) {
			if (isJsonMediaType(mediaType) && mediaObj?.schema) {
				types.push(schemaToTsType(mediaObj.schema, schemaNameMap))
				break
			}
		}
	}

	if (content['multipart/form-data']) {
		types.push('FormData')
	}

	if (types.length > 0) {
		return [...new Set(types)].join(' | ')
	}

	if (content['*/*']?.schema) {
		return schemaToTsType(content['*/*'].schema, schemaNameMap)
	}

	for (const mediaType of Object.keys(content)) {
		const mime = mediaType.split(';')[0]?.trim().toLowerCase() ?? ''
		if (mime.startsWith('text/')) {
			return 'string'
		}
	}

	return 'any'
}

function extractSuccessResponse(responses?: any, spec?: any, schemaNameMap?: Map<string, string>): string {
	if (!responses || typeof responses !== 'object') return 'any'

	const successCodes = Object.keys(responses)
		.filter((code) => /^2\d\d$/.test(code) || /^2XX$/i.test(code))
		.sort()

	const types: string[] = []
	for (const code of successCodes) {
		const resolved = resolveLocalRef(spec, responses[code])
		if (!resolved) continue
		if (code === '204' || code === '205' || !resolved.content) {
			types.push('void')
		} else {
			types.push(extractTypeFromContent(resolved.content, schemaNameMap))
		}
	}

	if (types.length > 0) {
		return [...new Set(types)].join(' | ')
	}

	return 'any'
}

function extractErrorResponse(responses?: any, spec?: any, schemaNameMap?: Map<string, string>): string {
	if (!responses || typeof responses !== 'object') return 'unknown'

	const errorCodes = Object.keys(responses)
		.filter((code) => /^[45]\d\d$/.test(code) || /^[45]XX$/i.test(code) || code === 'default')
		.sort((a, b) => {
			if (a === 'default') return 1
			if (b === 'default') return -1
			return a.localeCompare(b)
		})

	const types: string[] = []
	for (const code of errorCodes) {
		const resolved = resolveLocalRef(spec, responses[code])
		if (resolved?.content) {
			types.push(extractTypeFromContent(resolved.content, schemaNameMap))
		}
	}

	if (types.length > 0) {
		return [...new Set(types)].join(' | ')
	}

	return 'unknown'
}

function buildRouteTree(spec: any, prefixToStrip: string, schemaNameMap?: Map<string, string>): TreeNode {
	const root = createTreeNode()
	const paths = spec.paths || {}
	const normalizedPrefix = '/' + prefixToStrip.replace(/^\/+|\/+$/g, '')

	for (const [rawPath, rawPathItem] of Object.entries<any>(paths)) {
		const pathItem = resolveLocalRef(spec, rawPathItem)
		if (!pathItem) continue

		// Strip configured prefix (e.g. '/api') so tree does not have redundant 'api'
		let cleanPath = rawPath
		if (cleanPath.startsWith(normalizedPrefix + '/') || cleanPath === normalizedPrefix) {
			cleanPath = cleanPath.slice(normalizedPrefix.length)
		}
		if (!cleanPath.startsWith('/')) cleanPath = '/' + cleanPath

		const segments = cleanPath.split('/').filter(Boolean)
		let current = root
		const dynamicNodes: Array<{ segmentParamName: string; dynamicChild: NonNullable<TreeNode['dynamicChild']> }> = []

		for (const seg of segments) {
			if (seg.startsWith('{') && seg.endsWith('}')) {
				const paramName = seg.slice(1, -1)
				if (!current.dynamicChild) {
					current.dynamicChild = {
						paramName,
						paramTypes: new Set<string>(),
						node: createTreeNode(),
					}
				}
				dynamicNodes.push({ segmentParamName: paramName, dynamicChild: current.dynamicChild })
				current = current.dynamicChild.node
			} else {
				if (!current.staticChildren.has(seg)) {
					current.staticChildren.set(seg, createTreeNode())
				}
				current = current.staticChildren.get(seg)!
			}
		}

		for (const method of ['get', 'post', 'put', 'delete', 'patch', 'head', 'options']) {
			const op = pathItem[method]
			if (!op) continue

			const queryParams: Record<string, { type: string; required: boolean }> = Object.create(null)
			const pathParams: Record<string, { type: string; required: boolean }> = Object.create(null)

			const allParams = [...(pathItem.parameters || []), ...(op.parameters || [])]
			for (const rawParam of allParams) {
				const p = resolveLocalRef(spec, rawParam)
				if (!p || !p.name) continue
				if (p.in === 'query') {
					queryParams[p.name] = {
						type: p.schema ? schemaToTsType(p.schema, schemaNameMap) : 'string',
						required: Boolean(p.required),
					}
				} else if (p.in === 'path') {
					pathParams[p.name] = {
						type: p.schema ? schemaToTsType(p.schema, schemaNameMap) : 'string',
						required: true,
					}
				}
			}

			for (const { segmentParamName, dynamicChild } of dynamicNodes) {
				const matchedParam = pathParams[segmentParamName] ?? pathParams[dynamicChild.paramName]
				if (matchedParam?.type) {
					dynamicChild.paramTypes.add(matchedParam.type)
				}
			}

			let bodyType: string | undefined = undefined
			let bodyRequired = false
			if (op.requestBody) {
				const resolvedBody = resolveLocalRef(spec, op.requestBody)
				if (resolvedBody?.content) {
					bodyType = extractTypeFromContent(resolvedBody.content, schemaNameMap)
					bodyRequired = Boolean(resolvedBody.required)
				}
			}

			const responseType = extractSuccessResponse(op.responses, spec, schemaNameMap)
			const errorType = extractErrorResponse(op.responses, spec, schemaNameMap)

			current.operations.push({
				method,
				operationId: op.operationId,
				summary: op.summary,
				queryParams: Object.keys(queryParams).length ? queryParams : undefined,
				pathParams: Object.keys(pathParams).length ? pathParams : undefined,
				bodyType,
				bodyRequired,
				responseType,
				errorType,
			})
		}
	}

	return root
}

function formatDynamicParamTypes(paramTypes: Set<string>): string {
	if (paramTypes.size === 0) return 'string | number'
	const expanded = new Set<string>()
	for (const t of paramTypes) {
		if (t === 'string' || t === 'any') {
			expanded.add('string')
			expanded.add('number')
		} else {
			expanded.add(t)
		}
	}
	return [...expanded].join(' | ') || 'string | number'
}

function formatOperationSignature(op: OperationNode): string {
	const optFields: string[] = []

	if (op.bodyType && op.bodyType !== 'void') {
		optFields.push(`body${op.bodyRequired ? '' : '?'}: ${op.bodyType}`)
	}

	if (op.queryParams) {
		const qProps = Object.entries(op.queryParams)
			.map(([k, v]) => {
				const safeKey = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) ? k : JSON.stringify(k)
				return `${safeKey}${v.required ? '' : '?'}: ${v.type}`
			})
			.join('; ')
		optFields.push(`query?: { ${qProps} }`)
	}

	optFields.push(`headers?: Record<string, string>`)
	optFields.push(`baseUrl?: string`)
	optFields.push(`signal?: AbortSignal`)
	optFields.push(`timeoutMs?: number`)

	const optsType = `{ ${optFields.join('; ')} }`
	const returnType = `Promise<PieResponse<${op.responseType || 'any'}, ${op.errorType || 'unknown'}>>`
	return `(options?: ${optsType}) => ${returnType}`
}

function renderOperationJsDoc(op: OperationNode, spaces: string): string[] {
	const docLines: string[] = []
	if (op.summary) {
		docLines.push(sanitizeJsDoc(String(op.summary)))
	}
	if (op.operationId) {
		docLines.push(`@operationId ${sanitizeJsDoc(String(op.operationId))}`)
	}
	if (docLines.length === 0) return []
	if (docLines.length === 1) {
		return [`${spaces}/** ${docLines[0]} */`]
	}
	return [
		`${spaces}/**`,
		...docLines.map((line) => `${spaces} * ${line}`),
		`${spaces} */`,
	]
}

function renderTreeType(node: TreeNode, indent = 2): string {
	const spaces = ' '.repeat(indent)
	const lines: string[] = []

	const opByMethod = new Map<string, OperationNode>()
	for (const op of node.operations) {
		opByMethod.set(op.method, op)
	}
	const emittedMethods = new Set<string>()

	for (const [name, child] of node.staticChildren.entries()) {
		const safeKey = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name) ? name : JSON.stringify(name)
		const childRendered = renderTreeType(child, indent + 2)
		const collidingOp = opByMethod.get(name)
		if (collidingOp) {
			emittedMethods.add(name)
			lines.push(...renderOperationJsDoc(collidingOp, spaces))
			lines.push(`${spaces}${safeKey}: (${formatOperationSignature(collidingOp)}) & ${childRendered}`)
		} else {
			lines.push(`${spaces}${safeKey}: ${childRendered}`)
		}
	}

	if (node.dynamicChild) {
		const { paramName, paramTypes, node: childNode } = node.dynamicChild
		const childRendered = renderTreeType(childNode, indent + 2)
		const safeParam = sanitizeTsIdentifier(paramName)
		const safePropKey = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(paramName) ? paramName : JSON.stringify(paramName)
		const paramType = formatDynamicParamTypes(paramTypes)
		// Dynamic segment callable as function: (id: string | number) => ...
		// and also supports passing object: ({ id }: { id: string | number }) => ...
		lines.push(`${spaces}(${safeParam}: ${paramType} | { ${safePropKey}: ${paramType} }): ${childRendered}`)
	}

	for (const op of node.operations) {
		if (emittedMethods.has(op.method)) continue
		lines.push(...renderOperationJsDoc(op, spaces))
		lines.push(`${spaces}${op.method}: ${formatOperationSignature(op)}`)
	}

	if (lines.length === 0) return '{}'
	return `{\n${lines.join('\n')}\n${' '.repeat(Math.max(0, indent - 2))}}`
}

/**
 * Generate typed route tree and schema interfaces from an OpenAPI specification.
 */
export async function generateApi(options: GenerateApiOptions): Promise<string> {
	const hasExplicitRoot = Boolean(options.root && options.root.trim())
	const root = hasExplicitRoot ? path.resolve(options.root!) : process.cwd()
	const outTs = options.outTs
		? path.isAbsolute(options.outTs)
			? path.resolve(options.outTs)
			: path.resolve(root, options.outTs)
		: path.resolve(root, '.dex/generated/api.ts')

	if (hasExplicitRoot) {
		const rel = path.relative(root, outTs)
		if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
			throw new Error(`[dex-pie] Output path "${outTs}" escapes root directory "${root}"`)
		}
	}

	const spec = await fetchOrReadSpec(options.spec, root)
	const prefix = options.prefix ?? '/api'

	const schemaNameMap = buildSchemaNameMap(spec.components)
	const schemasTs = generateComponentSchemas(spec.components, schemaNameMap)
	const treeRoot = buildRouteTree(spec, prefix, schemaNameMap)
	const treeTs = renderTreeType(treeRoot, 2)

	const safeTitle = String(spec.info?.title || 'API').replace(/[\r\n\u2028\u2029]+/g, ' ')
	const safeVersion = String(spec.info?.version || '1.0.0').replace(/[\r\n\u2028\u2029]+/g, ' ')
	const serverBaseUrl =
		Array.isArray(spec.servers) && typeof spec.servers[0]?.url === 'string'
			? spec.servers[0].url
			: ''
	const defaultBaseUrl = options.defaultBaseUrl ?? serverBaseUrl

	const code = `/* eslint-disable */\n// AUTO-GENERATED BY @dex/pie. DO NOT EDIT.\n// Title: ${safeTitle}\n// Version: ${safeVersion}\n// Generated at: ${new Date().toISOString()}\n\nimport { createPie, type PieOptions, type PieResponse } from '@dex/pie'\n\n${schemasTs}\n\n/**\n * Navigable Route Tree Contract generated from OpenAPI.\n */\nexport type ApiRoutes = ${treeTs}\n\n/**\n * Preconfigured API client factory for this OpenAPI schema.\n */\nexport function createApiClient(options?: Partial<PieOptions>) {\n  return createPie<ApiRoutes>({\n    prefix: ${JSON.stringify(prefix)},\n    baseUrl: ${JSON.stringify(defaultBaseUrl)},\n    ...options,\n  })\n}\n`

	await mkdir(path.dirname(outTs), { recursive: true })
	await writeFile(outTs, code, 'utf8')

	return outTs
}
