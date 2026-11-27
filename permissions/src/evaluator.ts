import type { Context } from '@pluxel/core'
import type { ActionSlot, PermissionCatalog } from './catalog.ts'
import { visitMasks, type OwnerIndex } from './compiler.ts'
import {
	maskOffset,
	readMaskAllow,
	readMaskDeny,
	visitMaskWords,
	type CompactMask,
} from './compact-mask.ts'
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
import type { ScopeValue } from './scope.ts'

interface Source {
	readonly mask: CompactMask
	readonly expiresAt: number
}

export interface SourceTier {
	readonly sources: readonly Source[]
}

export interface BoundPolicy {
	readonly tiers: readonly SourceTier[]
	readonly roles: readonly ActiveRole[]
	readonly maxRank: number | null
	readonly isSuperSubject: boolean
	readonly expiresAt: number
}

export interface BindingInput {
	readonly subject: OwnerIndex
	readonly roleIndexes: ReadonlyMap<number, OwnerIndex>
	readonly roles: ReadonlyMap<number, PermissionRole>
	readonly memberships: ReadonlyMap<number, number>
	readonly context: ReadonlyMap<number, ScopeValue>
	readonly now: number
	readonly isSuperSubject: boolean
}

export function bindPolicy(input: BindingInput): BoundPolicy {
	const { subject, roleIndexes, roles, memberships, context, now, isSuperSubject } = input
	let expiresAt = Infinity
	let maxRank: number | null = null
	const activeRoles: ActiveRole[] = []
	const tiers: SourceTier[] = []
	const direct: Source[] = []
	function collect(sources: Source[], index: OwnerIndex, membershipExpiry: number) {
		visitMasks(index, context, now, (mask, grantExpiry) => {
			const until = Math.min(membershipExpiry, grantExpiry)
			expiresAt = Math.min(expiresAt, until)
			sources.push({ mask, expiresAt: until })
		})
	}
	collect(direct, subject, Infinity)
	if (direct.length > 0) tiers.push({ sources: direct })

	const byRank = new Map<number, Source[]>()
	for (const [id, until] of memberships) {
		const role = roles.get(id)
		const index = roleIndexes.get(id)
		if (!role || !index) throw new Error('Permissions snapshot is missing an active role')
		activeRoles.push(
			Object.freeze({ roleId: id, rank: role.rank, expiresAt: until, isBase: false }),
		)
		expiresAt = Math.min(expiresAt, until)
		if (role.rank !== null) maxRank = Math.max(maxRank ?? 0, role.rank)
		const level = role.rank ?? 0
		let sources = byRank.get(level)
		if (!sources) byRank.set(level, (sources = []))
		collect(sources, index, until)
	}
	activeRoles.sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0) || a.roleId - b.roleId)
	for (const level of [...byRank.keys()].sort((a, b) => b - a)) {
		const sources = byRank.get(level)!
		if (sources.length > 0) tiers.push({ sources })
	}

	const base = roleIndexes.get(BASE_ROLE_ID)
	if (!base) throw new Error('Permissions snapshot is missing its base role index')
	const baseSources: Source[] = []
	collect(baseSources, base, Infinity)
	if (baseSources.length > 0) tiers.push({ sources: baseSources })
	activeRoles.push(
		Object.freeze({ roleId: BASE_ROLE_ID, rank: null, expiresAt: Infinity, isBase: true }),
	)
	return { tiers, roles: Object.freeze(activeRoles), maxRank, isSuperSubject, expiresAt }
}

