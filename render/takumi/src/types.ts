import type { Node, RenderAnimationOptions, RenderOptions, RenderSvgOptions } from 'takumi-js'
import type { ImageSource } from '@takumi-rs/core'
import type { TransportFonts, WorkerFonts } from './fonts.ts'

type OmitEach<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** Concrete data only. Construct React components inside a declared worker task instead. */
export type WorkerRenderInput = string | Node

export type WorkerImagesInput =
	| readonly ImageSource[]
	| Readonly<{
			sources?: readonly ImageSource[]
			/** Remote fetching is allowed when omitted, as in Takumi. Markdown defaults to false. */
			allowRemote?: boolean
			timeout?: number
			maxBytes?: number
			cache?: 'auto' | 'none'
	  }>

type WorkerExtras = Readonly<{
	/** Concrete bytes for a single render, or the original handle from prepareWorkerFonts(). */
	fonts?: WorkerFonts
	images?: WorkerImagesInput
	/** Cancels admission or terminates the executing shared Worker. */
	signal?: AbortSignal
}>

type LocalFields = 'renderer' | 'module' | 'jsx' | 'fonts' | 'images' | 'signal' | 'stylesheets'

/** Takumi's encoding/layout options with cloneable resources and explicit Worker cancellation. */
export type WorkerRenderOptions = OmitEach<RenderOptions, LocalFields> & WorkerExtras
export type WorkerSvgRenderOptions = OmitEach<RenderSvgOptions, LocalFields> & WorkerExtras
export type WorkerAnimationOptions = OmitEach<RenderAnimationOptions, LocalFields | 'scenes'> &
	WorkerExtras & {
		scenes: { node: WorkerRenderInput; durationMs: number }[]
	}

type WireOptions<T> = OmitEach<T, 'signal' | 'fonts'> & { fonts?: TransportFonts }

export type RenderWorkerResult = Uint8Array | string | void

export type RenderWorkerRequest =
	| { operation: 'prepare'; fonts?: TransportFonts; options?: never }
	| {
			operation: 'render'
			input: WorkerRenderInput
			options?: WireOptions<WorkerRenderOptions>
	  }
	| {
			operation: 'svg'
			input: WorkerRenderInput
			options?: WireOptions<WorkerSvgRenderOptions>
	  }
	| { operation: 'animation'; options: WireOptions<WorkerAnimationOptions> }
