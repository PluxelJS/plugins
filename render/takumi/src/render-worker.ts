import { Renderer } from '@takumi-rs/core'
import { initializeRendererWorker, getWorkerRenderer } from './renderer-cache.ts'
import { render, renderAnimation, renderSvg, type LocalRenderOptions } from './worker.ts'
import { decodeFonts, type TransportFonts } from './fonts.ts'
import type { RenderWorkerRequest, RenderWorkerResult, WorkerImagesInput } from './types.ts'

function images(input?: WorkerImagesInput): LocalRenderOptions['images'] {
	if (!input) return undefined
	if (Array.isArray(input)) return [...input]
	const { allowRemote, sources, ...settings } = input as Exclude<
		WorkerImagesInput,
		readonly unknown[]
	>
	if (allowRemote !== undefined && typeof allowRemote !== 'boolean')
		throw new TypeError('images.allowRemote must be boolean')
	return {
		...settings,
		sources: sources ? [...sources] : undefined,
		allowUrl: allowRemote === false ? () => false : undefined,
	}
}

function options<T extends { images?: WorkerImagesInput; fonts?: TransportFonts }>(input: T) {
	return { ...input, images: images(input.images), fonts: decodeFonts(input.fonts) }
}

async function prepareRenderer(fonts?: TransportFonts): Promise<void> {
	initializeRendererWorker()
	const cached = getWorkerRenderer(Renderer, decodeFonts(fonts))
	// Registration uses the same keys as render. Defer Unicode subsets until text needs them.
	for (const loader of cached.fonts) {
		if (!loader.unicodeRange?.length) await cached.renderer.registerFont(loader)
	}
}

export default function renderTask(input: RenderWorkerRequest): Promise<RenderWorkerResult> {
	switch (input.operation) {
		case 'prepare':
			return prepareRenderer(input.fonts)
		case 'render':
			return render(input.input, options(input.options ?? {}))
		case 'svg':
			return renderSvg(input.input, options(input.options ?? {}))
		case 'animation':
			return renderAnimation(options(input.options))
	}
}
