import type { Renderer } from '@takumi-rs/core'
import { describe, expect, it } from 'vitest'
import { decodeFonts, encodeFonts, prepareWorkerFonts } from '../src/fonts.ts'
import { getWorkerRenderer } from '../src/renderer-cache.ts'

function backend() {
	return class {} as unknown as typeof Renderer
}

describe('worker font-set resource cache', () => {
	it('uses content and metadata across cloned input, owning retained bytes', async () => {
		const Backend = backend()
		const data = new Uint8Array([1, 2, 3])
		const first = getWorkerRenderer(Backend, [{ name: 'Report', data }])
		data[0] = 9
		const repeated = getWorkerRenderer(Backend, [
			{ name: 'Report', data: new Uint8Array([1, 2, 3]) },
		])
		expect(repeated).toBe(first)
		const font = first.fonts[0]!
		if (typeof font === 'string' || !('data' in font) || typeof font.data !== 'function')
			throw new Error('Expected keyed font loader')
		expect([...new Uint8Array((await font.data()) as Uint8Array)]).toEqual([1, 2, 3])
		expect(getWorkerRenderer(Backend, [{ name: 'Report', data }])).not.toBe(first)
		for (const metadata of [
			{ name: 'Other' },
			{ weight: 700 },
			{ style: 'italic' },
			{ subsetOf: 'Report' },
			{ subsetRank: 1 },
			{ generic: 'serif' as const },
			{ unicodeRange: [[0x4e00, 0x9fff]] as [number, number][] },
		])
			expect(
				getWorkerRenderer(Backend, [
					{ name: 'Report', data: new Uint8Array([1, 2, 3]), ...metadata },
				]),
			).not.toBe(first)
	})

	it('isolates font order and native backends and evicts the least recently used set', () => {
		const Backend = backend()
		const a = { name: 'A', data: new Uint8Array([1]) }
		const b = { name: 'B', data: new Uint8Array([2]) }
		const first = getWorkerRenderer(Backend, [a, b])
		const second = getWorkerRenderer(Backend, [b, a])
		expect(second).not.toBe(first)
		expect(getWorkerRenderer(backend(), [a, b])).not.toBe(first)
		getWorkerRenderer(Backend, [{ data: new Uint8Array([3]) }])
		getWorkerRenderer(Backend, [{ data: new Uint8Array([4]) }])
		expect(getWorkerRenderer(Backend, [a, b])).toBe(first)
		getWorkerRenderer(Backend, [{ data: new Uint8Array([5]) }])
		expect(getWorkerRenderer(Backend, [a, b])).toBe(first)
		expect(getWorkerRenderer(Backend, [b, a])).not.toBe(second)
	})
})

describe('prepared Worker fonts', () => {
	it('shares private storage after transport, with the same cache key as equivalent raw input', async () => {
		const Backend = backend()
		const data = new Uint8Array([9, 1, 2, 3, 9])
		const unicodeRange: [number, number][] = [[32, 127]]
		const prepared = await prepareWorkerFonts([
			{ name: 'Report', data: data.subarray(1, 4), unicodeRange },
		])
		expect(Object.isFrozen(prepared)).toBe(true)
		expect(prepared).toEqual({ size: 1, byteLength: 3 })
		data.fill(0)
		unicodeRange[0]![0] = 50

		const encoded = encodeFonts(prepared)!
		const cloned = structuredClone(encoded)
		const restored = decodeFonts(cloned)!
		const entry = getWorkerRenderer(Backend, restored)
		const first = entry.fonts[0]!
		if (typeof first === 'string' || !('data' in first) || typeof first.data !== 'function')
			throw new Error('Expected keyed font loader')
		const owned = await first.data()
		expect(owned).toEqual(new Uint8Array([1, 2, 3]))
		expect(owned).toHaveProperty('buffer', expect.any(SharedArrayBuffer))
		expect(first.unicodeRange).toEqual([[32, 127]])
		expect(
			getWorkerRenderer(Backend, [
				{ name: 'Report', data: new Uint8Array([1, 2, 3]), unicodeRange: [[32, 127]] },
			]),
		).toBe(entry)
		expect(getWorkerRenderer(Backend, prepared)).toBe(entry)
		expect(
			getWorkerRenderer(Backend, [
				{ name: 'Report', data: new Uint8Array([1, 2, 3]), unicodeRange },
			]),
		).not.toBe(entry)
		expect(() => encodeFonts(structuredClone(prepared))).toThrow('original handle')
	})

	it('observes cancellation before allocation and between chunks, and bounds the prepared set', async () => {
		const reason = new Error('revision changed')
		await expect(prepareWorkerFonts([], AbortSignal.abort(reason))).rejects.toBe(reason)
		const controller = new AbortController()
		const megabyte = new Uint8Array(1024 * 1024)
		const pending = prepareWorkerFonts([megabyte, megabyte], controller.signal)
		controller.abort(reason)
		await expect(pending).rejects.toBe(reason)
		await expect(prepareWorkerFonts(Array.from({ length: 65 }, () => megabyte))).rejects.toThrow(
			RangeError,
		)
		await expect(prepareWorkerFonts([{ data: () => megabyte }] as never)).rejects.toThrow(TypeError)
	})
})
