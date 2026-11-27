import type { Context } from '@pluxel/core'
import type { ActionSlot, PermissionCatalog } from './catalog.ts'
import {
	visitConditionalMasks,
	type OwnerIndex,
	type RoleMembership,
	type SourceTier,
} from './compiler.ts'
import { EMPTY_MASK, maskOffset, visitMaskWords, type CompactMask } from './compact-mask.ts'
import {
	BASE_ROLE_ID,
	PermissionEngineError,
	type ActiveRole,
	type PermissionAccess,
	type PermissionDecision,
	type PermissionHandle,
	type PermissionRole,
} from './contracts.ts'
import { fields, rank as validateRank, roleId } from './input.ts'
import type { ContextValues } from './scope.ts'

export interface SelectedRole {
	readonly role: PermissionRole
	readonly index: OwnerIndex
	readonly expiresAt: number
}

function compareRoles(a: SelectedRole, b: SelectedRole): number {
	return (b.role.rank ?? 0) - (a.role.rank ?? 0) || a.role.roleId - b.role.roleId
}

export function sortRoles(roles: SelectedRole[]): void {
	if (roles.length > 8) {
		roles.sort(compareRoles)
		return
	}
	for (let index = 1; index < roles.length; index++) {
		const role = roles[index]!
		let offset = index
		while (offset > 0 && compareRoles(role, roles[offset - 1]!) < 0) {
			roles[offset] = roles[offset - 1]!
			offset--
		}
		roles[offset] = role
	}
}

export interface BoundPolicy {
	readonly tiers: readonly SourceTier[]
	readonly explicitRoles: readonly ActiveRole[]
	readonly maxRank: number | null
	readonly isSuperSubject: boolean
	readonly expiresAt: number
}

export interface BindingInput {
	readonly subject: OwnerIndex
	readonly base: OwnerIndex
	/** Explicit roles in descending decision order. */
	readonly roles: readonly SelectedRole[]
	readonly context: ContextValues
	readonly now: number
	readonly isSuperSubject: boolean
}

const BASE_ONLY_ROLES: readonly ActiveRole[] = Object.freeze([
	Object.freeze({ roleId: BASE_ROLE_ID, rank: null, expiresAt: Infinity, isBase: true }),
])
const NO_EXPLICIT_ROLES: readonly ActiveRole[] = []

class TierBuilder implements SourceTier {
	readonly masks: CompactMask[] = []
	expiries: number[] | null = null
	expiresAt = Infinity

	private add(mask: CompactMask, until: number): void {
		if (until !== Infinity) {
			this.expiries ??= Array<number>(this.masks.length).fill(Infinity)
			this.expiresAt = Math.min(this.expiresAt, until)
		}
		this.expiries?.push(until)
		this.masks.push(mask)
	}

	collect(index: OwnerIndex, context: ContextValues, now: number, membershipExpiry: number): void {
		if (index.global !== EMPTY_MASK) this.add(index.global, membershipExpiry)
		if (index.hasConditional) {
			visitConditionalMasks(index, context, now, (mask, expiry) => {
				this.add(mask, Math.min(membershipExpiry, expiry))
			})
		}
	}
}

function ownerTiers(index: OwnerIndex, context: ContextValues, now: number): readonly SourceTier[] {
	if (!index.hasConditional || (context.size === 0 && index.unscopedTimed.length === 0))
		return index.globalTiers
	const tier = new TierBuilder()
	tier.collect(index, context, now, Infinity)
	return tier.masks.length === 0 ? index.globalTiers : [tier]
}

