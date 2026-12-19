import { waitFor } from '@pluxel/kit/wait'
import { compileOwner, MAX_OWNER_BYTES, MAX_OWNER_ROWS, type OwnerIndex } from './compiler.ts'
import type { PermissionCatalog } from './catalog.ts'
import { PermissionEngineError } from '@pluxel/services/permissions'
import { BASE_ROLE_ID } from './contracts.ts'
import {
	chunks,
	ownerKey,
	type OwnerFacts,
	type OwnerKey,
	type StoredOwner,
} from './policy-store.ts'

const READ_CONCURRENCY = 32
const READ_WAITERS = 1024
const ROLE_READ_BATCH = 32
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024

function readOverloaded() {
	return new PermissionEngineError({
		reason: 'overloaded',
		message: 'Permissions read queue is full',
	})
}

function readsStopped() {
	return new PermissionEngineError({
		reason: 'not_ready',
		message: 'Permissions generation has stopped',
	})
}

interface QueuedRead {
	start(): void
	cancel(reason: unknown): void
}

export class ReadQueue {
	readonly #queued: QueuedRead[] = []
	#running = 0
	#sharedWaiters = 0
	#closed = false
	readonly #drained = Promise.withResolvers<void>()

	run<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
		signal?.throwIfAborted()
		if (this.#closed) return Promise.reject(readsStopped())
		if (this.#running < READ_CONCURRENCY) return this.#start(read)
		if (this.#queued.length + this.#sharedWaiters >= READ_WAITERS)
			return Promise.reject(readOverloaded())
		return new Promise<T>((resolve, reject) => {
			const abort = () => queued.cancel(signal!.reason)
			const queued: QueuedRead = {
				start: () => {
					signal?.removeEventListener('abort', abort)
					void this.#start(read).then(resolve, reject)
				},
				cancel: (reason) => {
					const index = this.#queued.indexOf(queued)
					if (index !== -1) this.#queued.splice(index, 1)
					signal?.removeEventListener('abort', abort)
					reject(reason)
				},
			}
			this.#queued.push(queued)
			signal?.addEventListener('abort', abort, { once: true })
		})
	}

	async wait<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
		signal?.throwIfAborted()
		if (this.#closed || this.#queued.length + this.#sharedWaiters >= READ_WAITERS) {
			// The shared operation can still settle after this subscriber is rejected.
			void pending.catch((): undefined => undefined)
			throw this.#closed ? readsStopped() : readOverloaded()
		}
		this.#sharedWaiters++
		try {
			return await waitFor(pending, { signal })
		} finally {
			this.#sharedWaiters--
		}
	}

	stop(): Promise<void> {
		this.#closed = true
		for (const entry of this.#queued.splice(0)) entry.cancel(readsStopped())
		if (this.#running === 0) this.#drained.resolve()
		return this.#drained.promise
	}

	async #start<T>(read: () => Promise<T>): Promise<T> {
		this.#running++
		try {
			return await read()
		} finally {
			this.#running--
			if (this.#closed) {
				if (this.#running === 0) this.#drained.resolve()
			} else this.#queued.shift()?.start()
		}
	}
}

interface Oversized {
	readonly oversized: true
	readonly size: number
	readonly hasWildcards: boolean
	readonly hasUnresolvedRules: boolean
	readonly hasUnregisteredScopes: boolean
}

type CachedOwner = Oversized | OwnerIndex

export interface ReadVersion {
	readonly policyRevision: number
	readonly catalogRevision: number
	readonly writeSeq: number
}

export class OwnerCache {
	readonly #subjects = new Map<string, CachedOwner>()
	readonly #roles = new Map<number, CachedOwner>()
	readonly #inFlight = new Map<OwnerKey, { version: ReadVersion; promise: Promise<CachedOwner> }>()
	readonly #maxOwners: number
	readonly #maxBytes: number
	#baseRole: CachedOwner | undefined
	#bytes = 0
	#nextOversizeWarning = -Infinity
	private readonly reads: ReadQueue
	private readonly catalog: PermissionCatalog
	private readonly clock: () => number
	private readonly warn: () => void

	constructor(
		reads: ReadQueue,
		catalog: PermissionCatalog,
		clock: () => number,
		budget: { readonly maxOwners?: number; readonly maxBytes?: number } | undefined,
		warn: () => void,
	) {
		this.reads = reads
		this.catalog = catalog
		this.clock = clock
		this.warn = warn
		this.#maxBytes = budget?.maxBytes ?? DEFAULT_MAX_BYTES
		this.#maxOwners = budget?.maxOwners ?? 4096
	}

	get(key: OwnerKey): CachedOwner | undefined {
		if (key === BASE_ROLE_ID) return this.#baseRole
		if (typeof key === 'number') return this.#roles.get(key)
		const entry = this.#subjects.get(key)
		if (entry) {
			// Subjects use LRU order. Role reads preserve admission order.
			this.#subjects.delete(key)
			this.#subjects.set(key, entry)
		}
		return entry
	}

	clear(): void {
		this.#subjects.clear()
		this.#roles.clear()
		this.#baseRole = undefined
		this.#bytes = 0
	}

	invalidate(affected: ReadonlySet<OwnerKey>, changedRoles?: ReadonlySet<number>): void {
		for (const key of affected) this.#delete(key)
		if (!changedRoles || changedRoles.size === 0) return
		for (const [key, entry] of this.#subjects) {
			if ('oversized' in entry) {
				this.#delete(key)
				continue
			}
			for (const roleId of changedRoles) {
				if (entry.referencedRoleIds.has(roleId)) {
					this.#delete(key)
					break
				}
			}
		}
	}

	catalogChanged(actionAdded: boolean, scopeAdded: boolean): void {
		if (!actionAdded && !scopeAdded) return
		const invalidated = (entry: CachedOwner) =>
			(scopeAdded && entry.hasUnregisteredScopes) ||
			(actionAdded && (entry.hasWildcards || entry.hasUnresolvedRules))
		for (const [key, entry] of this.#subjects) {
			if (invalidated(entry)) this.#delete(key)
		}
		for (const [key, entry] of this.#roles) {
			if (invalidated(entry)) this.#delete(key)
		}
	}

	#delete(key: OwnerKey): void {
		const entry = typeof key === 'number' ? this.#roles.get(key) : this.#subjects.get(key)
		if (!entry) return
		if (typeof key === 'number') {
			this.#roles.delete(key)
			if (key === BASE_ROLE_ID) this.#baseRole = undefined
		} else this.#subjects.delete(key)
		this.#bytes -= entry.size
	}

	#publish(key: OwnerKey, entry: CachedOwner): void {
		this.#delete(key)
		if (entry.size > this.#maxBytes) return
		const role = typeof key === 'number'
		while (
			this.#subjects.size + this.#roles.size >= this.#maxOwners ||
			this.#bytes + entry.size > this.#maxBytes
		) {
			// A new role may evict an older role to retain the last subject.
			const oldestSubject = this.#subjects.keys().next().value
			if (
				oldestSubject !== undefined &&
				(!role || this.#subjects.size > 1 || this.#roles.size === 0)
			) {
				this.#delete(oldestSubject)
				continue
			}
			const oldestRole = this.#roles.keys()
			let victim = oldestRole.next().value
			if (victim === BASE_ROLE_ID) victim = oldestRole.next().value ?? victim
			if (victim === undefined)
				throw new Error('Permissions cache is over budget with no owner to evict')
			this.#delete(victim)
		}
		if (role) {
			this.#roles.set(key, entry)
			if (key === BASE_ROLE_ID) this.#baseRole = entry
		} else this.#subjects.set(key, entry)
		this.#bytes += entry.size
	}

	load(
		owners: readonly StoredOwner[],
		version: ReadVersion,
		read: (owners: readonly StoredOwner[]) => Promise<readonly OwnerFacts[]>,
		verify: () => void,
		signal: AbortSignal | undefined,
		roleAncestors?: ReadonlyMap<number, readonly number[]>,
	): Promise<CachedOwner[]> {
		const misses: {
			owner: StoredOwner
			key: OwnerKey
			flight: ReturnType<typeof Promise.withResolvers<CachedOwner>>
		}[] = []
		let joined = false
		const results = owners.map((owner) => {
			const key = ownerKey(owner)
			const cached = this.get(key)
			if (cached) return cached
			const pending = this.#inFlight.get(key)
			if (
				pending &&
				pending.version.policyRevision === version.policyRevision &&
				pending.version.catalogRevision === version.catalogRevision &&
				pending.version.writeSeq === version.writeSeq
			) {
				joined = true
				return pending.promise
			}
			const flight = Promise.withResolvers<CachedOwner>()
			this.#inFlight.set(key, { version, promise: flight.promise })
			misses.push({ owner, key, flight })
			return flight.promise
		})
		for (const batch of chunks(misses, ROLE_READ_BATCH)) {
			const loaded = this.reads.run(async () => {
				const facts = await read(batch.map(({ owner }) => owner))
				const now = this.clock()
				verify()
				const entries = facts.map((rows, index) =>
					this.compile(batch[index]!.key, rows, now, roleAncestors),
				)
				verify()
				for (const [index, { key }] of batch.entries()) this.#publish(key, entries[index]!)
				return entries
			})
			const clear = () => {
				for (const { flight, key } of batch) {
					if (this.#inFlight.get(key)?.promise === flight.promise) this.#inFlight.delete(key)
				}
			}
			void loaded.then(
				(entries) => {
					clear()
					for (const [index, { flight }] of batch.entries()) flight.resolve(entries[index]!)
					return entries
				},
				(error: unknown): undefined => {
					clear()
					for (const { flight } of batch) flight.reject(error)
					return undefined
				},
			)
		}
		const waiting = Promise.all(results)
		if (!joined) return waitFor(waiting, { signal })
		return this.reads.wait(waiting, signal)
	}

	private compile(
		key: OwnerKey,
		rows: OwnerFacts,
		now: number,
		roleAncestors?: ReadonlyMap<number, readonly number[]>,
	): CachedOwner {
		const keySize = typeof key === 'string' ? 48 + 2 * key.length : 8
		let compiled: OwnerIndex | undefined
		if (rows.grants.length + rows.memberships.length <= MAX_OWNER_ROWS) {
			compiled = compileOwner(rows.grants, rows.memberships, this.catalog, now, roleAncestors)
			const size = compiled.size + keySize
			if (size <= MAX_OWNER_BYTES && size <= this.#maxBytes) return { ...compiled, size }
		}
		if (now >= this.#nextOversizeWarning) {
			this.#nextOversizeWarning = now + 60_000
			this.warn()
		}
		return {
			oversized: true,
			size: 128 + keySize,
			// A limited read cannot establish absence in the unseen tail.
			hasWildcards: compiled?.hasWildcards ?? true,
			hasUnresolvedRules: compiled?.hasUnresolvedRules ?? true,
			hasUnregisteredScopes: compiled?.hasUnregisteredScopes ?? true,
		}
	}
}
