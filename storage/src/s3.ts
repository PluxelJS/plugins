import { resolve } from 'node:path'
import { createKeyedReconciler, defineServiceRef, Plugin, secret, type Context } from '@pluxel/core'
import { CONFIG_SCHEMA } from '@pluxel/core/toolchain'
import * as f from 'valibot-form'
import * as v from 'valibot'

import type { Workbench } from '@pluxel/workbench'
import { S3mini } from 's3mini'
import {
	S3,
	type S3Bucket,
	S3BucketNotFoundError,
	type S3Client,
	S3StoppedError,
} from './capability.ts'
import { LocalS3Client } from './local.ts'
import { isS3BucketId } from './validation.ts'
import { S3Workbench, type S3OperationsStatus } from './workbench.ts'

const WorkbenchRef = defineServiceRef<Workbench>()
const MEBIBYTE = 1024 * 1024
const MAX_BUCKETS = 64

function isCredentialFreeS3Endpoint(value: string): boolean {
	const url = new URL(value)
	return (
		(url.protocol === 'http:' || url.protocol === 'https:') &&
		!url.username &&
		!url.password &&
		!url.search &&
		!url.hash
	)
}

function isWellFormed(value: string): boolean {
	const candidate = value as string & { isWellFormed?: () => boolean }
	return typeof candidate.isWellFormed === 'function'
		? candidate.isWellFormed()
		: !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value)
}

const S3BucketId = v.pipe(
	v.string(),
	v.check(
		isS3BucketId,
		'Bucket ID must start with a lowercase letter and contain at most 64 lowercase letters, digits, dots, underscores, or hyphens',
	),
)

const S3Endpoint = v.pipe(
	v.string(),
	v.url(),
	v.check(
		isCredentialFreeS3Endpoint,
		'S3 endpoint must use http:// or https:// without credentials, query, or hash',
	),
)

const LocalRootDir = v.pipe(
	v.string(),
	v.minLength(1),
	v.check((value) => !value.includes('\0'), 'rootDir must not contain NUL'),
)

const LocalBucketName = v.pipe(
	v.string(),
	v.minLength(1),
	v.maxLength(255),
	v.check(isWellFormed, 'bucketName must be well-formed Unicode'),
)

const LocalBackendConfig = v.object({
	type: v.literal('local'),
	rootDir: v.pipe(
		v.optional(LocalRootDir, '.pluxel/s3'),
		f.formMeta({
			title: 'Local S3 root',
			description: 'Root for locally emulated buckets. Production should place it outside dist/.',
		}),
	),
	bucketName: v.pipe(
		v.optional(LocalBucketName),
		f.formMeta({ title: 'Physical bucket name', description: 'Defaults to the stable bucket ID.' }),
	),
	syncWrites: v.pipe(
		v.optional(v.boolean(), true),
		f.formMeta({
			title: 'Flush writes',
			description: 'fsync completed object files and directory entries where supported.',
		}),
	),
})

const AccessKeyId = v.pipe(
	v.string(),
	v.minLength(1),
	v.maxLength(256),
	v.check((value) => value.trim().length > 0 && !/[\r\n]/u.test(value)),
)
const SecretAccessKey = v.pipe(
	v.string(),
	v.minLength(1),
	v.maxLength(4096),
	v.check((value) => value.trim().length > 0 && !/[\r\n]/u.test(value)),
)

const RemoteCredentials = v.variant('type', [
	v.object({ type: v.literal('anonymous') }),
	v.object({
		type: v.literal('accessKey'),
		accessKeyId: v.pipe(v.optional(secret(AccessKeyId)), f.formMeta({ title: 'Access key ID' })),
		secretAccessKey: v.pipe(
			v.optional(secret(SecretAccessKey)),
			f.formMeta({ title: 'Secret access key' }),
		),
	}),
])