export function bindPolicy(input: BindingInput): BoundPolicy {
	const { subject, base, roles, context, now, isSuperSubject } = input
	const subjectTiers = ownerTiers(subject, context, now)
	const baseTiers = ownerTiers(base, context, now)
	let expiresAt = Math.min(
		subjectTiers[0]?.expiresAt ?? Infinity,
		baseTiers[0]?.expiresAt ?? Infinity,
	)
	if (roles.length === 0) {
		const tiers =
			subjectTiers.length === 0
				? baseTiers
				: baseTiers.length === 0
					? subjectTiers
					: [subjectTiers[0]!, baseTiers[0]!]
		return { tiers, explicitRoles: NO_EXPLICIT_ROLES, expiresAt, maxRank: null, isSuperSubject }
	}

	const tiers = subjectTiers.slice()
	const explicitRoles: ActiveRole[] = []
	let maxRank: number | null = null
	let tier = new TierBuilder()
	let level = roles[0]!.role.rank ?? 0
	for (const { role, index, expiresAt: until } of roles) {
		const { roleId: id, rank } = role
		if ((rank ?? 0) !== level) {
			if (tier.masks.length > 0) tiers.push(tier)
			tier = new TierBuilder()
			level = rank ?? 0
		}
		explicitRoles.push({ roleId: id, rank, expiresAt: until, isBase: false })
		if (rank !== null && maxRank === null) maxRank = rank
		tier.collect(index, context, now, until)
		expiresAt = Math.min(expiresAt, until, tier.expiresAt)
	}
	if (tier.masks.length > 0) tiers.push(tier)
	if (baseTiers.length > 0) tiers.push(baseTiers[0]!)
	return { tiers, explicitRoles, expiresAt, maxRank, isSuperSubject }
}

/** -1 denies, 0 leaves the bit unset, and 1 allows. */
function maskEffect(mask: CompactMask, word: number, bit: number): -1 | 0 | 1 {
	const data = mask.data
	if (!data) {
		if (mask.word0 !== word) return 0
		if ((mask.deny0 & bit) !== 0) return -1
		return (mask.allow0 & bit) !== 0 ? 1 : 0
	}
	const offset = maskOffset(mask, data, word)
	if (offset < 0) return 0
	if ((data[offset + 1]! & bit) !== 0) return -1
	return (data[offset]! & bit) !== 0 ? 1 : 0
}

function ownerEffect(
	index: OwnerIndex,
	context: ContextValues,
	now: number,
	word: number,
	bit: number,
): -1 | 0 | 1 {
	const global = maskEffect(index.global, word, bit)
	if (global === -1 || !index.hasConditional) return global

	let allowed = global === 1
	const denied = visitConditionalMasks(index, context, now, (mask) => {
		const effect = maskEffect(mask, word, bit)
		if (effect === 1) allowed = true
		return effect === -1
	})
	return denied ? -1 : allowed ? 1 : 0
}

interface DirectInput {
	readonly subject: OwnerIndex
	readonly base: OwnerIndex
	readonly memberships: readonly RoleMembership[]
	readonly roles: ReadonlyMap<number, PermissionRole>
	readonly getIndex: (roleId: number, offset: number) => OwnerIndex | undefined
	readonly context: ContextValues
	readonly now: number
	readonly clock: () => number
}

/** Finds the highest responding rank while checking that every active role is available. */
export function directCan(input: DirectInput, action: ActionSlot): boolean | undefined {
	const { subject, base, memberships, roles, context, getIndex } = input
	const { word, bit } = action
	let now = input.now
	const direct = ownerEffect(subject, context, now, word, bit)

	let bestRank = -1
	let winner = 0
	for (let offset = 0; offset < memberships.length; offset++) {
		const { roleId: id, expiresAt } = memberships[offset]!
		if (now >= expiresAt) continue
		const index = getIndex(id, offset)
		if (!index) return undefined
		if (direct !== 0) continue
		const role = roles.get(id)
		if (!role) throw new Error('Permissions snapshot is missing an active role')
		const rank = role.rank ?? 0
		if (rank < bestRank || (rank === bestRank && winner === -1)) continue

		if (now === -Infinity && index.hasTimed) now = input.clock()
		const effect = ownerEffect(index, context, now, word, bit)
		if (effect !== 0) {
			bestRank = rank
			winner = effect
		}
	}
	if (direct !== 0) return direct === 1
	if (winner !== 0) return winner === 1
	const baseEffect = ownerEffect(base, context, now, word, bit)
	return baseEffect === 0 ? action.defaultAllow : baseEffect === 1
}

