import { AsyncLocalStorage } from 'node:async_hooks'
import type { CanvasWorkerAdapter, Image, SKRSContext2D } from '@pluxel/plugin-canvas/worker'
import * as echarts from 'echarts'
import type { EChartsOption, EChartsType, SetOptionOpts } from 'echarts'
import { assertEChartsVersion, EChartsError } from './errors.ts'
import type { EChartsTheme } from './index.ts'

const PLATFORM_STATE_KEY = Symbol.for('@pluxel/echarts.render-engine.v3')

export type RenderOutput = Readonly<{
	format: 'png' | 'jpeg' | 'webp'
	quality?: number
}>

export type RenderEngineInput = Readonly<{
	width: number
	height: number
	devicePixelRatio: number
	option: EChartsOption
	theme: string | EChartsTheme
	injectOptionFont: boolean
	defaultFontCssFamily: string
	locale?: string
	setOption?: Readonly<SetOptionOpts>
	output: RenderOutput
	maxDataUrlBytes: number
	maxImages: number
	maxTotalImageBytes: number
	maxTotalImagePixels: number
	maxOutputBytes: number
}>

export type RenderEngineResult = Readonly<{
	data: Uint8Array
	mediaType: 'image/png' | 'image/jpeg' | 'image/webp'
	width: number
	height: number
	devicePixelRatio: number
}>

type RenderScope = {
	readonly canvas: CanvasWorkerAdapter
	readonly defaultFontCssFamily: string
	readonly signal: AbortSignal
	readonly maxDataUrlBytes: number
	readonly maxImages: number
	readonly maxTotalImageBytes: number
	readonly maxTotalImagePixels: number
	imageSources?: Map<string, Uint8Array>
	imageKeys?: Map<string, string>
	readonly pendingImages: Set<Promise<void>>
	readonly renderId: number
	imageBytes: number
	imagePixels: number
	nextImageId: number
	measureContext?: SKRSContext2D
}

type PlatformState = {
	readonly version: 3
	readonly storage: AsyncLocalStorage<RenderScope>
	nextRenderId: number
}

let cachedPlatformState: PlatformState | undefined

export async function renderECharts(
	input: RenderEngineInput,
	canvas: CanvasWorkerAdapter,
): Promise<RenderEngineResult> {
	assertEChartsVersion(echarts.version)
	const platformState = getPlatformState()
	const images = new AbortController()
	const scope: RenderScope = {
		canvas,
		defaultFontCssFamily: input.defaultFontCssFamily,
		signal: images.signal,
		maxDataUrlBytes: input.maxDataUrlBytes,
		maxImages: input.maxImages,
		maxTotalImageBytes: input.maxTotalImageBytes,
		maxTotalImagePixels: input.maxTotalImagePixels,
		pendingImages: new Set(),
		renderId: platformState.nextRenderId++,
		imageBytes: 0,
		imagePixels: 0,
		nextImageId: 0,
	}
	let chart: EChartsType | undefined
	try {
		const option = rewriteDataUrlsInPlace(input.option, scope)
		// Rewriting is complete; keep decoded bytes, but do not retain large source strings during render.
		scope.imageKeys = undefined
		const optionWithFont = input.injectOptionFont
			? applyOptionDefaultFont(option, input.defaultFontCssFamily)
			: option
		const physicalWidth = Math.ceil(input.width * input.devicePixelRatio)
		const physicalHeight = Math.ceil(input.height * input.devicePixelRatio)
		const root = canvas.createCanvas(physicalWidth, physicalHeight)
		const data = await platformState.storage.run(scope, async () => {
			chart = echarts.init(root as unknown as HTMLElement, input.theme, {
				renderer: 'canvas',
				ssr: true,
				width: input.width,
				height: input.height,
				devicePixelRatio: input.devicePixelRatio,
				...(input.locale === undefined ? {} : { locale: input.locale }),
			})
			chart.setOption(optionWithFont, input.setOption)
			await flushWithImages(chart, scope)
			return input.output.format === 'png'
				? root.encode('png')
				: root.encode(input.output.format, input.output.quality)
		})
		if (data.byteLength > input.maxOutputBytes) {
			throw new EChartsError(
				'output_too_large',
				`ECharts output is ${data.byteLength} bytes; the configured limit is ${input.maxOutputBytes}`,
			)
		}
		return Object.freeze({
			data,
			mediaType: mediaTypeFor(input.output.format),
			width: input.width,
			height: input.height,
			devicePixelRatio: input.devicePixelRatio,
		})
	} catch (cause) {
		if (cause instanceof EChartsError) throw cause
		throw new EChartsError('render_failed', 'Apache ECharts server rendering failed', { cause })
	} finally {
		// A failed image or chart can leave sibling decodes in flight.
		images.abort(new DOMException('ECharts render scope settled', 'AbortError'))
		await Promise.allSettled(scope.pendingImages)
		chart?.dispose()
	}
}

