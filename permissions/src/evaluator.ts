import { PermissionEngineError, type PermissionEngine } from '@pluxel/services/permissions'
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
	type ActiveRole,
	type PermissionRole,
	type PermissionSubjectRoleSummary,
} from './contracts.ts'
import type { ContextValues } from './scope.ts'

export interface SelectedRole {
	readonly role: PermissionRole
	readonly expiresAt: number
	readonly source: number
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
	readonly explicitRoles: readonly SelectedRole[]
	readonly maxRank: number | null
	readonly isSuperSubject: boolean
	readonly expiresAt: number
}

export interface BindingInput {
	readonly subject: OwnerIndex
	readonly base: OwnerIndex
	/** Explicit roles in descending decision order. */
	readonly roles: readonly SelectedRole[]
	readonly roleIndexes: readonly OwnerIndex[]
	readonly context: ContextValues
	readonly now: number
	readonly isSuperSubject: boolean
}

const BASE_ONLY_ROLES: readonly ActiveRole[] = Object.freeze([
	Object.freeze({ roleId: BASE_ROLE_ID, rank: null, expiresAt: null, isBase: true }),
])
const MAX_CACHED_ANSWERS = 32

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
	const { subject, base, roles, roleIndexes, context, now, isSuperSubject } = input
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
		return { tiers, explicitRoles: roles, expiresAt, maxRank: null, isSuperSubject }
	}

	const tiers = subjectTiers.slice()
	const maxRank = roles[0]!.role.rank ?? (roles.some(({ role }) => role.rank !== null) ? 0 : null)
	for (let first = 0; first < roles.length;) {
		const selected = roles[first]!
		const level = selected.role.rank ?? 0
		let next = first + 1
		while (next < roles.length && (roles[next]!.role.rank ?? 0) === level) next++
		const index = roleIndexes[selected.source]!
		if (next === first + 1 && selected.expiresAt === Infinity && !index.hasConditional) {
			const tier = index.globalTiers[0]
			if (tier) tiers.push(tier)
		} else {
			const tier = new TierBuilder()
			for (let offset = first; offset < next; offset++) {
				const { source, expiresAt: until } = roles[offset]!
				tier.collect(roleIndexes[source]!, context, now, until)
				expiresAt = Math.min(expiresAt, until)
			}
			if (tier.masks.length > 0) tiers.push(tier)
			expiresAt = Math.min(expiresAt, tier.expiresAt)
		}
		first = next
	}
	if (baseTiers.length > 0) tiers.push(baseTiers[0]!)
	return { tiers, explicitRoles: roles, expiresAt, maxRank, isSuperSubject }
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