const UNDECLARED = Object.freeze({
	allowed: false,
	reason: 'undeclared',
}) satisfies PermissionDecision
const SUPER_SUBJECT = Object.freeze({
	allowed: true,
	reason: 'super-subject',
}) satisfies PermissionDecision
const RULE_ALLOW = Object.freeze({ allowed: true, reason: 'rule' }) satisfies PermissionDecision
const DEFAULT_ALLOW = Object.freeze({
	allowed: true,
	reason: 'default',
}) satisfies PermissionDecision
const DEFAULT_DENY = Object.freeze({
	allowed: false,
	reason: 'default-deny',
}) satisfies PermissionDecision
const RULE_DENY = Object.freeze({
	allowed: false,
	reason: 'explicit-deny',
}) satisfies PermissionDecision

export function decide(tiers: readonly SourceTier[], action: ActionSlot): PermissionDecision {
	const { word, bit } = action
	for (const { masks, expiries } of tiers) {
		let allowed = false
		let deniedUntil = -Infinity
		for (let index = 0; index < masks.length; index++) {
			const effect = maskEffect(masks[index]!, word, bit)
			if (effect === -1) {
				const expiresAt = expiries?.[index] ?? Infinity
				if (expiresAt === Infinity) return RULE_DENY
				deniedUntil = Math.max(deniedUntil, expiresAt)
			} else if (effect === 1) allowed = true
		}
		if (deniedUntil !== -Infinity) return { ...RULE_DENY, until: deniedUntil }
		if (allowed) return RULE_ALLOW
	}
	return action.defaultAllow ? DEFAULT_ALLOW : DEFAULT_DENY
}

export function resolveWord(tiers: readonly SourceTier[], word: number, defaults: number): number {
	let decided = 0
	let allowed = 0
	for (let tier = 0; tier < tiers.length; tier++) {
		const { masks } = tiers[tier]!
		let tierAllow = 0
		let tierDeny = 0
		for (let i = 0; i < masks.length; i++) {
			const mask = masks[i]!
			const data = mask.data
			if (!data) {
				if (mask.word0 === word) {
					tierAllow |= mask.allow0
					tierDeny |= mask.deny0
				}
			} else {
				const offset = maskOffset(mask, data, word)
				if (offset >= 0) {
					tierAllow |= data[offset]!
					tierDeny |= data[offset + 1]!
				}
			}
		}
		allowed |= tierAllow & ~tierDeny & ~decided
		decided |= tierAllow | tierDeny
		if (decided === -1) return allowed >>> 0
	}
	return (allowed | (defaults & ~decided)) >>> 0
}

export function effectiveWords(tiers: readonly SourceTier[], defaults: Uint32Array): Uint32Array {
	const result = new Uint32Array(defaults.length)
	const decided = new Uint32Array(defaults.length)
	const allows = new Uint32Array(defaults.length)
	const denies = new Uint32Array(defaults.length)
	const touched: number[] = []
	const visit = (word: number, allow: number, deny: number) => {
		if ((allow | deny) === 0 || decided[word] === 0xffff_ffff) return
		if ((allows[word]! | denies[word]!) === 0) touched.push(word)
		allows[word] = allows[word]! | allow
		denies[word] = denies[word]! | deny
	}
	for (const { masks } of tiers) {
		for (const mask of masks) visitMaskWords(mask, visit)
		for (const word of touched) {
			result[word] = result[word]! | (allows[word]! & ~denies[word]! & ~decided[word]!)
			decided[word] = decided[word]! | allows[word]! | denies[word]!
			allows[word] = 0
			denies[word] = 0
		}
		touched.length = 0
	}
	for (let word = 0; word < result.length; word++) {
		result[word] = result[word]! | (defaults[word]! & ~decided[word]!)
	}
	return result
}

