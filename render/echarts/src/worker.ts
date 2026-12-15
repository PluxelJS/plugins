import {
	CanvasError,
	createCanvasWorkerAdapter,
	type CanvasWorkerAdapter,
	type CanvasWorkerSnapshot,
} from '@pluxel/plugin-canvas/worker'
import { EChartsError, type EChartsErrorCode } from './errors.ts'
import { renderECharts, type RenderEngineInput, type RenderEngineResult } from './render-engine.ts'

export type EChartsWorkerInput = Readonly<{
	render: RenderEngineInput
	canvas: CanvasWorkerSnapshot
}>

export type EChartsWorkerOutput =
	| Readonly<{ ok: true; result: RenderEngineResult }>
	| Readonly<{
			ok: false
			error: Readonly<{ code: EChartsErrorCode; message: string }>
	  }>

type CanvasWorkerAdapterFactory = (snapshot: CanvasWorkerSnapshot) => CanvasWorkerAdapter

export function createEChartsWorkerHandler(
	createAdapter: CanvasWorkerAdapterFactory = createCanvasWorkerAdapter,
): (input: EChartsWorkerInput) => Promise<EChartsWorkerOutput> {
	return async (input) => {
		let canvas: CanvasWorkerAdapter | undefined
		try {
			canvas = createAdapter(input.canvas)
			const result = await renderECharts(input.render, canvas)
			return { ok: true, result }
		} catch (cause) {
			const error =
				cause instanceof EChartsError
					? cause
					: cause instanceof CanvasError
						? new EChartsError('render_failed', cause.message, { cause })
						: new EChartsError('render_failed', 'Apache ECharts worker rendering failed', {
								cause,
							})
			return { ok: false, error: { code: error.code, message: error.message } }
		} finally {
			await canvas?.close()
		}
	}
}

const handler = createEChartsWorkerHandler()

export default handler
