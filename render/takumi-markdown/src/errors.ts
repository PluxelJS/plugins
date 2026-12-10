export type MarkdownErrorCode =
	| 'stopped'
	| 'invalid_input'
	| 'markdown_too_large'
	| 'ast_limit_exceeded'
	| 'html_too_large'
	| 'asset_count_exceeded'
	| 'asset_too_large'
	| 'asset_bytes_exceeded'
	| 'code_limit_exceeded'
	| 'extension_failed'
	| 'internal_asset_collision'
	| 'formula_invalid'
	| 'formula_too_large'
	| 'formula_compile_failed'
	| 'svg_too_large'

export class MarkdownError extends Error {
	override readonly name: string = 'MarkdownError'

	constructor(
		readonly code: MarkdownErrorCode,
		message: string,
		options?: ErrorOptions,
	) {
		super(message, options)
	}
}

export class MarkdownStoppedError extends MarkdownError {
	override readonly name = 'MarkdownStoppedError'

	constructor(message: string, options?: ErrorOptions) {
		super('stopped', message, options)
	}
}