interface ViewInput {
	readonly subjectKey: string
	readonly binding: BoundPolicy
	readonly catalog: PermissionCatalog
	readonly owner: Context | undefined
	readonly policyRevision: number
	readonly publication: { readonly revision: number }
	readonly clock: () => number
}

export class AccessView implements PermissionAccess {
	readonly #subjectKey: string
	readonly #policyRevision: number
	readonly #catalogRevision: number
	readonly #catalog: PermissionCatalog
	readonly #owner: Context | undefined
	readonly #publication: ViewInput['publication']
	readonly #revisionAtBinding: number
	readonly #clock: () => number
	readonly #tiers: readonly SourceTier[]
	readonly #defaults: Uint32Array
	readonly #expiresAt: number
	readonly #isSuperSubject: boolean
	readonly #maxRank: number | null
	readonly #explicitRoles: readonly ActiveRole[]
	#publicRoles: readonly ActiveRole[] | undefined
	// Word IDs are validity markers, so zero is a cacheable value.
	#word0 = -1
	#value0 = 0
	#word1 = -1
	#value1 = 0

	constructor({
		subjectKey,
		binding,
		catalog,
		owner,
		policyRevision,
		publication,
		clock,
	}: ViewInput) {
		this.#subjectKey = subjectKey
		this.#policyRevision = policyRevision
		this.#catalogRevision = catalog.revision
		this.#catalog = catalog
		this.#owner = owner
		this.#publication = publication
		this.#revisionAtBinding = publication.revision
		this.#clock = clock
		this.#tiers = binding.tiers
		this.#defaults = catalog.defaultAllowWords
		this.#expiresAt = binding.expiresAt
		this.#isSuperSubject = binding.isSuperSubject
		this.#maxRank = binding.maxRank
		this.#explicitRoles = binding.explicitRoles
	}

	get subjectKey() {
		return this.#subjectKey
	}
	get policyRevision() {
		return this.#policyRevision
	}
	get catalogRevision() {
		return this.#catalogRevision
	}
	get expiresAt() {
		return this.#expiresAt
	}
	get isFresh(): boolean {
		return (
			this.#publication.revision === this.#revisionAtBinding &&
			(this.#expiresAt === Infinity || this.#clock() < this.#expiresAt)
		)
	}

	#assertFresh(): void {
		if (!this.isFresh) throw new PermissionEngineError('STALE_VIEW', 'Permissions view is stale')
	}

	#resolve(word: number): number {
		return resolveWord(this.#tiers, word, this.#defaults[word] ?? 0)
	}

