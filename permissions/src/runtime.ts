import {
	PermissionEngineError,
	type Perm,
	type PermissionEngine,
} from '@pluxel/services/permissions'
import { Result } from '@pluxel/core/better-result'
import { waitFor } from '@pluxel/kit/wait'
import { PermissionCatalog, type ActionSlot } from './catalog.ts'
import {
	activeMemberships,
	compileOwner,
	type OwnerIndex,
	type RoleMembership,
} from './compiler.ts'
import {
	BASE_ROLE_ID,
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
import { contextKeys, InvalidPolicy } from './input.ts'
import { OwnerCache, ReadQueue, type ReadVersion } from './owner-cache.ts'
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
	type StoredRoleParent,
} from './policy-store.ts'
import type { ContextValues } from './scope.ts'

export interface RoleState {
	readonly nextRoleId: number
	readonly roles: ReadonlyMap<number, PermissionRole>
	readonly roleAncestors: ReadonlyMap<number, readonly number[]>
}

export interface PolicySnapshot extends RoleState {
	readonly revision: number
}

interface ReadStamp extends ReadVersion {
	readonly snapshot: PolicySnapshot
}

export interface RequestKeys {
	readonly event: Perm.Context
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
	readonly enforce?: boolean
	readonly cache?: { readonly maxOwners?: number; readonly maxBytes?: number }
	readonly superSubjects?: readonly string[]
	readonly clock?: () => number
	readonly warn?: (message: string, cause?: unknown) => void
}

interface WriteResult<T> {
	readonly receipt: T
	readonly roleState?: RoleState
	readonly affected: ReadonlySet<OwnerKey>
	readonly changedRoles?: ReadonlySet<number>
}

const RETRY = Symbol('Permissions read crossed a publication boundary')
const ATTEMPTS = 3
const MAX_PENDING_WRITES = 128
const NO_ROLES: readonly SelectedRole[] = []
const NO_ROLE_INDEXES: readonly OwnerIndex[] = []
const ALLOW_ALL_POLICY: BoundPolicy = {
	tiers: [],
	explicitRoles: NO_ROLES,
	maxRank: null,
	isSuperSubject: true,
	expiresAt: Infinity,
}
const ALLOWED = Promise.resolve(true)
const DENIED = Promise.resolve(false)

const NO_PARENTS: readonly number[] = Object.freeze([])

export function publicRole(
	row: StoredRole,
	parentIds: readonly number[] = NO_PARENTS,
): PermissionRole {
	const sorted =
		parentIds.length === 0 ? NO_PARENTS : Object.freeze([...parentIds].sort((a, b) => a - b))
	return Object.freeze({
		roleId: row.roleId,
		name: row.name,
		rank: row.rank,
		description: row.description,
		parentIds: sorted,
		isBase: row.roleId === BASE_ROLE_ID,
	})
}

function buildRoleMap(
	roles: readonly StoredRole[],
	parents: readonly StoredRoleParent[],
): ReadonlyMap<number, PermissionRole> {
	const byChild = new Map<number, number[]>()
	for (const edge of parents) {
		let list = byChild.get(edge.childRoleId)
		if (!list) byChild.set(edge.childRoleId, (list = []))
		list.push(edge.parentRoleId)
	}
	return new Map(roles.map((row) => [row.roleId, publicRole(row, byChild.get(row.roleId))]))
}

export interface ParentEdit {
	readonly index: number
	readonly previous: readonly number[]
}

function inheritanceCycle(
	visiting: ReadonlySet<number>,
	roleId: number,
	parentEdits?: ReadonlyMap<number, ParentEdit>,
): Error {
	const path = [...visiting]
	const cycle = path.slice(path.indexOf(roleId))
	cycle.push(roleId)
	// Attribute the cycle to an added edge, even when other roles repeated their parents.
	for (let i = 1; i < cycle.length; i++) {
		const edit = parentEdits?.get(cycle[i - 1]!)
		if (edit && !edit.previous.includes(cycle[i]!))
			return new InvalidPolicy(`changes[${edit.index}].parents`, 'Role inheritance cycle detected')
	}
	return new Error(`Role inheritance cycle in permissions policy: ${cycle.join(' -> ')}`)
}

