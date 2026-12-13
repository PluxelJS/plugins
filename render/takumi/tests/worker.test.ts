import { BasePlugin, Plugin } from '@pluxel/core'
import { nodeModules } from '@pluxel/services/node'
import { Workers, defineWorkerTask, workers } from '@pluxel/services/workers'
import { createTestHost } from '@pluxel/test'
import { render as renderOnMain } from '../src/worker.ts'
import { prepareWorkerFonts } from '../src/heroui/index.ts'
import { TakumiPlugin } from '../src/index.ts'
import type { ProbeInput, ProbeOutput } from './fixtures/probe.ts'
import { describe, expect, it } from 'vitest'

const a = defineWorkerTask<ProbeInput, ProbeOutput>(import.meta.url, './fixtures/probe-a.ts')
const b = defineWorkerTask<ProbeInput, ProbeOutput>(import.meta.url, './fixtures/probe-b.ts')

@Plugin()
class Consumer extends BasePlugin {
	constructor(readonly takumi: TakumiPlugin) {
		super()
	}
	probe(task: 'a' | 'b', input: ProbeInput = {}, signal?: AbortSignal) {
		return this.ctx
			.service(Workers)
			.run(task === 'a' ? a : b, input, { settlement: 'execution', signal })
	}
}

async function fixture() {
	const host = await createTestHost({
		services: [nodeModules(), workers({ maxThreads: 1, maxQueuedTasks: 1 })],
	})
	await host.commit((change) => {
		change.catalog.add([TakumiPlugin, Consumer])
		change.start(Consumer.nodeAddress())
	})
	return host
}

