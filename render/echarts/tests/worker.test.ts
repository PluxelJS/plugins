import {
	createCanvasWorkerAdapter,
	type CanvasWorkerAdapter,
	type CanvasWorkerSnapshot,
	type Image,
} from '@pluxel/plugin-canvas/worker'
import * as v from 'valibot'
import { describe, expect, it, vi } from 'vitest'
import { EChartsConfig } from '../src/config.ts'
import { assertEChartsVersion } from '../src/errors.ts'
import { renderECharts, type RenderEngineInput } from '../src/render-engine.ts'
import worker, {
	createEChartsWorkerHandler,
	type EChartsWorkerInput,
	type EChartsWorkerOutput,
} from '../src/worker.ts'

const canvasSnapshot = {
	limits: {
		maxWidth: 1_024,
		maxHeight: 1_024,
		maxPixels: 1_048_576,
		maxImageBytes: 1024 * 1024,
	},
	textLimits: {
		maxTextCharacters: 100_000,
		maxRichTextItems: 2_048,
		maxTextCacheCharacters: 1_000_000,
	},
	decodeLimits: { maxConcurrent: 1, maxQueued: 32 },
	font: { cssFamily: 'sans-serif', revision: 0 },
} satisfies CanvasWorkerSnapshot

describe('ECharts worker rendering', () => {
	it('renders declarative SVG images through a fresh worker-local Canvas adapter', async () => {
		const response = await run(
			renderInput(
				imageOption([
					`data:image/svg+xml,${encodeURIComponent(
						'<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="#2563eb"/></svg>',
					)}`,
				]),
			),
		)

		expect(response).toMatchObject({
			ok: true,
			result: { mediaType: 'image/png', width: 32, height: 32 },
		})
		if (!response.ok) throw new Error('Expected the ECharts worker render to succeed')
		expect([...response.result.data.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
	})

	it('does not reinterpret ordinary data URL text as an image source', async () => {
		const response = await run(
			renderInput(
				{
					title: { text: 'data:text/plain,this-is-label-text' },
					xAxis: { type: 'category', data: ['A'] },
					yAxis: { type: 'value' },
					series: [{ type: 'bar', data: [1] }],
				},
				{ maxDataUrlBytes: 4 },
			),
		)

		expect(response).toMatchObject({ ok: true, result: { mediaType: 'image/png' } })
	})

	it('bounds distinct and aggregate image sources before native decode', async () => {
		const sources = ['#ef4444', '#22c55e', '#3b82f6'].map(
			(color) =>
				`data:image/svg+xml,${encodeURIComponent(
					`<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="${color}"/></svg>`,
				)}`,
		)

		const imageCountResponse = await run(
			renderInput(imageOption(sources), { maxImages: 2, maxTotalImagePixels: 20 }),
		)
		expect(imageCountResponse).toMatchObject({
			ok: false,
			error: { code: 'image_source_too_large' },
		})

		const imageBytesResponse = await run(
			renderInput(
				imageOption([
					'data:application/octet-stream;base64,AA==',
					'data:application/octet-stream;base64,AQ==',
				]),
				{ maxImages: 2, maxTotalImageBytes: 1 },
			),
		)
		expect(imageBytesResponse).toMatchObject({
			ok: false,
			error: { code: 'image_source_too_large' },
		})
	})

	it('checks encoded output before it leaves the worker boundary', async () => {
		const response = await run(
			renderInput(
				{
					xAxis: { type: 'category', data: ['A', 'B', 'C'] },
					yAxis: { type: 'value' },
					series: [{ type: 'bar', data: [3, 7, 5] }],
				},
				{ maxOutputBytes: 8 },
			),
		)

		expect(response).toMatchObject({
			ok: false,
			error: { code: 'output_too_large' },
		})
	})
})

describe('ECharts render execution settlement', () => {
	it('rejects incompatible package or engine versions before rendering', () => {
		expect(() => assertEChartsVersion('6.1.0')).not.toThrow()
		expect(() => assertEChartsVersion('5.6.0')).toThrow(
			expect.objectContaining({ code: 'render_failed', message: expect.stringContaining('5.6.0') }),
		)
	})

	it('defaults aggregate decoded images to one maximum Canvas surface', () => {
		expect(v.parse(EChartsConfig, {}).maxTotalImagePixels).toBe(16_777_216)
	})

	it('reports a Canvas allocation policy violation as a render failure', async () => {
		const response = await run(renderInput({}, { width: canvasSnapshot.limits.maxWidth + 1 }))
		expect(response).toMatchObject({ ok: false, error: { code: 'render_failed' } })
	})

	it('aborts and waits for the remaining render-local image tasks after one image fails', async () => {
		const native = createCanvasWorkerAdapter(canvasSnapshot)
		const failure = new Error('first image failed')
		const first = Promise.withResolvers<Image>()
		const releaseAbortedDecodes = Promise.withResolvers<void>()
		const allPendingObservedAbort = Promise.withResolvers<void>()
		let aborts = 0
		const signals: AbortSignal[] = []
		const canvas: CanvasWorkerAdapter = {
			...native,
			async decodeImageInto(image, _data, options) {
				const signal = options?.signal
				if (!signal) throw new Error('Expected a render-local decode signal')
				const call = signals.push(signal)
				if (call === 1) return first.promise
				signal.addEventListener(
					'abort',
					() => {
						if (++aborts === 2) allPendingObservedAbort.resolve()
					},
					{ once: true },
				)
				if (call === 3) first.reject(failure)
				await releaseAbortedDecodes.promise
				// One decoder completes late, the other reports cancellation.
				if (call === 3) signal.throwIfAborted()
				return image
			},
		}
		const rendering = renderECharts(
			renderInput(
				imageOption([
					'data:application/octet-stream;base64,AA==',
					'data:application/octet-stream;base64,AQ==',
					'data:application/octet-stream;base64,Ag==',
				]),
			),
			canvas,
		)
		const onSettled = vi.fn()
		void rendering.then(onSettled, onSettled)

		await allPendingObservedAbort.promise
		await new Promise<void>((resolve) => setImmediate(resolve))
		expect(onSettled).not.toHaveBeenCalled()
		expect(signals).toHaveLength(3)
		expect(signals.every((signal) => signal.aborted)).toBe(true)

		releaseAbortedDecodes.resolve()
		await expect(rendering).rejects.toMatchObject({ code: 'image_load_failed', cause: failure })
		expect(onSettled).toHaveBeenCalledOnce()
		await native.close()
	})

	it('reports a native image failure only after the Canvas adapter closes', async () => {
		const native = createCanvasWorkerAdapter(canvasSnapshot)
		const closeStarted = Promise.withResolvers<void>()
		const releaseClose = Promise.withResolvers<void>()
		const handler = createEChartsWorkerHandler(() => ({
			...native,
			async close() {
				closeStarted.resolve()
				await releaseClose.promise
				await native.close()
			},
		}))
		// The data URL is valid, but its single byte cannot be decoded as an image.
		const handling = handler({
			render: renderInput(imageOption(['data:application/octet-stream;base64,AA=='])),
			canvas: canvasSnapshot,
		} satisfies EChartsWorkerInput)
		const onSettled = vi.fn()
		void handling.then(onSettled, onSettled)

		await closeStarted.promise
		await Promise.resolve()
		expect(onSettled).not.toHaveBeenCalled()

		releaseClose.resolve()
		await expect(handling).resolves.toMatchObject({
			ok: false,
			error: { code: 'image_load_failed' },
		})
		expect(() => native.createImage()).toThrow(expect.objectContaining({ code: 'stopped' }))
	})
})

async function run(render: RenderEngineInput): Promise<EChartsWorkerOutput> {
	return worker({
		render,
		canvas: canvasSnapshot,
	} satisfies EChartsWorkerInput)
}

function renderInput(
	option: RenderEngineInput['option'],
	overrides: Partial<Omit<RenderEngineInput, 'option'>> = {},
): RenderEngineInput {
	return {
		width: 32,
		height: 32,
		devicePixelRatio: 1,
		option,
		theme: {},
		injectOptionFont: false,
		defaultFontCssFamily: 'sans-serif',
		output: { format: 'png' },
		maxDataUrlBytes: 1024,
		maxImages: 32,
		maxTotalImageBytes: 4_096,
		maxTotalImagePixels: 1_048_576,
		maxOutputBytes: 1024 * 1024,
		...overrides,
	}
}

function imageOption(images: readonly string[]): RenderEngineInput['option'] {
	return {
		graphic: {
			elements: images.map((image, index) => ({
				type: 'image',
				left: index * 4,
				top: 0,
				style: { image, width: 4, height: 4 },
			})),
		},
	}
}