export function computeRoleAncestors(
	roles: ReadonlyMap<number, PermissionRole>,
	parentEdits?: ReadonlyMap<number, ParentEdit>,
): ReadonlyMap<number, readonly number[]> {
	const ancestors = new Map<number, readonly number[]>()
	const visiting = new Set<number>()
	const stack: { role: PermissionRole; nextParent: number; collected: Set<number> }[] = []
	const enter = (role: PermissionRole) => {
		visiting.add(role.roleId)
		stack.push({ role, nextParent: 0, collected: new Set() })
	}
	for (const root of roles.values()) {
		if (root.parentIds.length === 0 || ancestors.has(root.roleId)) continue
		enter(root)
		while (stack.length > 0) {
			const frame = stack.at(-1)!
			const { role, collected } = frame
			const parentId = role.parentIds[frame.nextParent]
			if (parentId === undefined) {
				ancestors.set(role.roleId, Object.freeze([...collected].sort((a, b) => a - b)))
				visiting.delete(role.roleId)
				stack.pop()
				continue
			}
			const inherited = ancestors.get(parentId)
			if (!inherited) {
				const parent = roles.get(parentId)
				if (!parent) throw new Error(`Missing parent role ${parentId} in permissions policy`)
				if (visiting.has(parentId)) throw inheritanceCycle(visiting, parentId, parentEdits)
				if (parent.parentIds.length > 0) {
					// Resume this edge once the parent has published its complete ancestor list.
					enter(parent)
					continue
				}
			}
			frame.nextParent++
			collected.add(parentId)
			if (inherited) for (const ancestor of inherited) collected.add(ancestor)
		}
	}
	return ancestors
}

function notReady() {
	return new PermissionEngineError({
		reason: 'not_ready',
		message: 'Permissions policy is unavailable',
	})
}