export function directCan(input: BindingInput, action: ActionSlot): boolean {
	if (input.isSuperSubject) return true
	const { subject, roleIndexes, roles, memberships, context, now } = input
	const { word, bit } = action
	let allowed = false
	const visit = (mask: CompactMask) => {
		const data = mask.data
		if (!data) {
			if (mask.word0 !== word) return false
			if ((mask.deny0 & bit) !== 0) return true
			if ((mask.allow0 & bit) !== 0) allowed = true
			return false
		}
		const offset = maskOffset(mask, data, word)
		if (offset < 0) return false
		if ((data[offset + 1]! & bit) !== 0) return true
		if ((data[offset]! & bit) !== 0) allowed = true
		return false
	}

	if (visitMasks(subject, context, now, visit)) return false
	if (allowed) return true
	const ranked = [...memberships.keys()].map((id) => ({ id, rank: roles.get(id)!.rank ?? 0 }))
	ranked.sort((a, b) => b.rank - a.rank)
	let level = ranked[0]?.rank
	for (const { id, rank } of ranked) {
		if (rank !== level) {
			if (allowed) return true
			level = rank
		}
		if (visitMasks(roleIndexes.get(id)!, context, now, visit)) return false
	}
	if (allowed) return true
	return (
		!visitMasks(roleIndexes.get(BASE_ROLE_ID)!, context, now, visit) &&
		(allowed || action.defaultAllow)
	)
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
	for (const { sources } of tiers) {
		let allowed = false
		let deniedUntil = -Infinity
		for (const { mask, expiresAt } of sources) {
			if ((readMaskDeny(mask, word) & bit) !== 0) {
				if (expiresAt === Infinity) return RULE_DENY
				deniedUntil = Math.max(deniedUntil, expiresAt)
			} else if ((readMaskAllow(mask, word) & bit) !== 0) allowed = true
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
		const { sources } = tiers[tier]!
		let tierAllow = 0
		let tierDeny = 0
		for (let i = 0; i < sources.length; i++) {
			const { mask } = sources[i]!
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
	for (const { sources } of tiers) {
		for (const { mask } of sources) visitMaskWords(mask, visit)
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

export interface AccessVersion {
	readonly policyRevision: number
	readonly catalogRevision: number
	readonly publication: { readonly revision: number }
	readonly revisionAtBinding: number
}

interface ViewState {
	readonly subjectKey: string
	readonly binding: BoundPolicy
	readonly catalog: PermissionCatalog
	readonly owner: Context | undefined
	readonly version: AccessVersion
	readonly clock: () => number
}

function viewIsFresh({ clock, binding, version }: ViewState): boolean {
	return (
		version.publication.revision === version.revisionAtBinding &&
		(binding.expiresAt === Infinity || clock() < binding.expiresAt)
	)
}

export class AccessView implements PermissionAccess {
	readonly #state: ViewState
	// The two word IDs are validity markers, so zero is a cacheable value.
	#word0 = -1
	#value0 = 0
	#word1 = -1
	#value1 = 0

	constructor(state: ViewState) {
		this.#state = state
	}

	get subjectKey() {
		return this.#state.subjectKey
	}
	get policyRevision() {
		return this.#state.version.policyRevision
	}
	get catalogRevision() {
		return this.#state.version.catalogRevision
	}
	get expiresAt() {
		return this.#state.binding.expiresAt
	}
	get isFresh(): boolean {
		return viewIsFresh(this.#state)
	}

	#assertFresh(): void {
		if (!this.isFresh) throw new PermissionEngineError('STALE_VIEW', 'Permissions view is stale')
	}

	#registration(handle: PermissionHandle) {
		return this.#state.catalog.registration(handle, this.#state.owner)
	}

	#resolve(word: number) {
		return resolveWord(
			this.#state.binding.tiers,
			word,
			this.#state.catalog.defaultAllowWords[word] ?? 0,
		)
	}

	can(handle: PermissionHandle): boolean {
		const { catalog, owner, binding } = this.#state
		const registration = catalog.registration(handle, owner)
		if (!viewIsFresh(this.#state))
			throw new PermissionEngineError('STALE_VIEW', 'Permissions view is stale')
		if (!registration.active) return false
		if (binding.isSuperSubject) return true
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
		const registration = this.#registration(handle)
		this.#assertFresh()
		if (!registration.active) return UNDECLARED
		if (this.#state.binding.isSuperSubject) return SUPER_SUBJECT
		return decide(this.#state.binding.tiers, registration.action)
	}

	#testBatch(handle: PermissionHandle, words: Map<number, number>): boolean {
		const registration = this.#registration(handle)
		if (!registration.active) return false
		if (this.#state.binding.isSuperSubject) return true
		const { word, bit } = registration.action
		let value = words.get(word)
		if (value === undefined) {
			value = this.#resolve(word)
			words.set(word, value)
		}
		return (value & bit) !== 0
	}

	checkMany(handles: readonly PermissionHandle[]): readonly boolean[] {
		this.#assertFresh()
		const words = new Map<number, number>()
		return Array.from(handles, (handle) => this.#testBatch(handle, words))
	}

	filterAllowed<T>(items: readonly T[], permissionOf: (item: T) => PermissionHandle): T[] {
		this.#assertFresh()
		const words = new Map<number, number>()
		return items.filter((item) => {
			const handle = permissionOf(item)
			this.#assertFresh()
			return this.#testBatch(handle, words)
		})
	}

	roles(): readonly ActiveRole[] {
		this.#assertFresh()
		return this.#state.binding.roles
	}

	hasRole(id: number): boolean {
		this.#assertFresh()
		roleId(id)
		return this.#state.binding.roles.some((role) => role.roleId === id)
	}

	maxRank(): number | null {
		this.#assertFresh()
		return this.#state.binding.maxRank
	}

	outranks(target: PermissionAccess | { readonly rank: number | null }): boolean {
		this.#assertFresh()
		let targetRank: number | null
		if (target instanceof AccessView) {
			if (target.#state.catalog !== this.#state.catalog)
				throw new TypeError('Permissions views must belong to the same node and generation')
			target.#assertFresh()
			if (target.#state.binding.isSuperSubject) return false
			targetRank = target.#state.binding.maxRank
		} else {
			fields(target, ' rank ', 'rank target')
			targetRank = validateRank('rank' in target ? target.rank : undefined)
		}
		const actual = this.#state.binding.maxRank
		return (
			this.#state.binding.isSuperSubject ||
			(actual !== null && (targetRank === null || actual > targetRank))
		)
	}
}
