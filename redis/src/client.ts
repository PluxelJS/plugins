import type { Workbench } from '@pluxel/workbench'
import {
	BasePlugin,
	createKeyedReconciler,
	secret,
	type KeyedItemContext,
	formatPluginNodeReference,
	Plugin,
	type Context,
	defineServiceRef,
} from '@pluxel/core'
import { CONFIG_SCHEMA } from '@pluxel/core/toolchain'
import * as f from 'valibot-form'
import * as v from 'valibot'
import {
	createClient,
	type RedisClientType,
	type RedisClusterType,
	type RedisSentinelType,
} from 'redis'
import { RedisScripts } from './scripts.ts'
import { isRedisConnectionId } from './validation.ts'
import { RedisWorkbench, type RedisWorkbenchStatus } from './workbench.ts'

const WorkbenchRef = defineServiceRef<Workbench>()
const MAX_CONNECTIONS = 64

function isCredentialFreeRedisUrl(value: string): boolean {
	const url = new URL(value)
	return (
		(url.protocol === 'redis:' || url.protocol === 'rediss:') &&
		!url.username &&
		!url.password &&
		(url.pathname === '' || url.pathname === '/') &&
		!url.search &&
		!url.hash
	)
}

const RedisConnectionId = v.pipe(
	v.string(),
	v.check(
		isRedisConnectionId,
		'Connection ID must start with a lowercase letter and contain at most 64 lowercase letters, digits, dots, underscores, or hyphens',
	),
)

const RedisUrl = v.pipe(
	v.string(),
	v.url(),
	v.check(
		isCredentialFreeRedisUrl,
		'Redis URL must use redis:// or rediss:// without credentials, database path, query, or hash',
	),
)

const RedisConnectionConfig = v.object({
	url: v.pipe(v.optional(RedisUrl, 'redis://127.0.0.1:6379'), f.formMeta({ title: 'URL' })),
	password: v.pipe(
		v.optional(secret(v.pipe(v.string(), v.minLength(1)))),
		f.formMeta({ title: 'Password' }),
	),
	database: v.pipe(
		v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)), 0),
		f.formMeta({ title: 'Database' }),
	),
	connectTimeoutMs: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1)), 10_000),
	commandQueueMaxLength: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1)), 10_000),
	disableOfflineQueue: v.optional(v.boolean(), true),
	pingIntervalMs: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)), 0),
})

export const RedisConfig = v.object({
	connections: v.pipe(
		v.optional(v.record(RedisConnectionId, RedisConnectionConfig), { default: {} }),
		v.minEntries(1, 'At least one Redis connection is required'),
		v.maxEntries(MAX_CONNECTIONS, `At most ${MAX_CONNECTIONS} Redis connections are allowed`),
		f.formMeta({ title: 'Connections', description: 'Bounded named Redis connections.' }),
		f.recordMeta({ layout: 'list', key: { label: 'Connection ID', placeholder: 'connection' } }),
	),
})

export type RedisPluginConfig = v.InferOutput<typeof RedisConfig>
export type RedisConnectionConfig = RedisPluginConfig['connections'][string]
export type RedisClient = RedisClientType | RedisClusterType | RedisSentinelType

export interface RedisConnection {
	readonly id: string
	readonly client: RedisClient
	readonly scripts: RedisScripts
}

export class RedisStoppedError extends Error {
	override readonly name = 'RedisStoppedError'
	readonly code = 'redis_stopped'

	constructor() {
		super('Redis capability belongs to a stopped provider or consumer.')
	}
}

export class RedisConnectionNotFoundError extends Error {
	override readonly name = 'RedisConnectionNotFoundError'
	readonly code = 'redis_connection_not_found'

	constructor(readonly connectionId: string) {
		super(`Redis connection "${connectionId}" is not configured.`)
	}
}

export class RedisConnectionError extends Error {
	override readonly name = 'RedisConnectionError'
	readonly code = 'redis_connection_error'

	constructor(
		readonly connectionId: string,
		url: string,
		database: number,
		cause: unknown,
	) {
		const endpoint = new URL(url).host
		super(`Redis connection "${connectionId}" to ${endpoint} database ${database} failed.`, {
			cause,
		})
	}
}

/** Named Redis connection catalog. Consumers select a configured connection explicitly. */
export abstract class Redis extends BasePlugin {
	abstract connection(connectionId?: string): RedisConnection
	abstract connectionIds(): readonly string[]
}

type RedisConnectionState = {
	readonly client: RedisClientType
	readonly summary: {
		database: number
		recentErrorType: string | null
		ping: RedisWorkbenchStatus['connections'][number]['ping']
	}
	update(): void
}