describe('Takumi shared Workers', () => {
	it('renders native HTML, Node, SVG and animation through the official task artifact', async () => {
		await using host = await fixture()
		const { takumi } = host.require(Consumer.nodeAddress())
		const html = '<div style="width:100%;height:100%;background:#123456"></div>'
		const options = { width: 80, height: 40, emoji: 'from-font' as const }
		expect(await takumi.renderSvgInWorker(html, options)).toBe(
			await takumi.renderSvg(html, options),
		)
		expect(Buffer.from(await takumi.renderInWorker(html, options))).toEqual(
			await takumi.render(html, options),
		)
		const node = { type: 'container' as const, style: { backgroundColor: 'red' } }
		const pending = takumi.renderInWorker(node, { ...options, format: 'webp' })
		node.style.backgroundColor = 'blue'
		expect(Buffer.from(await pending)).toEqual(
			await takumi.render(
				{ ...node, style: { backgroundColor: 'red' } },
				{ ...options, format: 'webp' },
			),
		)
		const animation = await takumi.renderAnimationInWorker({
			width: 16,
			height: 16,
			fps: 2,
			format: 'webp',
			emoji: 'from-font',
			scenes: [{ node: html, durationMs: 500 }],
		})
		expect(Buffer.from(animation).toString('ascii', 8, 12)).toBe('WEBP')
	})

	it('initializes one live Worker and its font-set LRU without requiring a render input', async () => {
		await using host = await fixture()
		const consumer = host.require(Consumer.nodeAddress())
		const { takumi } = consumer
		await expect(takumi.prepareRenderer()).resolves.toBeUndefined()
		const first = await consumer.probe('a')
		const subsets = await Promise.all(
			Array.from({ length: 4 }, (_, i) =>
				prepareWorkerFonts([
					{ name: 'Subset-' + i, unicodeRange: [[0x4e00, 0x4e01]], data: new Uint8Array([i]) },
				]),
			),
		)
		// Three other sets leave the default entry intact. Repeating a set takes no new slot.
		for (const fonts of subsets.slice(0, 3)) await takumi.prepareRenderer({ fonts })
		await takumi.prepareRenderer({ fonts: subsets[0] })
		const repeated = await consumer.probe('a')
		expect(repeated.rendererId).toBe(first.rendererId)
		// Four distinct preparations evict the default entry from that same Worker.
		for (const fonts of subsets) await takumi.prepareRenderer({ fonts })
		const afterEviction = await consumer.probe('a')
		expect(afterEviction.threadId).toBe(first.threadId)
		expect(afterEviction.rendererId).not.toBe(first.rendererId)
	})

	it('loads ordinary fonts during preparation and rejects copied handles before dispatch', async () => {
		await using host = await fixture()
		const { takumi } = host.require(Consumer.nodeAddress())
		const fonts = await prepareWorkerFonts([new Uint8Array([1, 2, 3])])
		await expect(takumi.prepareRenderer({ fonts: structuredClone(fonts) })).rejects.toThrow(
			'original handle',
		)
		await expect(takumi.prepareRenderer({ fonts })).rejects.toMatchObject({ code: 'task_failed' })
		const aborted = new Error('cancel preparation')
		await expect(
			takumi.prepareRenderer({ fonts, signal: AbortSignal.abort(aborted) }),
		).rejects.toBe(aborted)
		await expect(takumi.prepareRenderer()).resolves.toBeUndefined()
	})

	it('dispatches prepared subsets only when their unicode range is needed', async () => {
		await using host = await fixture()
		const { takumi } = host.require(Consumer.nodeAddress())
		// Deliberately invalid bytes expose whether the native loader was invoked.
		const fonts = await prepareWorkerFonts([
			{
				name: 'Report',
				unicodeRange: [[0x4e00, 0x4e01]],
				data: new Uint8Array([1, 2, 3]),
			},
		])
		await takumi.prepareRenderer({ fonts })
		const options = { width: 160, height: 80, emoji: 'from-font' as const, fonts }
		const html = '<div style="font-family:Report">Hello</div>'
		const png = await takumi.renderInWorker(html, options)
		expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
		await expect(
			takumi.renderSvgInWorker(html.replace('Hello', '一'), options),
		).rejects.toMatchObject({
			code: 'task_failed',
		})
		await expect(
			takumi.renderInWorker(html, { ...options, fonts: structuredClone(fonts) }),
		).rejects.toThrow('original handle')
	})

	it('shares native resources across independent task bundles while keeping React in each bundle', async () => {
		await using host = await fixture()
		const consumer = host.require(Consumer.nodeAddress())
		const first = await consumer.probe('a')
		const second = await consumer.probe('a')
		const other = await consumer.probe('b')
		expect(first.isMainThread).toBe(false)
		expect(first.threadId).toBeGreaterThan(0)
		expect(second.moduleId).toBe(first.moduleId)
		expect(other.moduleId).not.toBe(first.moduleId)
		expect(other.threadId).toBe(first.threadId)
		expect(other.rendererId).toBe(first.rendererId)
		expect([...other.png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
		expect(other.svg).toContain('<svg')
	})

	it('keeps the main loop responsive, rejects excess work, and aborts queued work without parsing', async () => {
		await using host = await fixture()
		const consumer = host.require(Consumer.nodeAddress())
		const gate = new Int32Array(new SharedArrayBuffer(12))
		const blocked = consumer.probe('a', { gate })
		try {
			await expect.poll(() => Atomics.load(gate, 0), { timeout: 10_000 }).toBe(1)
			// The component is synchronously blocked inside its Worker; this timer must still run.
			await new Promise((resolve) => setTimeout(resolve, 10))
			expect(Atomics.load(gate, 2)).toBe(0)
			const controller = new AbortController()
			const reason = new Error('cancel queued render')
			const queued = consumer.takumi.renderInWorker('<div/>', { signal: controller.signal })
			await expect(consumer.takumi.renderInWorker('<div/>')).rejects.toMatchObject({
				code: 'queue_full',
			})
			controller.abort(reason)
			await expect(queued).rejects.toBe(reason)
			const preparation = new AbortController()
			const preparing = consumer.takumi.prepareRenderer({ signal: preparation.signal })
			preparation.abort(reason)
			await expect(preparing).rejects.toBe(reason)
		} finally {
			Atomics.store(gate, 1, 1)
			Atomics.notify(gate, 1)
			await blocked
		}
		await expect(
			consumer.takumi.renderInWorker('<div/>', { signal: AbortSignal.abort(new Error('stopped')) }),
		).rejects.toThrow('stopped')
	})

	it('retires a cancelled task thread before accepting replacement work', async () => {
		await using host = await fixture()
		const consumer = host.require(Consumer.nodeAddress())
		const first = await consumer.probe('a')
		const gate = new Int32Array(new SharedArrayBuffer(12))
		const controller = new AbortController()
		const reason = new Error('stop worker')
		const pending = consumer.probe('a', { gate }, controller.signal)
		try {
			await expect.poll(() => Atomics.load(gate, 0)).toBe(1)
			controller.abort(reason)
			await expect(pending).rejects.toBe(reason)
			const replacement = await consumer.probe('b')
			expect(replacement.threadId).not.toBe(first.threadId)
			expect(replacement.moduleId).not.toBe(first.moduleId)
			expect([...replacement.png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
		} finally {
			Atomics.store(gate, 1, 1)
			Atomics.notify(gate, 1)
			await pending.catch(() => {})
		}
	})

	it('rejects local-only options and main-thread use of the Worker leaf', async () => {
		await using host = await fixture()
		const { takumi } = host.require(Consumer.nodeAddress())
		await expect(takumi.renderInWorker('<div/>', { renderer: {} } as never)).rejects.toThrow(
			'worker-local template',
		)
		await expect(
			takumi.renderInWorker('<div/>', {
				images: { sources: [{ src: 'x', data: () => new Uint8Array() }] },
			} as never),
		).rejects.toMatchObject({ code: 'invalid_input' })
		await expect(renderOnMain('<div/>')).rejects.toThrow('inside a Worker task')
	})
})