const RemoteBackendConfig = v.object({
	type: v.literal('remote'),
	endpoint: v.pipe(
		S3Endpoint,
		f.formMeta({
			title: 'S3 endpoint',
			description: 'Bucket endpoint in path-style or virtual-hosted-style form.',
		}),
	),
	region: v.pipe(
		v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(128)), 'auto'),
		f.formMeta({ title: 'S3 region' }),
	),
	credentials: RemoteCredentials,
	requestSizeInBytes: v.pipe(
		v.optional(v.pipe(v.number(), v.integer(), v.minValue(1)), 8 * MEBIBYTE),
		f.formMeta({
			title: 'Read request size',
			description: 'Default byte range used by s3mini for ranged reads.',
		}),
	),
	requestAbortTimeout: v.pipe(
		v.optional(v.pipe(v.number(), v.integer(), v.minValue(1)), 30_000),
		f.formMeta({
			title: 'Request timeout',
			description: 'Timeout for each underlying S3 request.',
		}),
	),
	minPartSize: v.pipe(
		v.optional(
			v.pipe(v.number(), v.integer(), v.minValue(5 * MEBIBYTE), v.maxValue(5 * 1024 * MEBIBYTE)),
			8 * MEBIBYTE,
		),
		f.formMeta({
			title: 'Multipart part size',
			description: 'Minimum part size used by s3mini multipart uploads.',
		}),
	),
})

const S3BucketConfig = v.object({
	backend: v.variant('type', [LocalBackendConfig, RemoteBackendConfig]),
})

export const S3Config = v.object({
	buckets: v.pipe(
		v.optional(v.record(S3BucketId, S3BucketConfig), {
			default: {
				backend: { type: 'local', rootDir: '.pluxel/s3', bucketName: 'local', syncWrites: true },
			},
		}),
		v.minEntries(1, 'At least one S3 bucket is required'),
		v.maxEntries(MAX_BUCKETS, `At most ${MAX_BUCKETS} S3 buckets are allowed`),
		f.formMeta({ title: 'Buckets', description: 'Bounded named S3 bucket catalog.' }),
		f.recordMeta({ layout: 'list', key: { label: 'Bucket ID', placeholder: 'bucket' } }),
	),
})

export type S3PluginConfig = v.InferOutput<typeof S3Config>
export type S3BucketConfig = S3PluginConfig['buckets'][string]
type Backend = S3OperationsStatus['buckets'][number]['backend']

type S3OwnerState = {
	active: boolean
	readonly context: Context
	readonly handles: Map<string, S3Bucket>
}

/** Official bounded S3 bucket catalog with local and remote backends. */
@Plugin(S3, { displayName: 'S3 Storage' })
export class S3Plugin extends S3 {
	declare static readonly [CONFIG_SCHEMA]: typeof S3Config
	private readonly config = this.configs.use(S3Config)
	private readonly owners = new WeakMap<Context, S3OwnerState>()
	private readonly activeOwners = new Set<S3OwnerState>()
	private active = false
	private readonly buckets = createKeyedReconciler<S3BucketConfig, S3Client, NonNullable<Backend>>(
		this.ctx,
		{
			name: 'S3 buckets',
			run: async (id, { backend }, item) => {
				if (backend.type === 'local') {
					const client = new LocalS3Client({
						rootDir: resolve(process.cwd(), backend.rootDir),
						bucketName: backend.bucketName ?? id,
						syncWrites: backend.syncWrites,
					})
					item.effects.defer(() => client.dispose(), { tag: 'LocalS3Client' })
					await client.createBucket()
					return { state: 'ready', handle: client, summary: 'local' }
				}
				const credentials = backend.credentials
				if (
					credentials.type === 'accessKey' &&
					(!credentials.accessKeyId || !credentials.secretAccessKey)
				)
					return {
						state: 'error',
						code: 'missing_credential',
						message: 'Configure an access key ID and secret access key.',
					}
				const client = new S3mini({
					accessKeyId: credentials.type === 'accessKey' ? credentials.accessKeyId! : '',
					secretAccessKey: credentials.type === 'accessKey' ? credentials.secretAccessKey! : '',
					endpoint: backend.endpoint,
					region: backend.region,
					requestSizeInBytes: backend.requestSizeInBytes,
					requestAbortTimeout: backend.requestAbortTimeout,
					minPartSize: backend.minPartSize,
					fetch: lifecycleFetch(item.signal),
				})
				return {
					state: 'ready',
					handle: client,
					summary: credentials.type === 'accessKey' ? 'remote-access-key' : 'remote-anonymous',
				}
			},
		},
	)

