import { createHash } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import type { Font, FontDetails } from '@takumi-rs/core'

export const MAX_FONT_BYTES = 64 * 1024 * 1024
const CHUNK_BYTES = 1024 * 1024
const REGISTRY = Symbol.for('@pluxel/plugin-takumi/prepared-fonts/v1')
declare const fontSet: unique symbol

/** A process-local, immutable snapshot. Drop the handle when its source revision changes. */
export interface WorkerFontSet {
	readonly [fontSet]: true
	readonly size: number
	readonly byteLength: number
}

type Face = {
	descriptor: Omit<FontDetails, 'data'>
	bytes: Uint8Array
}
type KeyedFace = Face & { key: string }
type Snapshot = { entries: KeyedFace[]; byteLength: number }
export type WorkerFonts = readonly Font[] | WorkerFontSet
export type TransportFonts = readonly Font[] | Snapshot

// Host entry points can be bundled independently. Only the opaque token is visible to callers.
// No strong reference to a token, input buffer or plugin generation is kept by this registry.
type Registry = WeakMap<WorkerFontSet, Snapshot>
const scope = globalThis as typeof globalThis & { [REGISTRY]?: Registry }
const snapshots = (scope[REGISTRY] ??= new WeakMap())

function face(font: Font): Face {
	const desc = font instanceof ArrayBuffer || ArrayBuffer.isView(font) ? { data: font } : font
	const { data, name, weight, style, subsetOf, subsetRank, generic, unicodeRange } = desc
	if (!(data instanceof ArrayBuffer) && !(data instanceof Uint8Array))
		throw new TypeError('Worker fonts require concrete ArrayBuffer or Uint8Array data')
	return {
		descriptor: {
			name,
			weight,
			style,
			subsetOf,
			subsetRank,
			generic,
			unicodeRange: unicodeRange?.map(([start, end]) => [start, end]),
		},
		bytes: data instanceof ArrayBuffer ? new Uint8Array(data) : data,
	}
}

function digest(descriptor: Face['descriptor']) {
	return createHash('sha256').update(JSON.stringify(descriptor))
}

/**
 * Prepare up to 64 MiB of concrete fonts once for repeated Worker renders.
 * Input is borrowed until settlement. Copying and hashing yield between 1 MiB chunks.
 * The original handle can be passed to any Takumi Worker method in this realm.
 */
export async function prepareWorkerFonts(
	fonts: readonly Font[],
	signal?: AbortSignal,
): Promise<WorkerFontSet> {
	signal?.throwIfAborted()
	const faces = fonts.map(face)
	const byteLength = faces.reduce((sum, item) => sum + item.bytes.byteLength, 0)
	if (byteLength > MAX_FONT_BYTES)
		throw new RangeError('Prepared Worker fonts exceed the 64 MiB renderer cache budget')
	const entries: KeyedFace[] = []
	let remaining = CHUNK_BYTES
	for (const { descriptor, bytes: source } of faces) {
		const hash = digest(descriptor)
		const bytes = new Uint8Array(new SharedArrayBuffer(source.byteLength))
		for (let start = 0; start < bytes.byteLength;) {
			if (remaining === 0) {
				await setImmediate()
				signal?.throwIfAborted()
				remaining = CHUNK_BYTES
			}
			const end = Math.min(start + remaining, bytes.byteLength)
			bytes.set(source.subarray(start, end), start)
			hash.update(bytes.subarray(start, end))
			remaining -= end - start
			start = end
		}
		entries.push({ descriptor, bytes, key: hash.digest('hex') })
	}
	return register({ entries, byteLength })
}

function register(snapshot: Snapshot): WorkerFontSet {
	const token = Object.freeze({
		size: snapshot.entries.length,
		byteLength: snapshot.byteLength,
	}) as WorkerFontSet
	snapshots.set(token, snapshot)
	return token
}

function isFontArray(input: WorkerFonts | TransportFonts): input is readonly Font[] {
	return Array.isArray(input)
}

export function encodeFonts(input?: WorkerFonts): TransportFonts | undefined {
	if (input === undefined) return undefined
	if (isFontArray(input)) return input
	return encodePreparedFonts(input)
}

export function encodePreparedFonts(input?: WorkerFontSet): Snapshot | undefined {
	if (input === undefined) return undefined
	const snapshot = snapshots.get(input)
	if (!snapshot) throw new TypeError('Pass the original handle returned by prepareWorkerFonts()')
	return snapshot
}

export function decodeFonts(input?: TransportFonts): WorkerFonts | undefined {
	if (input === undefined) return undefined
	return isFontArray(input) ? input : register(input)
}

/** Raw and prepared fonts share the same cache identity, including subset metadata and order. */
export function rendererFonts(input: WorkerFonts): Snapshot & { owned: boolean } {
	const fonts = encodeFonts(input)!
	if (!isFontArray(fonts)) return { ...fonts, owned: true }
	let byteLength = 0
	const entries = fonts.map((font) => {
		const { descriptor, bytes } = face(font)
		byteLength += bytes.byteLength
		return { descriptor, bytes, key: digest(descriptor).update(bytes).digest('hex') }
	})
	return { entries, byteLength, owned: false }
}