export function ownerEffect(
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

/** Returns undefined when a missing role index could change the decision. */
export function canFromRoles(
	action: ActionSlot,
	context: ContextValues,
	now: number,
	memberships: readonly RoleMembership[],
	roles: ReadonlyMap<number, PermissionRole>,
	getIndex: (roleId: number, offset: number) => OwnerIndex | undefined,
	clock: () => number,
): boolean | undefined {
	const { word, bit } = action
	let bestRank = -1
	let highestMissingRank = -1
	let winner = 0
	for (let offset = 0; offset < memberships.length; offset++) {
		const { roleId: id, expiresAt } = memberships[offset]!
		if (now >= expiresAt) continue
		const role = roles.get(id)
		if (!role) throw new Error('Permissions snapshot is missing an active role')
		const rank = role.rank ?? 0
		if (rank < bestRank || (rank === bestRank && winner === -1)) continue

		const index = getIndex(id, offset)
		if (!index) {
			highestMissingRank = Math.max(highestMissingRank, rank)
			continue
		}
		if (now === -Infinity && index.hasTimed) now = clock()
		const effect = ownerEffect(index, context, now, word, bit)
		if (effect !== 0) {
			bestRank = rank
			winner = effect
		}
	}
	if (highestMissingRank > bestRank || (highestMissingRank === bestRank && winner === 1))
		return undefined
	if (winner !== 0) return winner === 1
	const base = getIndex(BASE_ROLE_ID, memberships.length)
	if (!base) return undefined
	if (now === -Infinity && base.hasTimed) now = clock()
	const baseEffect = ownerEffect(base, context, now, word, bit)
	return baseEffect === 0 ? action.defaultAllow : baseEffect === 1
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
	if (tiers.length === 0) return defaults.slice()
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

export class AccessView implements PermissionEngine.View {
	readonly policyRevision: number
	readonly catalogRevision: number
	readonly expiresAt: number | null
	readonly #catalog: PermissionCatalog
	readonly #slots: ReadonlyMap<PermissionEngine.Action, ActionSlot>
	readonly #publication: { readonly revision: number }
	readonly #revisionAtBinding: number
	readonly #clock: () => number
	readonly #tiers: readonly SourceTier[]
	readonly #defaults: Uint32Array
	readonly #isSuperSubject: boolean
	readonly #allowAll: boolean
	readonly #maxRank: number | null
	readonly #explicitRoles: readonly SelectedRole[]
	// Word IDs are validity markers, so zero is a cacheable value.
	#word0 = -1
	#value0 = 0
	#word1 = -1
	#value1 = 0
	#overflow: Map<number, number> | undefined
	#checks = 0
	#answers: Map<PermissionEngine.Action, boolean> | undefined

	constructor(
		binding: BoundPolicy,
		catalog: PermissionCatalog,
		policyRevision: number,
		publication: { readonly revision: number },
		clock: () => number,
		enforce: boolean,
	) {
		this.policyRevision = policyRevision
		this.catalogRevision = catalog.revision
		this.#catalog = catalog
		this.#slots = catalog.slots
		this.#publication = publication
		this.#revisionAtBinding = publication.revision
		this.#clock = clock
		this.#tiers = binding.tiers
		this.#defaults = catalog.defaultAllowWords
		this.expiresAt = binding.expiresAt === Infinity ? null : binding.expiresAt
		this.#isSuperSubject = binding.isSuperSubject
		this.#allowAll = !enforce || binding.isSuperSubject
		this.#maxRank = binding.maxRank
		this.#explicitRoles = binding.explicitRoles
	}

	get isFresh(): boolean {
		return this.#publication.revision === this.#revisionAtBinding
	}

	#currentForInspection(deadline: number, target?: AccessView): boolean {
		if (!this.isFresh || !this.#catalog.isCurrent) return false
		if (
			target &&
			(this.#publication !== target.#publication ||
				this.#revisionAtBinding !== target.#revisionAtBinding)
		)
			return false
		return deadline === Infinity || this.#clock() < deadline
	}

	can(action: PermissionEngine.Action): boolean {
		return this.#answers?.get(action) ?? this.canUncached(action)
	}

	private canUncached(action: PermissionEngine.Action): boolean {
		const slot = this.#slots.get(action)
		if (!slot) return false
		if (this.#allowAll) return true
		const allowed =
			this.#tiers.length === 0 ? slot.defaultAllow : (this.wordBits(slot.word) & slot.bit) !== 0

		// Let short-lived views use the word cache without allocating a map for one batch.
		const answers = this.#answers
		if (answers) {
			if (answers.size < MAX_CACHED_ANSWERS) answers.set(action, allowed)
		} else if (++this.#checks > MAX_CACHED_ANSWERS) {
			this.#answers = new Map()
			this.#answers.set(action, allowed)
		}
		return allowed
	}

	private wordBits(word: number): number {
		if (word === this.#word0) return this.#value0
		if (word === this.#word1) return this.#value1
		const cached = this.#overflow?.get(word)
		if (cached !== undefined) return cached
		const value = resolveWord(this.#tiers, word, this.#defaults[word] ?? 0)
		if (this.#word1 !== -1) {
			const overflow = (this.#overflow ??= new Map())
			// Keep batches that span several words cheap without retaining the entire policy.
			if (overflow.size < 8) overflow.set(this.#word1, this.#value1)
		}
		this.#word1 = this.#word0
		this.#value1 = this.#value0
		this.#word0 = word
		this.#value0 = value
		return value
	}

	assertCurrentForInspection(): void {
		if (!this.#currentForInspection(this.expiresAt ?? Infinity))
			throw new PermissionEngineError('STALE_VIEW', 'Permissions view is stale')
	}

	/** The true policy bitmap for management projection, independently of preview. */
	allowedWords(): Uint32Array | undefined {
		this.assertCurrentForInspection()
		return this.#isSuperSubject ? undefined : effectiveWords(this.#tiers, this.#defaults)
	}

	/** A stale binding asks the caller to rebind both subjects against the current publication. */
	roleSummary(
		target?: AccessView | { readonly rank: number | null },
	): PermissionSubjectRoleSummary | undefined {
		const peer = target instanceof AccessView ? target : undefined
		const deadline = Math.min(this.expiresAt ?? Infinity, peer?.expiresAt ?? Infinity)
		const summary = {
			policyRevision: this.policyRevision,
			catalogRevision: this.catalogRevision,
			maxRank: this.#maxRank,
			expiresAt: deadline === Infinity ? null : deadline,
			roles: this.#roles(),
			...(target && { outranks: this.#outranks(target) }),
		}
		return this.#currentForInspection(deadline, peer) ? summary : undefined
	}

	#roles(): readonly ActiveRole[] {
		if (this.#explicitRoles.length === 0) return BASE_ONLY_ROLES
		return Object.freeze([
			...this.#explicitRoles.map(({ role, expiresAt }) =>
				Object.freeze({
					roleId: role.roleId,
					rank: role.rank,
					expiresAt: expiresAt === Infinity ? null : expiresAt,
					isBase: false,
				}),
			),
			BASE_ONLY_ROLES[0]!,
		])
	}

	#outranks(target: AccessView | { readonly rank: number | null }): boolean {
		let targetRank: number | null
		if (target instanceof AccessView) {
			if (target.#isSuperSubject) return false
			targetRank = target.#maxRank
		} else targetRank = target.rank
		const actual = this.#maxRank
		return this.#isSuperSubject || (actual !== null && (targetRank === null || actual > targetRank))
	}
}
