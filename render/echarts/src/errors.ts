export type EChartsErrorCode =
	| 'stopped'
	| 'invalid_input'
	| 'option_too_large'
	| 'invalid_theme'
	| 'theme_too_large'
	| 'theme_limit_exceeded'
	| 'theme_conflict'
	| 'theme_not_found'
	| 'invalid_image_source'
	| 'image_source_too_large'
	| 'unsupported_image_source'
	| 'image_load_failed'
	| 'worker_input_unsupported'
	| 'output_too_large'
	| 'render_busy'
	| 'render_failed'

export class EChartsError extends Error {
	override readonly name: string = 'EChartsError'

	constructor(
		readonly code: EChartsErrorCode,
		message: string,
		options?: ErrorOptions,
	) {
		super(message, options)
	}
}

export class EChartsStoppedError extends EChartsError {
	override readonly name = 'EChartsStoppedError'

	constructor(message: string, options?: ErrorOptions) {
		super('stopped', message, options)
	}
}

export function assertEChartsVersion(version: string): void {
	if (!version.startsWith('6.')) {
		throw new EChartsError(
			'render_failed',
			`@pluxel/plugin-echarts requires Apache ECharts 6.x; found ${version}`,
		)
	}
}
