import type { Context } from '@pluxel/core'
import { Result } from '@pluxel/core/better-result'
import { PermissionCatalog, type ActionSlot, type Registration } from './catalog.ts'
import {
	activeMemberships,
	compileOwner,
	type OwnerIndex,
	type RoleMembership,
} from './compiler.ts'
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
	sortRoles,
	canFromRoles,
	ownerEffect,
	type BindingInput,
	type BoundPolicy,
	type SelectedRole,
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
	type OwnerKey,
	type PolicyStore,
	type StoredOwner,
	type StoredRole,
} from './policy-store.ts'
import type { ContextValues } from './scope.ts'

export interface PolicySnapshot {
	readonly revision: number
	readonly roles: ReadonlyMap<number, PermissionRole>
}

interface ReadStamp extends ReadVersion {
	readonly snapshot: PolicySnapshot
}

export interface RequestKeys {
	readonly subjectKey: string
	readonly context: ContextValues
	readonly signal: AbortSignal | undefined
}

interface ColdOwners {
	readonly subject: OwnerIndex
	readonly base: OwnerIndex
	readonly memberships: readonly RoleMembership[]
	readonly indexes: readonly OwnerIndex[]
	readonly now: number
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
	readonly affected?: ReadonlySet<OwnerKey>
	readonly deletedRole?: number
}