function getPlatformState(): PlatformState {
	if (cachedPlatformState) return cachedPlatformState
	const globalRecord = globalThis as unknown as Record<PropertyKey, unknown>
	const existing = globalRecord[PLATFORM_STATE_KEY]
	if (existing !== undefined) {
		if (
			!existing ||
			typeof existing !== 'object' ||
			(existing as Partial<PlatformState>).version !== 3 ||
			!((existing as Partial<PlatformState>).storage instanceof AsyncLocalStorage) ||
			typeof (existing as Partial<PlatformState>).nextRenderId !== 'number' ||
			!Number.isSafeInteger((existing as Partial<PlatformState>).nextRenderId)
		) {
			throw new EChartsError(
				'render_failed',
				'Process-global @pluxel/plugin-echarts platform state is incompatible',
			)
		}
		cachedPlatformState = existing as PlatformState
		return cachedPlatformState
	}
	const state: PlatformState = Object.seal({
		version: 3,
		storage: new AsyncLocalStorage<RenderScope>(),
		nextRenderId: 0,
	})
	echarts.setPlatformAPI({
		createCanvas(width = 32, height = 32) {
			return requireRenderScope().canvas.createCanvas(width, height) as unknown as HTMLCanvasElement
		},
		measureText(text, font) {
			const scope = requireRenderScope()
			const context = (scope.measureContext ??= scope.canvas.createCanvas(1, 1).getContext('2d'))
			context.font = font || `12px ${scope.defaultFontCssFamily}`
			return context.measureText(text)
		},
		loadImage(src, onload, onerror) {
			const scope = requireRenderScope()
			const image = scope.canvas.createImage()
			const task = loadPlatformImage(scope, image, String(src), onload, onerror)
			scope.pendingImages.add(task)
			const remove = () => scope.pendingImages.delete(task)
			void task.then(remove, remove)
			return image as unknown as HTMLImageElement
		},
	})
	Object.defineProperty(globalThis, PLATFORM_STATE_KEY, {
		configurable: false,
		enumerable: false,
		value: state,
		writable: false,
	})
	cachedPlatformState = state
	return cachedPlatformState
}

function requireRenderScope(): RenderScope {
	const scope = (globalThis as unknown as Record<PropertyKey, PlatformState>)[
		PLATFORM_STATE_KEY
	]?.storage.getStore()
	if (!scope) {
		throw new EChartsError(
			'render_failed',
			'ECharts platform resources are only available inside renderECharts()',
		)
	}
	return scope
}