	override bucket(bucketId = 'default'): S3Bucket {
		this.assertRunning()
		const id = normalizeBucketId(bucketId)
		if (!this.buckets.status(id)) throw new S3BucketNotFoundError(id)
		this.buckets.require(id)
		const owner = this.owner()
		const existing = owner.handles.get(id)
		if (existing) return existing
		const handle = new S3BucketHandle(id, () => {
			if (!this.active || !owner.active || this.owners.get(owner.context) !== owner)
				throw new S3StoppedError()
			return this.buckets.require(id)
		})
		owner.handles.set(id, handle)
		return handle
	}

	override bucketIds(): readonly string[] {
		this.assertRunning()
		return this.buckets.ids()
	}

	protected override async init(signal: AbortSignal): Promise<void> {
		this.active = true
		this.ctx.effects.defer(() => this.deactivate(), { tag: 'S3BucketCatalog', phase: 'shutdown' })
		const cancel = () => {
			void this.buckets.reconcile({})
		}
		signal.addEventListener('abort', cancel, { once: true })
		try {
			await this.buckets.reconcile(this.config.buckets)
			signal.throwIfAborted()
		} finally {
			signal.removeEventListener('abort', cancel)
		}
		this.configs.onUpdate(this.config, async ({ desired }) => {
			await this.buckets.reconcile(desired.buckets)
		})
		this.ctx.service(WorkbenchRef)?.publish(S3Workbench, {
			buckets: ({ signal: contentSignal }) => ({
				subscribe: (changed) => this.buckets.subscribe(changed),
				load: () => ({ status: this.workbenchStatus(contentSignal) }),
				actions: {
					retry: async ({ bucketId }) => {
						if (contentSignal.aborted || !this.active)
							return { ok: false, message: 'The S3 provider is no longer running.' }
						const result = await this.buckets.retry(bucketId)
						return result?.state === 'ready'
							? { ok: true, message: 'The bucket client is ready.' }
							: {
									ok: false,
									message:
										result?.state === 'error' ? result.message : 'The bucket is unavailable.',
								}
					},
				},
			}),
		})
	}

	private workbenchStatus(signal: AbortSignal): S3OperationsStatus {
		if (signal.aborted || !this.active) throw new S3StoppedError()
		return {
			buckets: this.buckets.ids().map((id) => {
				const status = this.buckets.status(id)!
				return {
					id,
					state: status.state,
					backend: 'summary' in status ? (status.summary ?? null) : null,
					message: 'message' in status ? status.message : null,
				}
			}),
		}
	}

	private owner(): S3OwnerState {
		const context = this.ctx.caller ?? this.ctx
		let owner = this.owners.get(context)
		if (owner) {
			if (!owner.active) throw new S3StoppedError()
			return owner
		}
		owner = { active: true, context, handles: new Map() }
		this.owners.set(context, owner)
		this.activeOwners.add(owner)
		const cleanupOwner = owner
		try {
			context.effects.defer(() => this.releaseOwner(cleanupOwner), {
				tag: 'S3Buckets',
				phase: 'shutdown',
			})
		} catch {
			this.releaseOwner(owner)
			throw new S3StoppedError()
		}
		return owner
	}

	private assertRunning(): void {
		if (!this.active) throw new S3StoppedError()
	}

	private releaseOwner(owner: S3OwnerState): void {
		if (!owner.active) return
		owner.active = false
		owner.handles.clear()
		this.activeOwners.delete(owner)
		if (this.owners.get(owner.context) === owner) this.owners.delete(owner.context)
	}

	private deactivate(): void {
		if (!this.active) return
		this.active = false
		for (const owner of this.activeOwners) this.releaseOwner(owner)
	}
}

class S3BucketHandle implements S3Bucket {
	constructor(
		readonly id: string,
		private readonly currentClient: () => S3Client,
	) {}

	get client(): S3Client {
		return this.currentClient()
	}
}

function lifecycleFetch(lifecycleSignal: AbortSignal): typeof fetch {
	return ((input, init): Promise<Response> => {
		const requestSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
		const signal = requestSignal
			? AbortSignal.any([lifecycleSignal, requestSignal])
			: lifecycleSignal
		return fetch(input, { ...init, signal }).catch((error: unknown) => {
			if (lifecycleSignal.aborted) throw new S3StoppedError()
			throw error
		})
	}) as typeof fetch
}

function normalizeBucketId(value: string): string {
	if (typeof value !== 'string' || !isS3BucketId(value)) {
		throw new TypeError('S3 bucket ID is invalid.')
	}
	return value
}