	can(handle: PermissionHandle): boolean {
		const registration = this.#catalog.registration(handle, this.#owner)
		this.#assertFresh()
		if (!registration.active) return false
		if (this.#isSuperSubject) return true
		const { word, bit } = registration.action
		if (word === this.#word0) return (this.#value0 & bit) !== 0
		if (word === this.#word1) return (this.#value1 & bit) !== 0
		const value = this.#resolve(word)
		this.#word1 = this.#word0
		this.#value1 = this.#value0
		this.#word0 = word
		this.#value0 = value
		return (value & bit) !== 0
	}

	canAll(handles: readonly PermissionHandle[]): boolean {
		this.#assertFresh()
		return handles.every((handle) => this.can(handle))
	}

	canAny(handles: readonly PermissionHandle[]): boolean {
		this.#assertFresh()
		return handles.some((handle) => this.can(handle))
	}

	decide(handle: PermissionHandle): PermissionDecision {
		const registration = this.#catalog.registration(handle, this.#owner)
		this.#assertFresh()
		if (!registration.active) return UNDECLARED
		if (this.#isSuperSubject) return SUPER_SUBJECT
		return decide(this.#tiers, registration.action)
	}

	#batch(items: readonly PermissionHandle[]): boolean[]
	#batch<T>(items: readonly T[], permissionOf: (item: T) => PermissionHandle): T[]
	#batch<T>(
		items: readonly (T | PermissionHandle)[],
		permissionOf?: (item: T) => PermissionHandle,
	): (T | boolean)[] {
		this.#assertFresh()
		if (!Array.isArray(items)) throw new TypeError('Permission batch must use an array')
		const result: (T | boolean)[] = []
		const count = items.length
		let word0 = -1
		let word1 = -1
		let value0 = 0
		let value1 = 0
		let overflow: Map<number, number> | undefined
		for (let index = 0; index < count; index++) {
			if (permissionOf && !(index in items)) continue
			const item = items[index] as T
			const handle = permissionOf ? permissionOf(item) : (item as PermissionHandle)
			if (permissionOf) this.#assertFresh()
			const registration = this.#catalog.registration(handle, this.#owner)
			let allowed = false
			if (registration.active) {
				if (this.#isSuperSubject) allowed = true
				else {
					const { word, bit } = registration.action
					let value: number
					if (word === word0) value = value0
					else if (word === word1) value = value1
					else {
						const cached = overflow?.get(word)
						value =
							cached ??
							(word === this.#word0
								? this.#value0
								: word === this.#word1
									? this.#value1
									: this.#resolve(word))
						if (word0 === -1) {
							word0 = word
							value0 = value
						} else if (word1 === -1) {
							word1 = word
							value1 = value
						} else if (cached === undefined) {
							overflow ??= new Map()
							overflow.set(word, value)
						}
					}
					allowed = (value & bit) !== 0
				}
			}
			if (!permissionOf) result.push(allowed)
			else if (allowed) result.push(item)
		}
		this.#assertFresh()
		// Keep the view's locality when a batch spans more than its two slots.
		if (!overflow && word0 !== -1) {
			if (word1 !== -1) {
				this.#word1 = word1
				this.#value1 = value1
				this.#word0 = word0
				this.#value0 = value0
			} else if (word0 !== this.#word0 && word0 !== this.#word1) {
				this.#word1 = this.#word0
				this.#value1 = this.#value0
				this.#word0 = word0
				this.#value0 = value0
			}
		}
		return result
	}

	checkMany(handles: readonly PermissionHandle[]): readonly boolean[] {
		return this.#batch(handles)
	}

	filterAllowed<T>(items: readonly T[], permissionOf: (item: T) => PermissionHandle): T[] {
		if (typeof permissionOf !== 'function') throw new TypeError('permissionOf must be a function')
		return this.#batch(items, permissionOf)
	}

	roles(): readonly ActiveRole[] {
		this.#assertFresh()
		if (this.#explicitRoles.length === 0) return BASE_ONLY_ROLES
		return (this.#publicRoles ??= Object.freeze([
			...this.#explicitRoles.map((role) => Object.freeze(role)),
			BASE_ONLY_ROLES[0]!,
		]))
	}

	hasRole(id: number): boolean {
		this.#assertFresh()
		roleId(id)
		return id === BASE_ROLE_ID || this.#explicitRoles.some((role) => role.roleId === id)
	}

	maxRank(): number | null {
		this.#assertFresh()
		return this.#maxRank
	}

	outranks(target: PermissionAccess | { readonly rank: number | null }): boolean {
		this.#assertFresh()
		let targetRank: number | null
		if (target instanceof AccessView) {
			if (target.#catalog !== this.#catalog)
				throw new TypeError('Permissions views must belong to the same node and generation')
			target.#assertFresh()
			if (target.#isSuperSubject) return false
			targetRank = target.#maxRank
		} else {
			fields(target, ' rank ', 'rank target')
			targetRank = validateRank('rank' in target ? target.rank : undefined)
		}
		const actual = this.#maxRank
		return this.#isSuperSubject || (actual !== null && (targetRank === null || actual > targetRank))
	}
}
