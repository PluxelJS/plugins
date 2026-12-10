export type TypstErrorCode =
	| 'invalid_input'
	| 'limit_exceeded'
	| 'compile_failed'
	| 'closed'
	| 'busy'
	| 'stale_revision'

export interface TypstDiagnostic {
	readonly severity: 'error' | 'warning' | 'info'
	readonly message: string
	/** Workspace-relative path using / as the directory separator. */
	readonly path?: string
	readonly range?: {
		readonly start: { readonly line: number; readonly character: number }
		readonly end: { readonly line: number; readonly character: number }
	}
}

/** Contract and compilation failures. Native/IO/Worker errors retain their own contracts. */
export class TypstError extends Error {
	override readonly name: string = 'TypstError'
	readonly code: TypstErrorCode
	readonly path?: string
	readonly diagnostics: readonly TypstDiagnostic[]
	constructor(
		code: TypstErrorCode,
		message: string,
		options: ErrorOptions & { path?: string; diagnostics?: readonly TypstDiagnostic[] } = {},
	) {
		super(message, options)
		this.code = code
		this.path = options.path
		this.diagnostics = options.diagnostics ?? []
	}
}

export class TypstStoppedError extends TypstError {
	override readonly name = 'TypstStoppedError'

	constructor(message: string, options?: ErrorOptions) {
		super('closed', message, options)
	}
}
