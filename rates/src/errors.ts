import type { RatesArgument, RatesErrorCode, ResolvedRatePolicy } from './types.ts'

export abstract class RatesError extends Error {
	abstract readonly code: RatesErrorCode
}

export class RatesStoppedError extends RatesError {
	override readonly name = 'RatesStoppedError'
	readonly code = 'rates_stopped' as const

	constructor() {
		super('The rate limiter belongs to a stopped or replaced plugin generation.')
	}
}

export class RatesUnavailableError extends RatesError {
	override readonly name = 'RatesUnavailableError'
	readonly code = 'rates_unavailable' as const
	readonly retryAfterMs?: number

	constructor(options: { cause?: unknown; retryAfterMs?: number } = {}) {
		super('The rates backend could not make an admission decision.', { cause: options.cause })
		this.retryAfterMs = options.retryAfterMs
	}
}

export class RatesPolicyConflictError extends RatesError {
	override readonly name = 'RatesPolicyConflictError'
	readonly code = 'rates_policy_conflict' as const

	constructor(
		readonly active: Readonly<ResolvedRatePolicy>,
		readonly requested: Readonly<ResolvedRatePolicy>,
	) {
		super('An active rate limiter or identity uses a different resolved policy.')
	}
}

export class RatesInvalidArgumentError extends RatesError {
	override readonly name = 'RatesInvalidArgumentError'
	readonly code = 'rates_invalid_argument' as const

	constructor(
		readonly argument: RatesArgument,
		reason: string,
	) {
		super(`Invalid rate ${argument}: ${reason}`)
	}
}
