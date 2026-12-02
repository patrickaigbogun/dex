#!/usr/bin/env bun
import { existsSync } from 'node:fs'
import { appendFile, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runRouterBench, type RouterBenchResult } from './router.bench'
import { runSsgBench, type SsgBenchResult } from './ssg.bench'
import { runBundleBench, type BundleBenchResult } from './bundle.bench'
import { runServerBench, type ServerBenchResult } from './server.bench'
import { runWatcherBench, type WatcherBenchResult } from './watcher.bench'
import { runCliBench, type CliBenchResult } from './cli.bench'

export type BenchmarkReport = {
	timestamp: string
	environment: {
		platform: string
		arch: string
		bun: string
		cpus: number
	}
	router: RouterBenchResult
	ssg: SsgBenchResult
	bundle: BundleBenchResult
	server: ServerBenchResult
	watcher: WatcherBenchResult
	cli: CliBenchResult
}

const BASELINE_PATH = path.join(import.meta.dir, 'baseline.json')
const LATEST_PATH = path.join(import.meta.dir, 'latest.json')

type MetricSpec = {
	label: string
	unit: string
	getValue: (report: BenchmarkReport) => number
	higherIsBetter?: boolean
	maxRatio?: number
}

const METRICS: MetricSpec[] = [
	{ label: 'router.generate100Ms', unit: 'ms', getValue: (r) => r.router.generate100Ms },
	{ label: 'router.generate1000Ms', unit: 'ms', getValue: (r) => r.router.generate1000Ms, maxRatio: 3.0 },
	{ label: 'router.match1000RoutesOpsPerSec', unit: 'ops/s', getValue: (r) => r.router.match1000RoutesOpsPerSec, higherIsBetter: true },
	{ label: 'router.matchP50Us', unit: 'µs', getValue: (r) => r.router.matchP50Us },
	{ label: 'router.matchP99Us', unit: 'µs', getValue: (r) => r.router.matchP99Us, maxRatio: 3.0 },
	{ label: 'ssg.totalMs', unit: 'ms', getValue: (r) => r.ssg.totalMs },
	{ label: 'ssg.pagesPerSec', unit: 'pages/s', getValue: (r) => r.ssg.pagesPerSec, higherIsBetter: true, maxRatio: 3.0 },
	{ label: 'ssg.peakRssMb', unit: 'MB', getValue: (r) => r.ssg.peakRssMb },
	{ label: 'bundle.clientBuildMs', unit: 'ms', getValue: (r) => r.bundle.clientBuildMs },
	{ label: 'bundle.clientJsGzipBytes', unit: 'bytes', getValue: (r) => r.bundle.clientJsGzipBytes, maxRatio: 1.25 },
	{ label: 'server.spaReqPerSec', unit: 'req/s', getValue: (r) => r.server.spaReqPerSec, higherIsBetter: true },
	{ label: 'server.ssgReqPerSec', unit: 'req/s', getValue: (r) => r.server.ssgReqPerSec, higherIsBetter: true },
	{ label: 'server.assetReqPerSec', unit: 'req/s', getValue: (r) => r.server.assetReqPerSec, higherIsBetter: true },
	{ label: 'server.sseBroadcastLatencyMs', unit: 'ms', getValue: (r) => r.server.sseBroadcastLatencyMs },
	{ label: 'watcher.avgRegenMs', unit: 'ms', getValue: (r) => r.watcher.avgRegenMs },
	{ label: 'cli.binarySizeMb', unit: 'MB', getValue: (r) => r.cli.binarySizeMb, maxRatio: 1.25 },
	{ label: 'cli.startupMedianMs', unit: 'ms', getValue: (r) => r.cli.startupMedianMs, maxRatio: 3.0 },
	{ label: 'cli.pieGenerate100EndpointsMs', unit: 'ms', getValue: (r) => r.cli.pieGenerate100EndpointsMs },
]

function checkRegression(
	label: string,
	current: number,
	baseline: number,
	maxRatio: number,
	higherIsBetter = false
): string | null {
	if (!Number.isFinite(current)) {
		return `${label} regressed: non-finite metric value (${current})`
	}
	if (baseline <= 0) return null
	if (higherIsBetter) {
		if (current < baseline / maxRatio) {
			return `${label} regressed: ${current} vs baseline ${baseline} (min allowed: ${(baseline / maxRatio).toFixed(2)})`
		}
		return null
	}
	if (current > baseline * maxRatio) {
		return `${label} regressed: ${current} vs baseline ${baseline} (max allowed: ${(baseline * maxRatio).toFixed(2)})`
	}
	return null
}

function formatMetricValue(value: number, unit: string): string {
	const formatted = Number.isInteger(value) ? value.toLocaleString('en-US') : String(value)
	return `${formatted} ${unit}`
}

function formatDelta(current: number, baseline: number): string {
	if (baseline <= 0) return '—'
	const pct = ((current - baseline) / baseline) * 100
	const sign = pct > 0 ? '+' : ''
	return `${sign}${pct.toFixed(1)}%`
}