async function loadPlatformImage(
	scope: RenderScope,
	image: Image,
	src: string,
	onload: () => void,
	onerror: () => void,
): Promise<void> {
	let callbackInvoked = false
	try {
		const bytes = resolveImageSource(scope, src)
		await scope.canvas.decodeImageInto(image, bytes, {
			signal: scope.signal,
			dataOwnership: 'owned',
		})
		scope.signal.throwIfAborted()
		recordDecodedImage(scope, image)
		callbackInvoked = true
		onload.call(image)
	} catch (cause) {
		scope.signal.throwIfAborted()
		if (!callbackInvoked) {
			try {
				onerror.call(image)
			} catch {
				// Preserve the image failure as the public branch signal.
			}
		}
		if (cause instanceof EChartsError) throw cause
		if (hasErrorCode(cause, 'decode_busy')) {
			throw new EChartsError('render_busy', 'Canvas worker image decode queue is full', {
				cause,
			})
		}
		throw new EChartsError('image_load_failed', 'ECharts image loading failed', { cause })
	}
}

async function flushWithImages(chart: EChartsType, scope: RenderScope): Promise<void> {
	for (let pass = 0; pass < 100; pass += 1) {
		chart.getZr().flush()
		if (scope.pendingImages.size === 0) return
		await Promise.all(scope.pendingImages)
	}
	throw new EChartsError('render_failed', 'ECharts image loading did not settle after 100 passes')
}

function rewriteDataUrlsInPlace(option: EChartsOption, scope: RenderScope): EChartsOption {
	rewriteOwnedValue(option, scope, new WeakSet())
	return option
}

function rewriteOwnedValue(
	value: unknown,
	scope: RenderScope,
	seen: WeakSet<object>,
	property?: string,
): unknown {
	if (typeof value === 'string') {
		if (value.startsWith('image://data:')) return rewriteDataUrlString(value, scope)
		return property === 'image' && value.startsWith('data:')
			? rewriteDataUrlString(value, scope)
			: value
	}
	if (!value || typeof value !== 'object' || seen.has(value)) return value
	seen.add(value)
	if (Array.isArray(value)) {
		for (let index = 0; index < value.length; index += 1) {
			value[index] = rewriteOwnedValue(value[index], scope, seen, property)
		}
		return value
	}
	if (!isPlainRecord(value)) return value
	for (const [key, item] of Object.entries(value)) {
		value[key] = rewriteOwnedValue(item, scope, seen, key)
	}
	return value
}

function rewriteDataUrlString(value: string, scope: RenderScope): string {
	if (value.startsWith('data:')) return registerImageSource(scope, value)
	if (value.startsWith('image://data:')) {
		return `image://${registerImageSource(scope, value.slice('image://'.length))}`
	}
	return value
}

function registerImageSource(scope: RenderScope, source: string): string {
	const imageKeys = (scope.imageKeys ??= new Map())
	const existing = imageKeys.get(source)
	if (existing) return existing
	if (imageKeys.size >= scope.maxImages) {
		throw new EChartsError(
			'image_source_too_large',
			`ECharts render exceeds the configured ${scope.maxImages} distinct image source limit`,
		)
	}
	const bytes = decodeDataUrl(source, scope.maxDataUrlBytes)
	if (bytes.byteLength > scope.maxTotalImageBytes - scope.imageBytes) {
		throw new EChartsError(
			'image_source_too_large',
			`ECharts image sources exceed the configured ${scope.maxTotalImageBytes} aggregate byte limit`,
		)
	}
	const key = `pluxel-image:${scope.renderId}:${scope.nextImageId++}`
	imageKeys.set(source, key)
	const imageSources = (scope.imageSources ??= new Map())
	imageSources.set(key, bytes)
	scope.imageBytes += bytes.byteLength
	return key
}

function resolveImageSource(scope: RenderScope, source: string): Uint8Array {
	const registered = scope.imageSources?.get(source)
	if (registered) return registered
	if (source.startsWith('data:')) {
		const key = registerImageSource(scope, source)
		return scope.imageSources!.get(key)!
	}
	throw new EChartsError(
		'unsupported_image_source',
		'ECharts server rendering accepts data URL strings; fetch remote images before render()',
	)
}

