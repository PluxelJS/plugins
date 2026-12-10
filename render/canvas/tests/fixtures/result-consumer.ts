import { Result, TaggedError } from '@pluxel/core/better-result'
import { CanvasError, type CanvasPlugin, type Image } from '../../src/index.ts'

export class ImageRejected extends TaggedError('ImageRejected')<{
	reason: 'invalid_image' | 'too_large'
}> {}

// An ordinary business helper; pass the consumer's injected CanvasPlugin.
export async function decodeUpload(
	canvas: CanvasPlugin,
	data: Uint8Array,
	signal?: AbortSignal,
): Promise<Result<Image, ImageRejected>> {
	try {
		return Result.ok(await canvas.decodeImage(data, { signal }))
	} catch (error) {
		if (error instanceof CanvasError) {
			if (error.code === 'invalid_image') {
				return Result.err(new ImageRejected({ reason: 'invalid_image' }))
			}
			if (
				error.code === 'image_bytes_exceeded' ||
				error.code === 'dimensions_exceeded' ||
				error.code === 'pixels_exceeded'
			) {
				return Result.err(new ImageRejected({ reason: 'too_large' }))
			}
		}
		throw error
	}
}