const RETRY = Symbol('Permissions read crossed a publication boundary')
const ATTEMPTS = 3
const MAX_PENDING_WRITES = 128
const NO_ROLES: readonly SelectedRole[] = []
const NO_ROLE_INDEXES: readonly OwnerIndex[] = []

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
	readonly #cachedRole = (id: number): OwnerIndex | undefined => {
		const entry = this.#cache.get(id)
		return entry && !('oversized' in entry) ? entry : undefined
	}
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
		const snapshot = this.current()
		if (!registration.active) return false
		const { subjectKey, context, signal } = request
		if (this.isSuperSubject(subjectKey)) return true
		const action = registration.action
		const subject = this.#cache.get(subjectKey)
		if (subject && !('oversized' in subject)) {
			let now = subject.hasTimed ? this.clock() : -Infinity
			const direct = ownerEffect(subject, context, now, action.word, action.bit)
			if (direct !== 0) return direct === 1
			if (now === -Infinity && subject.memberships.hasTimed) now = this.clock()
			const allowed = canFromRoles(
				action,
				context,
				now,
				activeMemberships(subject, context, now),
				snapshot.roles,
				this.#cachedRole,
				this.clock,
			)
			if (allowed !== undefined) return allowed
		}

		return this.stable(
			(stamp) =>
				this.loadCold(
					stamp,
					request,
					action,
					({ subject: loadedSubject, memberships, indexes, now }) => {
						if (!registration.active) return false
						if (loadedSubject.hasTimed) {
							const direct = ownerEffect(loadedSubject, context, now, action.word, action.bit)
							if (direct !== 0) return direct === 1
						}
						const allowed = canFromRoles(
							action,
							context,
							now,
							memberships,
							stamp.snapshot.roles,
							(_id, offset) => indexes[offset],
							this.clock,
						)
						if (allowed === undefined)
							throw new Error('Permissions read did not load an active role')
						return allowed
					},
					(loadedSubject, now) => {
						if (!registration.active) return false
						const direct = ownerEffect(loadedSubject, context, now, action.word, action.bit)
						return direct === 0 ? undefined : direct === 1
					},
				),
			signal,
		)
	}

	access(
		request: RequestKeys,
		owner: Context | undefined,
	): PermissionAccess | Promise<PermissionAccess> {
		const snapshot = this.current()
		const isSuperSubject = this.isSuperSubject(request.subjectKey)
		const hot = this.selectHot(snapshot, request, isSuperSubject)
		if (hot) {
			const binding = bindPolicy(hot)
			if (this.bindingFresh(binding))
				return this.createAccess(request, owner, snapshot.revision, binding)
		}
		return this.stable(
			(stamp) =>
				this.loadCold(stamp, request, undefined, (owners) => {
					const binding = this.bindCold(owners, stamp.snapshot, request.context, isSuperSubject)
					if (!this.bindingFresh(binding)) throw RETRY
					return this.createAccess(request, owner, stamp.policyRevision, binding)
				}),
			request.signal,
		)
	}

	withBinding<T>(request: RequestKeys, project: (binding: BoundPolicy) => T): T | Promise<T> {
		const snapshot = this.current()
		const isSuperSubject = this.isSuperSubject(request.subjectKey)
		const hot = this.selectHot(snapshot, request, isSuperSubject)
		if (hot) {
			const binding = bindPolicy(hot)
			if (this.bindingFresh(binding)) return project(binding)
		}
		return this.stable(
			(stamp) =>
				this.loadCold(stamp, request, undefined, (owners) => {
					const binding = this.bindCold(owners, stamp.snapshot, request.context, isSuperSubject)
					if (!this.bindingFresh(binding)) throw RETRY
					return project(binding)
				}),
			request.signal,
		)
	}

	private bindingFresh(binding: BoundPolicy): boolean {
		return binding.expiresAt === Infinity || this.clock() < binding.expiresAt
	}

	private createAccess(
		request: RequestKeys,
		owner: Context | undefined,
		policyRevision: number,
		binding: BoundPolicy,
	): AccessView {
		return new AccessView(
			request.subjectKey,
			binding,
			this.catalog,
			owner,
			policyRevision,
			this.#publication,
			this.clock,
		)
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

	private selectionTime(subject: OwnerIndex, base: OwnerIndex): number {
		return subject.hasTimed || subject.memberships.hasTimed || base.hasTimed
			? this.clock()
			: -Infinity
	}

	private selectHot(
		snapshot: PolicySnapshot,
		request: RequestKeys,
		isSuperSubject: boolean,
	): BindingInput | undefined {
		const subject = this.#cache.get(request.subjectKey)
		const base = this.#cachedRole(BASE_ROLE_ID)
		if (!subject || !base || 'oversized' in subject) return
		const context = request.context
		let now = this.selectionTime(subject, base)
		const memberships = activeMemberships(subject, context, now)
		if (memberships.length === 0)
			return {
				subject,
				base,
				roles: NO_ROLES,
				roleIndexes: NO_ROLE_INDEXES,
				context,
				now,
				isSuperSubject,
			}
		const roles: SelectedRole[] = []
		const roleIndexes: OwnerIndex[] = []
		for (const { roleId: id, expiresAt } of memberships) {
			const index = this.#cachedRole(id)
			if (!index) return
			const role = snapshot.roles.get(id)
			if (!role) throw new Error('Permissions snapshot is missing an active role')
			roles.push({ role, expiresAt, source: roleIndexes.length })
			roleIndexes.push(index)
			if (now === -Infinity && index.hasTimed) now = this.clock()
		}
		sortRoles(roles)
		return { subject, base, roles, roleIndexes, context, now, isSuperSubject }
	}

	private async loadCold<T>(
		stamp: ReadStamp,
		request: RequestKeys,
		action: ActionSlot | undefined,
		project: (owners: ColdOwners) => T,
		beforeRoles?: (subject: OwnerIndex, now: number) => T | undefined,
	): Promise<T> {
		const [loaded] = await this.indexes(stamp, [subjectOwner(request.subjectKey)], request, action)
		this.verify(stamp)
		const subject = loaded!
		const now = this.clock()
		const direct = beforeRoles?.(subject, now)
		if (direct !== undefined) return direct
		const memberships = activeMemberships(subject, request.context, now)
		const owners = memberships.map(({ roleId }) => roleOwner(roleId))
		owners.push(roleOwner(BASE_ROLE_ID))
		const indexes = await this.indexes(stamp, owners, request, action)
		this.verify(stamp)
		return project({
			subject,
			base: indexes[memberships.length]!,
			memberships,
			indexes,
			now: this.clock(),
		})
	}

	private bindCold(
		{ subject, base, memberships, indexes, now }: ColdOwners,
		snapshot: PolicySnapshot,
		context: ContextValues,
		isSuperSubject: boolean,
	): BoundPolicy {
		const roles: SelectedRole[] = []
		for (let offset = 0; offset < memberships.length; offset++) {
			const { roleId, expiresAt } = memberships[offset]!
			if (now >= expiresAt) continue
			const role = snapshot.roles.get(roleId)
			if (!role) throw new Error('Permissions snapshot is missing an active role')
			roles.push({ role, expiresAt, source: offset })
		}
		sortRoles(roles)
		return bindPolicy({ subject, base, roles, roleIndexes: indexes, context, now, isSuperSubject })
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
