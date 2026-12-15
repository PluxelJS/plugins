import {
	Image as NativeImage,
	SvgExportFlag,
	createCanvas as createNativeCanvas,
} from '@napi-rs/canvas'
import {
	CanvasError,
	CanvasStoppedError,
	type CanvasWorkerAdapter,
	type CanvasWorkerSnapshot,
	type DecodeImageOptions,
} from './contracts.ts'
import { abortReason, DecodeScheduler, waitForDecode } from './decode-scheduler.ts'
import {
	assertCanvasDimensions,
	normalizeCanvasWorkerSnapshot,
	resolveDecodeOptions,
} from './worker-internal.ts'

/** Create a caller-owned native Canvas adapter from a detached host policy snapshot. */
export function createCanvasWorkerAdapter(snapshot: CanvasWorkerSnapshot): CanvasWorkerAdapter {
	const normalized = normalizeCanvasWorkerSnapshot(snapshot)
	const scheduler = new DecodeScheduler(
		normalized.decodeLimits.maxConcurrent,
		normalized.decodeLimits.maxQueued,
		normalized.decodeLimits.maxQueued,
	)
	const schedulerOwner = scheduler.createOwner()
	let active = true
	const requireActive = (): void => {
		if (!active) throw new CanvasStoppedError('Canvas worker adapter is closed')
	}
	function decode(data: Uint8Array, options: DecodeImageOptions, placeholder?: NativeImage) {
		if (!(data instanceof Uint8Array) || data.byteLength <= 0) {
			throw new CanvasError('invalid_image', 'decodeImage() requires non-empty Uint8Array data')
		}
		if (data.byteLength > normalized.limits.maxImageBytes) {
			throw new CanvasError(
				'image_bytes_exceeded',
				`Encoded image is ${data.byteLength} bytes; the configured limit is ${normalized.limits.maxImageBytes}`,
			)
		}
		const { dataOwnership, signal } = resolveDecodeOptions(options)
		return scheduler.run(schedulerOwner, signal, async (hold): Promise<NativeImage> => {
			if (signal?.aborted) throw abortReason(signal)
			const source = dataOwnership === 'owned' ? data : Buffer.from(data)
			const task = decodeNativeImageInto(
				placeholder ?? new NativeImage(),
				source,
				placeholder ? signal : undefined,
			)
			// Only a private image can outlive the caller's wait.
			let result = task
			if (!placeholder && signal) {
				hold(task)
				result = waitForDecode(task, signal)
			}
			const decoded = await result
			assertCanvasDimensions(decoded.width, decoded.height, normalized.limits)
			return decoded
		})
	}

	const adapter: CanvasWorkerAdapter = {
		snapshot: normalized,
		async close() {
			active = false
			await scheduler.close(new CanvasStoppedError('Canvas worker adapter is closed'))
		},
		createCanvas(width, height) {
			requireActive()
			assertCanvasDimensions(width, height, normalized.limits)
			const canvas = createNativeCanvas(width, height)
			canvas.getContext('2d').font = `10px ${normalized.font.cssFamily}`
			return canvas
		},
		createSvgCanvas(width, height, options = {}) {
			requireActive()
			assertCanvasDimensions(width, height, normalized.limits)
			const flags =
				options.mode === 'text-to-paths'
					? SvgExportFlag.ConvertTextToPaths
					: options.mode === 'relative-paths'
						? SvgExportFlag.RelativePathEncoding
						: SvgExportFlag.NoPrettyXML
			const canvas = createNativeCanvas(width, height, flags)
			canvas.getContext('2d').font = `10px ${normalized.font.cssFamily}`
			return canvas
		},
		createImage() {
			requireActive()
			return new NativeImage()
		},
		async decodeImageInto(image, data, options = {}) {
			requireActive()
			if (!(image instanceof NativeImage)) {
				throw new CanvasError(
					'invalid_image',
					'decodeImageInto() requires a worker-local Canvas Image',
				)
			}
			return decode(data, options, image)
		},
		async decodeImage(data, options = {}) {
			requireActive()
			return decode(data, options)
		},
	}
	return Object.freeze(adapter)
}

function decodeNativeImageInto(
	image: NativeImage,
	source: Uint8Array,
	placeholderSignal?: AbortSignal,
): Promise<NativeImage> {
	return new Promise<NativeImage>((resolve, reject) => {
		let settled = false
		const settle = (error?: CanvasError): void => {
			if (settled) return
			settled = true
			image.onload = undefined
			image.onerror = undefined
			// A caller can reuse the placeholder as soon as its promise settles.
			if (placeholderSignal?.aborted) reject(abortReason(placeholderSignal))
			else if (error) reject(error)
			else resolve(image)
		}
		const fail = (cause: unknown) =>
			settle(
				new CanvasError('invalid_image', 'Native image decoder rejected the image data', { cause }),
			)
		image.onload = () => {
			// Defer decode until the native onload callback releases its mutable borrow.
			void Promise.resolve()
				.then(() => image.decode())
				.then(() => settle(), fail)
		}
		image.onerror = fail
		try {
			image.src = source
		} catch (cause) {
			fail(cause)
		}
	})
}

export { CanvasError, CanvasStoppedError } from './contracts.ts'
export type {
	CanvasErrorCode,
	CanvasResourceLimits,
	CanvasTextResourceLimits,
	CanvasWorkerAdapter,
	CanvasWorkerDecodeLimits,
	CanvasWorkerFontSnapshot,
	CanvasWorkerSnapshot,
	DecodeImageOptions,
	SvgCanvasOptions,
} from './contracts.ts'
export type { Canvas, Image, SKRSContext2D, SvgCanvas } from '@napi-rs/canvas'
