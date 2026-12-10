import { BasePlugin } from '@pluxel/core'
import type { S3mini } from 's3mini'

/**
 * The author-facing s3mini surface exposed by every S3 provider.
 *
 * Keeping the method signatures anchored to s3mini means a real `S3mini` instance is a client
 * without an adapter, while local and platform providers can implement the same protocol. Its
 * underscored transport fields are implementation details rather than consumer operations.
 */
export type S3Client = Omit<S3mini, `_${string}`>

export class S3StoppedError extends Error {
	override readonly name = 'S3StoppedError'
	readonly code = 's3_stopped'

	constructor() {
		super('S3 capability belongs to a stopped or replaced provider or consumer.')
	}
}

export class S3BucketNotFoundError extends Error {
	override readonly name = 'S3BucketNotFoundError'
	readonly code = 's3_bucket_not_found'

	constructor(readonly bucketId: string) {
		super(`S3 bucket "${bucketId}" is not configured.`)
	}
}

/** Stable failure for S3 operations that a provider cannot implement without changing semantics. */
export class S3UnsupportedOperationError extends Error {
	override readonly name = 'S3UnsupportedOperationError'
	readonly code = 's3_unsupported_operation'

	constructor(readonly operation: string) {
		super(`The active S3 provider does not support ${operation}.`)
	}
}

export interface S3Bucket {
	readonly id: string
	readonly client: S3Client
}

/** Named S3 bucket catalog. Consumers select a configured bucket explicitly. */
export abstract class S3 extends BasePlugin {
	abstract bucket(bucketId?: string): S3Bucket
	abstract bucketIds(): readonly string[]
}
