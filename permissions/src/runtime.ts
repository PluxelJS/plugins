import type { Context } from '@pluxel/core'
import { Result } from '@pluxel/core/better-result'
import { PermissionCatalog, type ActionSlot, type Registration } from './catalog.ts'
import { activeMemberships, compileOwner, type OwnerIndex } from './compiler.ts'
import {
	BASE_ROLE_ID,
	PermissionEngineError,
	type PermissionAccess,
	type PermissionEditReceipt,
	type PermissionEditResult,
	type PermissionRole,
} from './contracts.ts'
import {
	AccessView,
	bindPolicy,
	directCan,
	type BindingInput,
	type BoundPolicy,
} from './evaluator.ts'
import { InvalidPolicy } from './input.ts'
import { OwnerCache, ReadQueue, waitFor, type ReadVersion } from './owner-cache.ts'
import {
	chunks,
	roleOwner,
	StorageCommitUnknown,
	StorageRevisionConflict,
	subjectOwner,
	type OwnerFacts,
	type PolicyStore,
	type StoredOwner,
	type StoredRole,
} from './policy-store.ts'
import type { ScopeValue } from './scope.ts'

export interface PolicySnapshot {
	readonly revision: number
	readonly roles: ReadonlyMap<number, PermissionRole>
}

interface ReadStamp extends ReadVersion {
	readonly snapshot: PolicySnapshot
}

export interface RequestKeys {
	readonly subjectKey: string
	readonly context: ReadonlyMap<number, ScopeValue>
	readonly signal: AbortSignal | undefined
}

interface RuntimeOptions {
	readonly cache?: { readonly maxOwners?: number; readonly maxBytes?: number }
	readonly superSubjects?: readonly string[]
	readonly clock?: () => number
	readonly warn?: (message: string, cause?: unknown) => void
}

interface WriteResult<T> {
	readonly receipt: T
	readonly roles?: ReadonlyMap<number, PermissionRole>
	readonly affected?: ReadonlySet<string>
	readonly deletedRole?: number
}

const RETRY = Symbol('Permissions read crossed a publication boundary')
const ATTEMPTS = 3
const MAX_PENDING_WRITES = 128

export function publicRole(row: StoredRole): PermissionRole {
	return Object.freeze({ ...row, isBase: row.roleId === BASE_ROLE_ID })
}

function notReady() {
	return new PermissionEngineError('NOT_READY', 'Permissions policy is unavailable')
}

export class PermissionRuntime {
	readonly catalog: PermissionCatalog
	readonly clock: () => number
	readonly #superSubjects: ReadonlySet<string>
	readonly #reads = new ReadQueue()
	readonly #publication = { revision: 0 }
	readonly #cache: OwnerCache
	readonly #warn: NonNullable<RuntimeOptions['warn']>
	#active = true
	#view: PolicySnapshot | undefined
	#opening: Promise<void> | undefined
	#writeSeq = 0
	#fence: ReturnType<typeof Promise.withResolvers<void>> | undefined
	#writes = Promise.resolve()
	#pendingWrites = 0

