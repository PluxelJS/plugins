export type FontsErrorCode =
	| 'stopped'
	| 'invalid_input'
	| 'invalid_font'
	| 'font_too_large'
	| 'font_limit_exceeded'
	| 'font_busy'
	| 'font_not_found'
	| 'corrupt_font_storage'

export class FontsError extends Error {
	override readonly name: string = 'FontsError'

	constructor(
		readonly code: FontsErrorCode,
		message: string,
		options?: ErrorOptions,
	) {
		super(message, options)
	}
}

export class FontsStoppedError extends FontsError {
	override readonly name = 'FontsStoppedError'

	constructor(message: string, options?: ErrorOptions) {
		super('stopped', message, options)
	}
}
