import { createHash } from 'node:crypto'
import { isMainThread } from 'node:worker_threads'
import { setGlyphCacheMaxBytes, type FontLoader, type Renderer } from '@takumi-rs/core'
import { MAX_FONT_BYTES, rendererFonts, type WorkerFonts } from './fonts.ts'

const GLYPH_CACHE_INIT = Symbol.for('@pluxel/plugin-takumi/glyph-cache-init/v1')
/** Default 8 MiB only fits ~1,000 CJK outlines; raise once before first worker render. */
const WORKER_GLYPH_CACHE_BYTES = 32 * 1024 * 1024

export function initializeRendererWorker(): void {
	if (isMainThread)
		throw new Error('@pluxel/plugin-takumi/worker must execute inside a Worker task')
	const scope = globalThis as typeof globalThis & { [GLYPH_CACHE_INIT]?: boolean }
	if (scope[GLYPH_CACHE_INIT]) return
	scope[GLYPH_CACHE_INIT] = true
	try {
		setGlyphCacheMaxBytes(WORKER_GLYPH_CACHE_BYTES)
	} catch {
		// Ignore if another consumer already initialized the process-wide glyph cache.
	}
}

// One ABI per worker realm; independently bundled templates share only native resources.
const CACHE = Symbol.for('@pluxel/plugin-takumi/renderer-cache/v1')
const MAX_RENDERERS = 4
const RESOURCE_CACHE_BYTES = 16 * 1024 * 1024

type Constructor = typeof Renderer
type KeyedLoader = Extract<FontLoader, { key: string }>
type Entry = { renderer: Renderer; fonts: KeyedLoader[]; fontBytes: number }
type Pool = { entries: Map<string, Entry>; fontBytes: number }
type Registry = WeakMap<Constructor, Pool>

/** Internal: cache identity includes ordered font contents and every font metadata field. */
export function getWorkerRenderer(Backend: Constructor, fonts: WorkerFonts = []): Entry {
	const scope = globalThis as typeof globalThis & { [CACHE]?: Registry }
	const registry = (scope[CACHE] ??= new WeakMap())
	let pool = registry.get(Backend)
	if (!pool) {
		pool = { entries: new Map(), fontBytes: 0 }
		registry.set(Backend, pool)
	}
	const { entries, byteLength: fontBytes, owned } = rendererFonts(fonts)
	const hash = createHash('sha256')
	for (const face of entries) hash.update(face.key)
	const key = hash.digest('hex')
	const cached = pool.entries.get(key)
	if (cached) {
		pool.entries.delete(key)
		pool.entries.set(key, cached)
		return cached
	}
	const loaders: KeyedLoader[] = []
	for (const { key: fontKey, descriptor, bytes } of entries) {
		// Prepared bytes already have private backing. Ordinary arrays are borrowed.
		const data = owned || fontBytes > MAX_FONT_BYTES ? bytes : new Uint8Array(bytes)
		loaders.push({ ...descriptor, key: fontKey, data: () => data })
	}
	const entry: Entry = {
		renderer: new Backend({ cacheMaxBytes: RESOURCE_CACHE_BYTES }),
		fonts: loaders,
		fontBytes,
	}
	// Oversized sets still render, but cannot displace/retain the bounded warm cache.
	if (fontBytes > MAX_FONT_BYTES) return entry
	while (pool.entries.size >= MAX_RENDERERS || pool.fontBytes + fontBytes > MAX_FONT_BYTES) {
		const oldest = pool.entries.keys().next().value!
		pool.fontBytes -= pool.entries.get(oldest)!.fontBytes
		pool.entries.delete(oldest)
	}
	pool.entries.set(key, entry)
	pool.fontBytes += fontBytes
	return entry
}