type RedisOwnerState = {
	active: boolean
	readonly context: Context
	readonly handles: Map<string, RedisConnection>
}

/** Standalone provider for a bounded catalog of named Redis connections. */
@Plugin(Redis, { displayName: 'Redis' })
export class RedisPlugin extends Redis {
	declare static readonly [CONFIG_SCHEMA]: typeof RedisConfig
	private readonly config = this.configs.use(RedisConfig)
	private readonly owners = new WeakMap<Context, RedisOwnerState>()
	private readonly activeOwners = new Set<RedisOwnerState>()
	private active = false
	private readonly connections = createKeyedReconciler<
		RedisConnectionConfig,
		RedisConnectionState,
		RedisConnectionState['summary']
	>(this.ctx, { name: 'Redis connections', run: (id, spec, item) => this.connect(id, spec, item) })

	override connection(connectionId = 'default'): RedisConnection {
		this.assertRunning()
		const id = normalizeConnectionId(connectionId)
		if (!this.connections.status(id)) throw new RedisConnectionNotFoundError(id)
		this.connections.require(id)
		const owner = this.owner()
		const existing = owner.handles.get(id)
		if (existing) return existing
		const handle = new RedisConnectionHandle(id, () => {
			if (!this.active || !owner.active || this.owners.get(owner.context) !== owner)
				throw new RedisStoppedError()
			return this.connections.require(id).client
		})
		owner.handles.set(id, handle)
		return handle
	}

	override connectionIds(): readonly string[] {
		this.assertRunning()
		return this.connections.ids()
	}

	protected override async init(signal: AbortSignal): Promise<void> {
		this.active = true
		this.ctx.effects.defer(() => this.deactivate(), {
			tag: 'RedisConnectionCatalog',
			phase: 'shutdown',
		})
		const cancel = () => {
			void this.connections.reconcile({})
		}
		signal.addEventListener('abort', cancel, { once: true })
		try {
			await this.connections.reconcile(this.config.connections)
			signal.throwIfAborted()
		} finally {
			signal.removeEventListener('abort', cancel)
		}
		this.configs.onUpdate(this.config, async ({ desired }) => {
			await this.connections.reconcile(desired.connections)
		})
		this.ctx.service(WorkbenchRef)?.publish(RedisWorkbench, {
			connections: ({ signal: contentSignal }) => ({
				subscribe: (changed) => this.connections.subscribe(changed),
				load: () => ({ status: this.workbenchStatus(contentSignal) }),
				actions: {
					ping: ({ connectionId, payload }) => this.pingRedis(contentSignal, connectionId, payload),
					retry: async ({ connectionId }) => {
						if (contentSignal.aborted || !this.active)
							return { ok: false, message: 'The Redis provider is no longer running.' }
						const result = await this.connections.retry(connectionId)
						return result?.state === 'ready'
							? { ok: true, message: 'The Redis connection is ready.' }
							: {
									ok: false,
									message:
										result?.state === 'error' ? result.message : 'The connection is unavailable.',
								}
					},
				},
			}),
		})
	}

	private async connect(
		id: string,
		config: RedisConnectionConfig,
		item: KeyedItemContext<RedisConnectionState['summary']>,
	) {
		const { signal, effects, logger, setStatus } = item
		const client = createClient({
			url: config.url,
			password: config.password,
			database: config.database,
			name: `pluxel:${formatPluginNodeReference(this.ctx.pluginInfo.nodeAddress)}:${id}`,
			commandsQueueMaxLength: config.commandQueueMaxLength,
			disableOfflineQueue: config.disableOfflineQueue,
			pingInterval: config.pingIntervalMs || undefined,
			socket: { connectTimeout: config.connectTimeoutMs },
		})
		const summary: RedisConnectionState['summary'] = {
			database: config.database,
			recentErrorType: null,
			ping: { state: 'not-run', latencyMs: null, errorType: null },
		}
		const update = () => {
			const snapshot = { ...summary }
			if (client.isReady) setStatus({ state: 'ready', summary: snapshot })
			else setStatus({ state: 'degraded', message: 'Redis is reconnecting.', summary: snapshot })
		}
		const ready = () => {
			summary.recentErrorType = null
			update()
		}
		const ended = () =>
			setStatus({
				state: 'error',
				code: 'connection_closed',
				message: 'The Redis connection closed.',
			})
		const onError = (error: Error) => {
			summary.recentErrorType = safeErrorType(error)
			logger.error('Redis client error', { errorType: summary.recentErrorType })
			if (/^(WRONGPASS|NOAUTH)\b/u.test(error.message)) {
				setStatus({
					state: 'error',
					code: 'authentication_failed',
					message: 'Redis rejected the configured credentials.',
				})
			} else {
				update()
			}
		}
		client.on('error', onError)
		client.on('ready', ready)
		client.on('reconnecting', update)
		client.on('end', ended)

		function destroy() {
			try {
				client.destroy()
			} catch {
				/* Already disconnected. */
			}
		}
		effects.defer(
			async () => {
				client.off('error', onError)
				client.off('ready', ready)
				client.off('reconnecting', update)
				client.off('end', ended)
				try {
					if (client.isOpen) await client.close()
					else destroy()
				} catch {
					destroy()
				}
			},
			{ tag: 'RedisClient' },
		)

		signal.addEventListener('abort', destroy, { once: true })
		try {
			await connectWithin(client, config.connectTimeoutMs)
			signal.throwIfAborted()
		} catch (error) {
			const failure = new RedisConnectionError(id, config.url, config.database, error)
			return { state: 'error' as const, code: failure.code, message: failure.message }
		} finally {
			signal.removeEventListener('abort', destroy)
		}
		return { state: 'ready' as const, handle: { client, summary, update }, summary: { ...summary } }
	}

