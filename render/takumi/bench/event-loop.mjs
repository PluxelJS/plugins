import { readFile } from 'node:fs/promises'
import { strictEqual } from 'node:assert'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { nodeModules } from '@pluxel/services/node'
import { workers } from '@pluxel/services/workers'
import { createTestHost } from '@pluxel/test'
import { TakumiPlugin } from '../dist/index.mjs'
import { prepareWorkerFonts, renderHeroUi } from '../dist/heroui.mjs'

// Run after building @pluxel/plugin-takumi. Optional arguments are local font files.
await using host = await createTestHost({
	services: [
		nodeModules({ root: fileURLToPath(new URL('../dist/artifacts/node', import.meta.url)) }),
		workers({ maxThreads: 1 }),
	],
})
await host.commit((change) => {
	change.catalog.add([TakumiPlugin])
	change.start(TakumiPlugin.nodeAddress())
})
const takumi = host.require(TakumiPlugin.nodeAddress())
async function prepareRenderer(fonts) {
	const start = performance.now()
	const cpu = process.threadCpuUsage()
	strictEqual(await takumi.prepareRenderer({ fonts }), undefined)
	const elapsed = process.threadCpuUsage(cpu)
	return {
		wallMs: +(performance.now() - start).toFixed(2),
		threadCpuMs: +((elapsed.user + elapsed.system) / 1000).toFixed(2),
	}
}
const coldWorker = await prepareRenderer()
const html = `<div style="display:flex;flex-wrap:wrap">${Array.from({ length: 2000 }, (_, i) => `<span style="font-size:12px;padding:2px">cell-${i}</span>`).join('')}</div>`
const options = { width: 1200, height: 630, emoji: 'from-font' }
const results = []
for (const [execution, render] of [
	['direct', (input, settings) => takumi.renderSvg(input, settings)],
	['shared-worker', (input, settings) => takumi.renderSvgInWorker(input, settings)],
]) {
	await render(html, options)
	let previous = performance.now()
	let maxTimerGapMs = 0
	let ticks = 0
	const timer = setInterval(() => {
		const now = performance.now()
		maxTimerGapMs = Math.max(maxTimerGapMs, now - previous)
		previous = now
		ticks++
	}, 1)
	const start = performance.now()
	try {
		for (let i = 0; i < 3; i++) await render(html, options)
		await new Promise((resolve) => setTimeout(resolve, 5))
		results.push({
			execution,
			renders: 3,
			durationMs: +(performance.now() - start).toFixed(1),
			maxTimerGapMs: +maxTimerGapMs.toFixed(1),
			ticks,
		})
	} finally {
		clearInterval(timer)
	}
}
console.log(
	JSON.stringify(
		{ htmlBytes: Buffer.byteLength(html), maxThreads: 1, coldWorker, results },
		null,
		2,
	),
)

const files = process.argv.slice(2)
if (files.length > 0) {
	const raw = await Promise.all(
		files.map(async (file) => ({
			data: await readFile(file),
			generic: /emoji/i.test(file) ? 'emoji' : 'sans-serif',
		})),
	)
	const card = {
		type: 'container',
		tw: 'flex flex-col gap-2 p-4 bg-[#18181b] text-[#f4f4f5]',
		children: [
			{ type: 'text', text: '报告 · 资源管理' },
			{ type: 'text', text: 'TypeScript 123' },
		],
	}
	const render = (fonts) => renderHeroUi(takumi, card, { width: 560, format: 'png', fonts })
	const start = performance.now()
	const prepared = await prepareWorkerFonts(raw)
	const prepareMs = performance.now() - start
	const firstRegistration = await prepareRenderer(prepared)
	const repeatedRegistration = await prepareRenderer(prepared)
	const expected = await render(prepared)
	const median = (values) =>
		Number(values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2))
	const rows = []
	for (const [mode, fonts] of [
		['raw', raw],
		['prepared', prepared],
	]) {
		const cpu = [],
			wall = [],
			sync = []
		for (let i = 0; i < 7; i++) {
			const t0 = performance.now()
			const c0 = process.threadCpuUsage()
			const pending = render(fonts)
			sync.push(performance.now() - t0)
			const png = await pending
			const delta = process.threadCpuUsage(c0)
			wall.push(performance.now() - t0)
			cpu.push((delta.user + delta.system) / 1000)
			strictEqual(Buffer.compare(expected, png), 0)
		}
		rows.push({
			mode,
			renders: wall.length,
			medianWallMs: median(wall),
			medianThreadCpuMs: median(cpu),
			medianDispatchMs: median(sync),
		})
	}
	console.log(
		JSON.stringify(
			{
				fontBytes: prepared.byteLength,
				prepareMs: +prepareMs.toFixed(2),
				firstRegistration,
				repeatedRegistration,
				pngBytes: expected.byteLength,
				peakRssKiB: process.resourceUsage().maxRSS,
				rows,
			},
			null,
			2,
		),
	)
}