export class PermissionRuntime implements PermissionEngine.Runtime {
	readonly store: PolicyStore
	readonly enforce: boolean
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
		store: PolicyStore,
		slot: Pick<PermissionEngine, 'catalog'>,
		options: RuntimeOptions,
	) {
		this.store = store
		this.enforce = options.enforce ?? true
		this.clock = options.clock ?? Date.now
		this.#warn = options.warn ?? (() => {})
		this.#superSubjects = new Set(options.superSubjects)
		this.catalog = new PermissionCatalog(slot, (actionAdded, scopeAdded) => {
			this.#publication.revision++
			this.#cache.catalogChanged(actionAdded, scopeAdded)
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
			.then(({ revision, nextRoleId, roles, roleParents }): undefined => {
				if (this.#active) {
					const byId = buildRoleMap(roles, roleParents)
					this.#view = {
						revision,
						nextRoleId,
						roles: byId,
						roleAncestors: computeRoleAncestors(byId),
					}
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

	get isReady(): boolean {
		return this.#view !== undefined
	}

	current(): PolicySnapshot {
		if (this.#view) return this.#view
		if (this.#active && !this.#opening) this.recover()
		throw notReady()
	}

	isSuperSubject(subjectKey: string): boolean {
		return this.#superSubjects.has(subjectKey)
	}

	readonly cached: NonNullable<PermissionEngine.Runtime['cached']> = {
		can: (action, event) => {
			const snapshot = this.#view
			if (!snapshot) return undefined
			const catalog = this.catalog.refresh()
			const compiled = this.catalog.slot(action)
			if (!compiled) return false
			const values = catalog.scopes.contextValues(event)
			if (!this.enforce) return true
			return this.evaluateHot(snapshot, compiled, event.subjectKey, values)
		},
		access: (event) => {
			const snapshot = this.#view
			if (!snapshot) return undefined
			const catalog = this.catalog.refresh()
			const values = catalog.scopes.contextValues(event)
			const { subjectKey } = event
			if (!this.enforce || this.isSuperSubject(subjectKey)) {
				return this.createAccess(snapshot.revision, ALLOW_ALL_POLICY)
			}
			return this.cachedAccess(snapshot, subjectKey, values, false)
		},
	}

	can(action: PermissionEngine.Action, event: Perm.Context): Promise<boolean> {
		try {
			const snapshot = this.current()
			const catalog = this.catalog.refresh()
			const compiled = this.catalog.slot(action)
			if (!compiled) return DENIED
			const request = contextKeys(catalog.scopes, event)
			if (!this.enforce) return ALLOWED
			const allowed = this.evaluateHot(snapshot, compiled, request.subjectKey, request.context)
			return allowed === undefined
				? this.evaluateCold(compiled, request)
				: allowed
					? ALLOWED
					: DENIED
		} catch (error) {
			return Promise.reject(error)
		}
	}

	/** Return undefined when resident policy cannot decide this action. */
	evaluate(action: ActionSlot, request: RequestKeys): boolean | undefined {
		return this.evaluateHot(this.current(), action, request.subjectKey, request.context)
	}

	private evaluateHot(
		snapshot: PolicySnapshot,
		action: ActionSlot,
		subjectKey: string,
		context: ContextValues,
	): boolean | undefined {
		if (this.isSuperSubject(subjectKey)) return true
		const subject = this.#cache.get(subjectKey)
		if (subject && !('oversized' in subject)) {
			let now = subject.hasTimed ? this.clock() : -Infinity
			const direct = ownerEffect(subject, context, now, action.word, action.bit)
			if (direct !== 0) return direct === 1
			if (now === -Infinity && subject.memberships.hasTimed) now = this.clock()
			return canFromRoles(
				action,
				context,
				now,
				activeMemberships(subject, context, now),
				snapshot.roles,
				this.#cachedRole,
				this.clock,
			)
		}
		return undefined
	}

	private evaluateCold(action: ActionSlot, request: RequestKeys): Promise<boolean> {
		const { context, signal } = request
		return this.stable(
			(stamp) =>
				this.loadCold(
					stamp,
					request,
					action,
					({ memberships, indexes, now }) => {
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
						const direct = ownerEffect(loadedSubject, context, now, action.word, action.bit)
						return direct === 0 ? undefined : direct === 1
					},
				),
			signal,
		)
	}

	access(event: Perm.Context): Promise<PermissionEngine.View> {
		try {
			const snapshot = this.current()
			const catalog = this.catalog.refresh()
			const request = contextKeys(catalog.scopes, event)
			if (!this.enforce || this.isSuperSubject(request.subjectKey)) {
				return Promise.resolve(this.createAccess(snapshot.revision, ALLOW_ALL_POLICY))
			}
			const view = this.bindWith(snapshot, request, false)
			return view instanceof Promise ? view : Promise.resolve(view)
		} catch (error) {
			return Promise.reject(error)
		}
	}

	bind(request: RequestKeys): AccessView | Promise<AccessView> {
		const snapshot = this.current()
		this.catalog.refresh()
		return this.bindWith(snapshot, request, this.isSuperSubject(request.subjectKey))
	}

	private bindWith(
		snapshot: PolicySnapshot,
		request: RequestKeys,
		isSuperSubject: boolean,
	): AccessView | Promise<AccessView> {
		const cached = this.cachedAccess(snapshot, request.subjectKey, request.context, isSuperSubject)
		if (cached) return cached
		return this.stable(
			(stamp) =>
				this.loadCold(stamp, request, undefined, (owners) => {
					const binding = this.bindCold(owners, stamp.snapshot, request.context, isSuperSubject)
					if (!this.bindingFresh(binding)) throw RETRY
					return this.createAccess(stamp.policyRevision, binding)
				}),
			request.signal,
		)
	}

	private cachedAccess(
		snapshot: PolicySnapshot,
		subjectKey: string,
		context: ContextValues,
		isSuperSubject: boolean,
	): AccessView | undefined {
		const hot = this.selectHot(snapshot, subjectKey, context, isSuperSubject)
		if (!hot) return undefined
		const binding = bindPolicy(hot)
		return this.bindingFresh(binding) ? this.createAccess(snapshot.revision, binding) : undefined
	}

	private bindingFresh(binding: BoundPolicy): boolean {
		return binding.expiresAt === Infinity || this.clock() < binding.expiresAt
	}

	private createAccess(policyRevision: number, binding: BoundPolicy): AccessView {
		return new AccessView(
			binding,
			this.catalog,
			policyRevision,
			this.#publication,
			this.clock,
			this.enforce,
		)
	}

	async mutate<T extends PermissionEditReceipt>(
		expectedRevision: number | undefined,
		write: (snapshot: PolicySnapshot) => Promise<WriteResult<T>>,
		signal?: AbortSignal,
	): Promise<PermissionEditResult<T>> {
		signal?.throwIfAborted()
		this.current()
		if (this.#pendingWrites >= MAX_PENDING_WRITES)
			throw new PermissionEngineError({
				reason: 'overloaded',
				message: 'Permissions write queue is full',
			})
		this.#pendingWrites++
		let started = false
		let released = false
		const release = () => {
			if (released) return
			released = true
			this.#pendingWrites--
		}
		const pending = this.#writes.then(async () => {
			if (signal?.aborted) {
				release()
				throw signal.reason
			}
			started = true
			try {
				const snapshot = this.current()
				if (expectedRevision !== undefined && expectedRevision !== snapshot.revision)
					return conflict(snapshot.revision)
				const fence = Promise.withResolvers<void>()
				this.#fence = fence
				this.#writeSeq++
				try {
					const result = await write(snapshot)
					if (this.#active && result.receipt.policyRevision !== snapshot.revision) {
						this.#cache.invalidate(result.affected, result.changedRoles)
						this.#publication.revision++
						this.#view = {
							...(result.roleState ?? snapshot),
							revision: result.receipt.policyRevision,
						}
					}
					return Result.ok(result.receipt)
				} catch (error) {
					if (error instanceof InvalidPolicy) return invalidPolicyResult(error)
					if (error instanceof StorageRevisionConflict) {
						this.recover()
						return conflict(error.currentRevision)
					}
					if (error instanceof StorageCommitUnknown) {
						this.recover(error)
						return Result.err({
							code: 'commit_unknown',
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
			} finally {
				release()
			}
		})
		this.#writes = pending.then(
			(): undefined => undefined,
			(): undefined => undefined,
		)
		if (!signal) return await pending
		// Cancel promptly while waiting in the queue; once the DB batch starts, return its real receipt.
		return await new Promise<PermissionEditResult<T>>((resolve, reject) => {
			const onAbort = () => {
				if (started) return
				cleanup()
				reject(signal.reason)
			}
			const cleanup = () => {
				signal.removeEventListener('abort', onAbort)
			}
			signal.addEventListener('abort', onAbort, { once: true })
			void (async () => {
				try {
					const value = await pending
					cleanup()
					resolve(value)
				} catch (error) {
					cleanup()
					reject(error)
				}
			})()
		})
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
				const value = await waitFor(read(stamp), { signal })
				this.verify(stamp)
				return value
			} catch (error) {
				if (error !== RETRY) throw error
			}
		}
		throw new PermissionEngineError({
			reason: 'policy_busy',
			message: 'Permissions policy changed repeatedly during the read',
		})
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
		subjectKey: string,
		context: ContextValues,
		isSuperSubject: boolean,
	): BindingInput | undefined {
		const subject = this.#cache.get(subjectKey)
		const base = this.#cachedRole(BASE_ROLE_ID)
		if (!subject || !base || 'oversized' in subject) return undefined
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
			if (!index) return undefined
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
			stamp.snapshot.roleAncestors,
		)
		this.verify(stamp)
		const missing: { owner: StoredOwner; index: number }[] = []
		const indexes: OwnerIndex[] = []
		for (const [index, entry] of loaded.entries()) {
			if ('oversized' in entry) missing.push({ owner: owners[index]!, index })
			else indexes[index] = entry
		}
		if (missing.length > 0) {
			const context = request.event.toScopes()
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
						indexes[index] = compileOwner(
							grants,
							memberships,
							this.catalog,
							this.clock(),
							stamp.snapshot.roleAncestors,
						)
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
			catalogRevision: this.catalog.refresh().catalogRevision,
			writeSeq: this.#writeSeq,
		}
	}

	private verify(stamp: ReadStamp): void {
		if (!this.#view) throw notReady()
		if (
			this.#view !== stamp.snapshot ||
			this.catalog.refresh().catalogRevision !== stamp.catalogRevision ||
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
		code: 'revision_conflict',
		currentRevision,
		message: 'Permissions policy has changed',
	} as const)
}

export function invalidPolicyResult(error: InvalidPolicy) {
	return Result.err({
		code: 'invalid_policy',
		field: error.field,
		message: error.message,
	} as const)
}