	private workbenchStatus(signal: AbortSignal): RedisWorkbenchStatus {
		if (signal.aborted || !this.active) throw new RedisStoppedError()
		return {
			connections: this.connections.ids().map((id) => {
				const status = this.connections.status(id)!
				const summary = 'summary' in status ? status.summary : undefined
				return {
					id,
					database: summary?.database ?? this.config.connections[id]?.database ?? 0,
					connection: status.state,
					message: 'message' in status ? status.message : null,
					recentErrorType: summary?.recentErrorType ?? null,
					ping: summary?.ping ?? { state: 'not-run', latencyMs: null, errorType: null },
				}
			}),
		}
	}

	private async pingRedis(
		signal: AbortSignal,
		connectionId: string,
		payload: string,
	): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
		if (signal.aborted || !this.active)
			return { ok: false, message: 'The Redis provider is no longer running.' }
		const state = this.connections.get(connectionId)
		if (!state) return { ok: false, message: 'The Redis connection is unavailable.' }
		const startedAt = performance.now()
		try {
			const reply = payload ? await state.client.ping(payload) : await state.client.ping()
			if (reply !== (payload || 'PONG'))
				throw new TypeError('Redis returned an unexpected PING reply.')
			const latencyMs = Math.max(0, Math.round(performance.now() - startedAt))
			state.summary.ping = { state: 'succeeded', latencyMs, errorType: null }
			state.update()
			return { ok: true, message: `Redis connection "${connectionId}" replied in ${latencyMs} ms.` }
		} catch (error) {
			state.summary.ping = { state: 'failed', latencyMs: null, errorType: safeErrorType(error) }
			state.update()
			return { ok: false, message: 'Redis PING failed. Check the Plugin logs.' }
		}
	}

	private owner(): RedisOwnerState {
		const context = this.ctx.caller ?? this.ctx
		let owner = this.owners.get(context)
		if (owner) {
			if (!owner.active) throw new RedisStoppedError()
			return owner
		}
		owner = { active: true, context, handles: new Map() }
		this.owners.set(context, owner)
		this.activeOwners.add(owner)
		const cleanupOwner = owner
		try {
			context.effects.defer(() => this.releaseOwner(cleanupOwner), {
				tag: 'RedisConnections',
				phase: 'shutdown',
			})
		} catch {
			this.releaseOwner(owner)
			throw new RedisStoppedError()
		}
		return owner
	}

	private assertRunning(): void {
		if (!this.active) throw new RedisStoppedError()
	}

	private releaseOwner(owner: RedisOwnerState): void {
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

class RedisConnectionHandle implements RedisConnection {
	readonly scripts: RedisScripts

	constructor(
		readonly id: string,
		private readonly currentClient: () => RedisClient,
	) {
		this.scripts = new RedisScripts(currentClient)
	}

	get client(): RedisClient {
		return this.currentClient()
	}
}

function normalizeConnectionId(value: string): string {
	if (typeof value !== 'string' || !isRedisConnectionId(value)) {
		throw new TypeError('Redis connection ID is invalid.')
	}
	return value
}

function safeErrorType(error: unknown): string {
	const value = error instanceof Error ? error.name : typeof error
	return (value || 'Error').slice(0, 128)
}

async function connectWithin(client: RedisClientType, timeoutMs: number): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		await Promise.race([
			client.connect().then((): undefined => undefined),
			new Promise<never>((_, reject) => {
				timer = setTimeout((): void => {
					reject(new Error(`Redis connection did not become ready within ${timeoutMs}ms.`))
				}, timeoutMs)
			}),
		])
	} finally {
		if (timer) clearTimeout(timer)
	}
}