	constructor(
		readonly store: PolicyStore,
		options: RuntimeOptions,
	) {
		this.clock = options.clock ?? Date.now
		this.#warn = options.warn ?? (() => {})
		this.#superSubjects = new Set(options.superSubjects)
		this.catalog = new PermissionCatalog((change) => {
			this.#publication.revision++
			this.#cache?.catalogChanged(change)
		})
		this.#cache = new OwnerCache(this.#reads, this.catalog, this.clock, options.cache, () => {
			this.#warn(
				'Permissions is reading an oversized owner by context. Consider splitting the policy.',
			)
		})
	}

	start(): Promise<void> {
		if (!this.#active) return Promise.reject(notReady())
		if (this.#opening) return this.#opening
		const opening = this.store
			.activate()
			.then(({ revision, roles }) => {
				if (this.#active)
					this.#view = {
						revision,
						roles: new Map(roles.map((row) => [row.roleId, publicRole(row)])),
					}
				return undefined
			})
			.finally(() => {
				if (this.#opening === opening) this.#opening = undefined
			})
		this.#opening = opening
		return opening
	}

	async stop(): Promise<void> {
		this.#active = false
		this.#publication.revision++
		this.#view = undefined
		this.#cache.clear()
		this.#fence?.resolve()
		await Promise.allSettled([this.#reads.stop(), this.#writes, this.#opening])
	}

	current(): PolicySnapshot {
		if (this.#view) return this.#view
		if (this.#active && !this.#opening) this.recover()
		throw notReady()
	}

	isSuperSubject(subjectKey: string): boolean {
		return this.#superSubjects.has(subjectKey)
	}

	can(registration: Registration, request: RequestKeys): boolean | Promise<boolean> {
		this.current()
		if (!registration.active) return false
		if (this.isSuperSubject(request.subjectKey)) return true
		return this.withSelection(
			request,
			registration.action,
			(selection) => registration.active && directCan(selection, registration.action),
		)
	}

	access(
		request: RequestKeys,
		owner: Context | undefined,
	): PermissionAccess | Promise<PermissionAccess> {
		return this.withBinding(
			request,
			(binding, stamp) =>
				new AccessView({
					subjectKey: request.subjectKey,
					binding,
					owner,
					catalog: this.catalog,
					version: {
						policyRevision: stamp.policyRevision,
						catalogRevision: stamp.catalogRevision,
						publication: this.#publication,
						revisionAtBinding: this.#publication.revision,
					},
					clock: this.clock,
				}),
		)
	}

	withBinding<T>(
		request: RequestKeys,
		project: (binding: BoundPolicy, stamp: ReadStamp) => T,
	): T | Promise<T> {
		return this.withSelection(request, undefined, (selection, stamp) => {
			const binding = bindPolicy(selection)
			if (binding.expiresAt !== Infinity && this.clock() >= binding.expiresAt) throw RETRY
			return project(binding, stamp)
		})
	}

	private withSelection<T>(
		request: RequestKeys,
		action: ActionSlot | undefined,
		project: (selection: BindingInput, stamp: ReadStamp) => T,
	): T | Promise<T> {
		const stamp = this.stamp()
		const hot = this.selectHot(stamp.snapshot, request)
		if (hot) {
			try {
				return project(hot, stamp)
			} catch (error) {
				if (error !== RETRY) throw error
			}
		}
		return this.stable(async (latest) => {
			const selection = await this.selectCold(latest, request, action)
			this.verify(latest)
			// Expiry can only remove roles between source selection and projection.
			const now = this.clock()
			return project(
				{
					...selection,
					now,
					memberships: activeMemberships(selection.subject, selection.context, now),
				},
				latest,
			)
		}, request.signal)
	}

	async mutate<T extends PermissionEditReceipt>(
		expectedRevision: number,
		write: (snapshot: PolicySnapshot) => Promise<WriteResult<T>>,
	): Promise<PermissionEditResult<T>> {
		this.current()
		if (this.#pendingWrites >= MAX_PENDING_WRITES)
			throw new PermissionEngineError('OVERLOADED', 'Permissions write queue is full')
		this.#pendingWrites++
		const pending = this.#writes.then(async () => {
			const snapshot = this.current()
			if (expectedRevision !== snapshot.revision) return conflict(snapshot.revision)
			const fence = Promise.withResolvers<void>()
			this.#fence = fence
			this.#writeSeq++
			try {
				const result = await write(snapshot)
				if (this.#active && result.receipt.policyRevision !== snapshot.revision) {
					if (result.affected) this.#cache.invalidate(result.affected)
					if (result.deletedRole !== undefined) this.#cache.roleDeleted(result.deletedRole)
					this.#publication.revision++
					this.#view = {
						revision: result.receipt.policyRevision,
						roles: result.roles ?? snapshot.roles,
					}
				}
				return Result.ok(result.receipt)
			} catch (error) {
				if (error instanceof InvalidPolicy)
					return Result.err({
						code: 'INVALID_POLICY',
						field: error.field,
						message: error.message,
					} as const)
				if (error instanceof StorageRevisionConflict) {
					this.recover()
					return conflict(error.currentRevision)
				}
				if (error instanceof StorageCommitUnknown) {
					this.recover(error)
					return Result.err({
						code: 'COMMIT_UNKNOWN',
						message:
							'Permissions could not confirm this commit. Read current policy after recovery.',
					} as const)
				}
				throw error
			} finally {
				this.#writeSeq++
				this.#fence = undefined
				fence.resolve()
			}
		})
		this.#writes = pending.then(
			() => undefined,
			() => undefined,
		)
		try {
			return await pending
		} finally {
			this.#pendingWrites--
		}
	}

	async stable<T>(read: (stamp: ReadStamp) => Promise<T>, signal?: AbortSignal): Promise<T> {
		for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
			signal?.throwIfAborted()
			this.current()
			while (this.#fence) {
				await this.#reads.wait(this.#fence.promise, signal)
				this.current()
			}
			const stamp = this.stamp()
			try {
				const value = await waitFor(read(stamp), signal)
				this.verify(stamp)
				return value
			} catch (error) {
				if (error !== RETRY) throw error
			}
		}
		throw new PermissionEngineError(
			'POLICY_BUSY',
			'Permissions policy changed repeatedly during the read',
		)
	}

	read<T extends { readonly revision: number }>(
		stamp: ReadStamp,
		query: () => Promise<T>,
		signal?: AbortSignal,
	): Promise<T> {
		return this.#reads.run(() => this.readStore(stamp, query), signal)
	}

	private async readStore<T extends { readonly revision: number }>(
		stamp: ReadStamp,
		query: () => Promise<T>,
	): Promise<T> {
		this.verify(stamp)
		let value: T
		try {
			value = await query()
		} catch (error) {
			this.verify(stamp)
			if (error instanceof StorageCommitUnknown) {
				this.recover(error)
				throw notReady()
			}
			throw error
		}
		this.verify(stamp)
		if (value.revision !== stamp.policyRevision) {
			this.recover(new Error('Database revision changed outside the in-process writer'))
			throw notReady()
		}
		return value
	}

	private selectHot(snapshot: PolicySnapshot, request: RequestKeys): BindingInput | undefined {
		const subject = this.#cache.get(subjectOwner(request.subjectKey))
		if (!subject || 'oversized' in subject) return
		const now = this.clock()
		const memberships = activeMemberships(subject, request.context, now)
		const indexes = new Map<number, OwnerIndex>()
		for (const id of [...memberships.keys(), BASE_ROLE_ID]) {
			const index = this.#cache.get(roleOwner(id))
			if (!index || 'oversized' in index) return
			indexes.set(id, index)
		}
		return this.selection(snapshot, request, subject, indexes, now, memberships)
	}

	private async selectCold(
		stamp: ReadStamp,
		request: RequestKeys,
		action: ActionSlot | undefined,
	): Promise<BindingInput> {
		const [subject] = await this.indexes(stamp, [subjectOwner(request.subjectKey)], request, action)
		this.verify(stamp)
		const now = this.clock()
		const memberships = activeMemberships(subject!, request.context, now)
		const ids = [...memberships.keys(), BASE_ROLE_ID]
		const indexes = await this.indexes(stamp, ids.map(roleOwner), request, action)
		this.verify(stamp)
		return this.selection(
			stamp.snapshot,
			request,
			subject!,
			new Map(ids.map((id, i) => [id, indexes[i]!])),
			now,
			memberships,
		)
	}

	private async indexes(
		stamp: ReadStamp,
		owners: readonly StoredOwner[],
		request: RequestKeys,
		action: ActionSlot | undefined,
	): Promise<OwnerIndex[]> {
		request.signal?.throwIfAborted()
		const loaded = await this.#cache.load(
			owners,
			stamp,
			async (misses) => {
				const result = await this.readStore(stamp, () =>
					this.store.readOwners(misses, { now: this.clock() }),
				)
				this.verify(stamp)
				return result.rows
			},
			() => this.verify(stamp),
			request.signal,
		)
		this.verify(stamp)
		const missing: { owner: StoredOwner; index: number }[] = []
		const indexes: OwnerIndex[] = []
		for (const [index, entry] of loaded.entries()) {
			if ('oversized' in entry) missing.push({ owner: owners[index]!, index })
			else indexes[index] = entry
		}
		if (missing.length > 0) {
			const context = this.catalog.scopes.contextResources(request.context)
			await Promise.all(
				chunks(missing, 32).map(async (part) => {
					const { rows } = await this.read(
						stamp,
						() =>
							this.store.readOwners(
								part.map(({ owner }) => owner),
								{
									now: this.clock(),
									context,
									...(action ? { action } : {}),
								},
							),
						request.signal,
					)
					this.verify(stamp)
					for (const [i, { index }] of part.entries()) {
						const { grants, memberships }: OwnerFacts = rows[i]!
						indexes[index] = compileOwner(grants, memberships, this.catalog, this.clock())
					}
				}),
			)
		}
		return indexes
	}

	private selection(
		snapshot: PolicySnapshot,
		request: RequestKeys,
		subject: OwnerIndex,
		roleIndexes: ReadonlyMap<number, OwnerIndex>,
		now: number,
		memberships = activeMemberships(subject, request.context, now),
	): BindingInput {
		return {
			subject,
			roleIndexes,
			roles: snapshot.roles,
			memberships,
			context: request.context,
			now,
			isSuperSubject: this.isSuperSubject(request.subjectKey),
		}
	}

	private stamp(): ReadStamp {
		const snapshot = this.current()
		return {
			snapshot,
			policyRevision: snapshot.revision,
			catalogRevision: this.catalog.revision,
			writeSeq: this.#writeSeq,
		}
	}

	private verify(stamp: ReadStamp): void {
		if (!this.#view) throw notReady()
		if (
			this.#view !== stamp.snapshot ||
			this.catalog.revision !== stamp.catalogRevision ||
			this.#writeSeq !== stamp.writeSeq ||
			(stamp.writeSeq & 1) !== 0
		)
			throw RETRY
	}

	private recover(cause?: unknown): void {
		this.#publication.revision++
		this.#writeSeq += 2
		this.#view = undefined
		this.#cache.clear()
		if (cause !== undefined)
			this.#warn('Permissions writer is recovering its policy snapshot', cause)
		if (this.#active && !this.#opening) {
			void this.start().catch((error: unknown) =>
				this.#warn('Permissions writer could not recover', error),
			)
		}
	}
}

function conflict(currentRevision: number) {
	return Result.err({
		code: 'REVISION_CONFLICT',
		currentRevision,
		message: 'Permissions policy has changed',
	} as const)
}