function buildMarkdownSummary(report: BenchmarkReport, baseline: BenchmarkReport | null): string {
	const lines = [
		'## Dex Benchmark Results',
		'',
		`Environment: \`${report.environment.platform}/${report.environment.arch}\` | Bun \`${report.environment.bun}\` | ${report.environment.cpus} CPUs`,
		'',
		'| Metric | Current | Baseline | Delta | Status |',
		'| --- | ---: | ---: | ---: | --- |',
	]

	for (const spec of METRICS) {
		const current = spec.getValue(report)
		const baseVal = baseline ? spec.getValue(baseline) : null
		const currentStr = formatMetricValue(current, spec.unit)
		const baseStr = baseVal !== null ? formatMetricValue(baseVal, spec.unit) : '—'
		const deltaStr = baseVal !== null ? formatDelta(current, baseVal) : '—'

		let status = 'ℹ️ Info'
		if (spec.maxRatio !== undefined) {
			if (baseVal === null) {
				status = '⚠️ No baseline'
			} else {
				const failure = checkRegression(spec.label, current, baseVal, spec.maxRatio, spec.higherIsBetter)
				status = failure ? `❌ Fail (>${spec.maxRatio}x)` : '✅ Pass'
			}
		}

		lines.push(`| \`${spec.label}\` | ${currentStr} | ${baseStr} | ${deltaStr} | ${status} |`)
	}

	return lines.join('\n')
}

async function main() {
	const args = new Set(process.argv.slice(2))
	const jsonMode = args.has('--json')
	const writeBaseline = args.has('--write-baseline')
	const checkMode = args.has('--check')
	const summaryMode = args.has('--summary')

	const log = (msg: string) => {
		if (!jsonMode) console.log(msg)
	}

	log('Running Dex v0.5 Benchmark Suite...\n')

	log('▶ [1/6] Router generation & matching (100 / 1,000 pages)')
	const router = await runRouterBench()

	log('▶ [2/6] SSG prerender throughput (500 pages + head + fonts)')
	const ssg = await runSsgBench()

	log('▶ [3/6] Client ESM bundle & chunk budgets (templates/starter)')
	const bundle = await runBundleBench()

	log('▶ [4/6] Server latency & 100-client SSE fan-out')
	const server = await runServerBench()

	log('▶ [5/6] File watcher regeneration & memory (50 cycles × 200 pages)')
	const watcher = await runWatcherBench()

	log('▶ [6/6] Native Go CLI startup & 100-endpoint OpenAPI YAML codegen')
	const cli = await runCliBench()

	const report: BenchmarkReport = {
		timestamp: new Date().toISOString(),
		environment: {
			platform: process.platform,
			arch: process.arch,
			bun: Bun.version,
			cpus: os.cpus().length,
		},
		router,
		ssg,
		bundle,
		server,
		watcher,
		cli,
	}

	await writeFile(LATEST_PATH, JSON.stringify(report, null, 2) + '\n')

	if (writeBaseline) {
		await writeFile(BASELINE_PATH, JSON.stringify(report, null, 2) + '\n')
		log(`\nSaved baseline to ${BASELINE_PATH}`)
	}

	if (jsonMode) {
		console.log(JSON.stringify(report, null, 2))
	} else {
		console.log('\n=== Dex Benchmark Summary ===')
		console.log(`Router generate (100 / 1,000 pages): ${router.generate100Ms}ms / ${router.generate1000Ms}ms`)
		console.log(`Router match (1,000 routes):         ${router.match1000RoutesOpsPerSec.toLocaleString()} ops/s (p50 ${router.matchP50Us}µs, p99 ${router.matchP99Us}µs)`)
		console.log(`SSG prerender (500 pages):           ${ssg.totalMs}ms (${ssg.pagesPerSec.toLocaleString()} pages/s, peak RSS ${ssg.peakRssMb} MB)`)
		console.log(`Client ESM build:                    ${bundle.clientBuildMs}ms | client.js ${(bundle.clientJsBytes / 1024).toFixed(1)} KB (${(bundle.clientJsGzipBytes / 1024).toFixed(1)} KB gz) | ${bundle.chunkCount} chunks`)
		console.log(`Server throughput (SPA / SSG / Asset): ${server.spaReqPerSec} / ${server.ssgReqPerSec} / ${server.assetReqPerSec} req/s (SPA p95 ${server.spaP95Ms}ms)`)
		console.log(`SSE fan-out (${server.sseClientsConnected} clients):          ${server.sseBroadcastLatencyMs}ms broadcast, +${server.sseRssDeltaMb} MB RSS`)
		console.log(`Watcher regen (50×200 pages):        ${watcher.avgRegenMs}ms avg, RSS delta ${watcher.rssDeltaMb} MB`)
		console.log(`Go CLI binary & startup:             ${cli.binarySizeMb} MB | ${cli.startupMedianMs}ms median startup | 100-endpoint YAML pie generate ${cli.pieGenerate100EndpointsMs}ms`)
	}

	const baseline = existsSync(BASELINE_PATH)
		? (JSON.parse(await readFile(BASELINE_PATH, 'utf8')) as BenchmarkReport)
		: null

	const stepSummaryPath = process.env.GITHUB_STEP_SUMMARY
	if (checkMode || summaryMode || stepSummaryPath) {
		const markdown = buildMarkdownSummary(report, baseline)
		if (stepSummaryPath) {
			await appendFile(stepSummaryPath, markdown + '\n')
		}
		if (summaryMode && !jsonMode) {
			console.log('\n' + markdown)
		}
	}

	if (checkMode) {
		if (!baseline) {
			console.error(`Baseline not found at ${BASELINE_PATH}. Run with --write-baseline first.`)
			process.exit(1)
		}
		const failures = METRICS
			.filter((spec): spec is MetricSpec & { maxRatio: number } => spec.maxRatio !== undefined)
			.map((spec) =>
				checkRegression(spec.label, spec.getValue(report), spec.getValue(baseline), spec.maxRatio, spec.higherIsBetter)
			)
			.filter((msg): msg is string => msg !== null)

		if (failures.length > 0) {
			console.error('\nBenchmark regressions detected:')
			for (const f of failures) console.error(`  - ${f}`)
			process.exit(1)
		}
		log('\nAll benchmark regression gates passed ✓')
	}

	process.exit(0)
}

await main()