function recordDecodedImage(scope: RenderScope, image: Image): void {
	const pixels = image.width * image.height
	if (!Number.isSafeInteger(pixels) || pixels <= 0) {
		throw new EChartsError('image_load_failed', 'Decoded ECharts image dimensions are invalid')
	}
	if (pixels > scope.maxTotalImagePixels - scope.imagePixels) {
		throw new EChartsError(
			'image_source_too_large',
			`Decoded ECharts images exceed the configured ${scope.maxTotalImagePixels} aggregate pixel limit`,
		)
	}
	scope.imagePixels += pixels
}

function hasErrorCode(value: unknown, code: string): boolean {
	return Boolean(value && typeof value === 'object' && (value as { code?: unknown }).code === code)
}

function decodeDataUrl(source: string, maxBytes: number): Uint8Array {
	if (source.length > maxBytes * 4 + 4_096) {
		throw new EChartsError(
			'image_source_too_large',
			`Image data URL exceeds the configured ${maxBytes} byte limit`,
		)
	}
	const comma = source.indexOf(',')
	if (!source.startsWith('data:') || comma < 5) {
		throw new EChartsError('invalid_image_source', 'Image source is not a valid data URL')
	}
	const metadata = source.slice(5, comma)
	const payload = source.slice(comma + 1)
	let bytes: Buffer
	try {
		const base64 = metadata
			.split(';')
			.some((token) => token.trim().toLocaleLowerCase('en-US') === 'base64')
		if (base64) {
			const compact = payload.replaceAll(/\s/gu, '')
			if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(compact) || compact.length % 4 === 1) {
				throw new TypeError('Invalid base64 payload')
			}
			bytes = Buffer.from(compact, 'base64')
		} else {
			bytes = decodePercentEncodedBytes(payload)
		}
	} catch (cause) {
		throw new EChartsError('invalid_image_source', 'Image data URL payload is invalid', { cause })
	}
	if (bytes.byteLength <= 0) {
		throw new EChartsError('invalid_image_source', 'Image data URL payload is empty')
	}
	if (bytes.byteLength > maxBytes) {
		throw new EChartsError(
			'image_source_too_large',
			`Image data URL decodes to ${bytes.byteLength} bytes; the configured limit is ${maxBytes}`,
		)
	}
	return bytes
}

function decodePercentEncodedBytes(payload: string): Buffer {
	const source = Buffer.from(payload, 'utf8')
	const decoded = Buffer.allocUnsafe(source.byteLength)
	let writeOffset = 0
	for (let readOffset = 0; readOffset < source.byteLength; readOffset += 1) {
		const byte = source[readOffset]!
		if (byte !== 0x25) {
			decoded[writeOffset++] = byte
			continue
		}
		if (readOffset + 2 >= source.byteLength) throw new TypeError('Incomplete percent escape')
		const high = hexValue(source[readOffset + 1]!)
		const low = hexValue(source[readOffset + 2]!)
		if (high < 0 || low < 0) throw new TypeError('Invalid percent escape')
		decoded[writeOffset++] = high * 16 + low
		readOffset += 2
	}
	return decoded.subarray(0, writeOffset)
}

function hexValue(byte: number): number {
	if (byte >= 0x30 && byte <= 0x39) return byte - 0x30
	if (byte >= 0x41 && byte <= 0x46) return byte - 0x41 + 10
	if (byte >= 0x61 && byte <= 0x66) return byte - 0x61 + 10
	return -1
}

function applyOptionDefaultFont(option: EChartsOption, cssFamily: string): EChartsOption {
	const record = option as unknown as Record<string, unknown>
	const textStyle = isPlainRecord(record.textStyle) ? record.textStyle : {}
	if (typeof textStyle.fontFamily === 'string' && textStyle.fontFamily.trim()) return option
	record.textStyle = { fontFamily: cssFamily, ...textStyle }
	return option
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false
	const prototype = Object.getPrototypeOf(value) as unknown
	return prototype === Object.prototype || prototype === null
}

function mediaTypeFor(format: RenderOutput['format']): RenderEngineResult['mediaType'] {
	return format === 'png' ? 'image/png' : format === 'jpeg' ? 'image/jpeg' : 'image/webp'
}
