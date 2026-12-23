import type { Perm } from '@pluxel/services/permissions'
import type { PermissionCatalog } from './catalog.ts'
import { addWord, compactMask, EMPTY_MASK, mergeMasks, type CompactMask } from './compact-mask.ts'
import { ALL_PERMISSIONS_DEFINITION } from './contracts.ts'
import {
	compileSelector,
	matchesScope,
	storedSelector,
	type ContextValues,
	type ScopeTerm,
} from './scope.ts'

export const MAX_OWNER_ROWS = 2_000
export const MAX_OWNER_BYTES = 2 * 1024 * 1024

export interface GrantFact {
	readonly definitionKey: string
	readonly pattern: string
	readonly effect: Perm.ActionEffect
	readonly selectorJson: string
	readonly expiresAt: number | null
}

export interface MembershipFact {
	readonly roleId: number
	readonly selectorJson: string
	readonly expiresAt: number | null
}

type IndexMap<T> = Map<number, Map<Perm.ScopeValue, T>>
type ScopePostings<T> = Readonly<Record<number, ReadonlyMap<Perm.ScopeValue, T> | undefined>>

interface Bucket<T> {
	readonly selector: readonly ScopeTerm[]
	readonly expiresAt: number
	readonly value: T
}

interface ScopeIndex<T, Exact> {
	readonly global: Exact
	readonly exact: ScopePostings<Exact> | undefined
	readonly guarded: ScopePostings<readonly Bucket<T>[]> | undefined
	readonly unscopedTimed: readonly Bucket<T>[]
	readonly hasConditional: boolean
	readonly hasTimed: boolean
}

export interface RoleMembership {
	readonly roleId: number
	readonly expiresAt: number
}

type MembershipIndex = ScopeIndex<RoleMembership, readonly RoleMembership[]>
const NO_MEMBERSHIPS: readonly RoleMembership[] = []
const NO_TERMS: readonly ScopeTerm[] = []

function mergePermanentRoles(roles: readonly RoleMembership[]): readonly RoleMembership[] {
	if (roles.length === 0) return NO_MEMBERSHIPS
	if (roles.length === 1) return roles
	return [...new Map(roles.map((role) => [role.roleId, role])).values()]
}

export interface SourceTier {
	readonly masks: readonly CompactMask[]
	readonly expiries: readonly number[] | null
	readonly expiresAt: number
}

const noTiers: readonly SourceTier[] = []

export interface OwnerIndex extends ScopeIndex<CompactMask, CompactMask> {
	readonly globalTiers: readonly SourceTier[]
	readonly memberships: MembershipIndex
	readonly hasWildcards: boolean
	readonly hasUnresolvedRules: boolean
	readonly hasUnregisteredScopes: boolean
	readonly referencedRoleIds: ReadonlySet<number>
	readonly size: number
}

function addPosting<T>(
	map: IndexMap<T[]>,
	ordinal: number,
	value: Perm.ScopeValue,
	entry: T,
): void {
	let byValue = map.get(ordinal)
	if (!byValue) map.set(ordinal, (byValue = new Map()))
	const posting = byValue.get(value)
	if (posting) posting.push(entry)
	else byValue.set(value, [entry])
}

function scopePostings<T>(map: IndexMap<T>): ScopePostings<T> | undefined {
	if (map.size === 0) return undefined
	// Numeric properties give direct lookup without reserving space through the highest ordinal.
	const postings: Record<number, ReadonlyMap<Perm.ScopeValue, T>> = Object.create(null)
	for (const [ordinal, entries] of map) postings[ordinal] = entries
	return postings
}

function frequencies<T>(buckets: readonly Bucket<T>[]): IndexMap<number> {
	const counts: IndexMap<number> = new Map()
	for (const { selector } of buckets) {
		for (const { ordinal, values } of selector) {
			let byValue = counts.get(ordinal)
			if (!byValue) counts.set(ordinal, (byValue = new Map()))
			for (const value of values) byValue.set(value, (byValue.get(value) ?? 0) + 1)
		}
	}
	return counts
}

function anchor(terms: readonly ScopeTerm[], counts: IndexMap<number>): ScopeTerm {
	let best = terms[0]!
	let score = Infinity
	for (const term of terms) {
		let maximum = 0
		const countsByValue = counts.get(term.ordinal)!
		for (const value of term.values) maximum = Math.max(maximum, countsByValue.get(value)!)
		if (
			maximum < score ||
			(maximum === score &&
				(term.values.length < best.values.length ||
					(term.values.length === best.values.length && term.ordinal < best.ordinal)))
		) {
			best = term
			score = maximum
		}
	}
	return best
}

function buildIndex<T, Exact>(
	buckets: readonly Bucket<T>[],
	merge: (values: readonly T[]) => Exact,
): ScopeIndex<T, Exact> {
	const global: T[] = []
	const exactEntries: IndexMap<T[]> = new Map()
	const exact: IndexMap<Exact> = new Map()
	const guarded: IndexMap<Bucket<T>[]> = new Map()
	const unscopedTimed: Bucket<T>[] = []
	const counts = frequencies(buckets)
	let hasTimed = false
	for (const bucket of buckets) {
		const { selector, expiresAt, value } = bucket
		if (expiresAt !== Infinity) hasTimed = true
		if (selector.length === 0) {
			if (expiresAt === Infinity) global.push(value)
			else unscopedTimed.push(bucket)
		} else if (selector.length === 1 && expiresAt === Infinity) {
			const term = selector[0]!
			for (const item of term.values) addPosting(exactEntries, term.ordinal, item, value)
		} else {
			const term = anchor(selector, counts)
			const remaining =
				selector.length === 1 ? NO_TERMS : selector.filter((candidate) => candidate !== term)
			const posting = { selector: remaining, expiresAt, value }
			for (const item of term.values) addPosting(guarded, term.ordinal, item, posting)
		}
	}
	for (const [ordinal, byValue] of exactEntries) {
		exact.set(ordinal, new Map([...byValue].map(([value, entries]) => [value, merge(entries)])))
	}
	return {
		global: merge(global),
		exact: scopePostings(exact),
		guarded: scopePostings(guarded),
		unscopedTimed,
		hasConditional: exact.size > 0 || guarded.size > 0 || unscopedTimed.length > 0,
		hasTimed,
	}
}

export function specificity(pattern: string, definitionKey?: string): number {
	if (definitionKey === ALL_PERMISSIONS_DEFINITION) return -1
	return pattern === '*' ? 0 : pattern.endsWith('.*') ? pattern.length : Infinity
}

export function expiry(value: number | null): number {
	return value ?? Infinity
}

function maskFor(grants: readonly GrantFact[], catalog: PermissionCatalog): CompactMask {
	const winners = new Map<
		number,
		{ word: number; bit: number; score: number; effect: Perm.ActionEffect }
	>()
	for (const grant of grants) {
		const score = specificity(grant.pattern, grant.definitionKey)
		for (const { ordinal, word, bit } of catalog.expand(grant.definitionKey, grant.pattern)) {
			const previous = winners.get(ordinal)
			if (
				!previous ||
				score > previous.score ||
				(score === previous.score && grant.effect === 'deny')
			)
				winners.set(ordinal, { word, bit, score, effect: grant.effect })
		}
	}
	const words = new Map<number, { allow: number; deny: number }>()
	for (const { word, bit, effect } of winners.values()) {
		addWord(words, word, effect === 'allow' ? bit : 0, effect === 'deny' ? bit : 0)
	}
	return compactMask(words)
}

export function compileOwner(
	grants: readonly GrantFact[],
	memberships: readonly MembershipFact[],
	catalog: PermissionCatalog,
	now: number,
	roleAncestors?: ReadonlyMap<number, readonly number[]>,
): OwnerIndex {
	const grouped = new Map<string, Map<number, GrantFact[]>>()
	const grantBuckets: Bucket<CompactMask>[] = []
	const memberBuckets: Bucket<RoleMembership>[] = []
	const referencedRoleIds = new Set<number>()
	let hasWildcards = false
	let hasUnresolvedRules = false
	let hasUnregisteredScopes = false

	for (const grant of grants) {
		const expiresAt = expiry(grant.expiresAt)
		if (expiresAt <= now) continue
		if (grant.pattern.endsWith('*')) hasWildcards = true
		else if (!catalog.action(grant.definitionKey, grant.pattern)) hasUnresolvedRules = true
		let byExpiry = grouped.get(grant.selectorJson)
		if (!byExpiry) grouped.set(grant.selectorJson, (byExpiry = new Map()))
		const bucket = byExpiry.get(expiresAt)
		if (bucket) bucket.push(grant)
		else byExpiry.set(expiresAt, [grant])
	}
	for (const [json, byExpiry] of grouped) {
		const selector = compileSelector(catalog.scopes, storedSelector(json))
		if (!selector) {
			hasUnregisteredScopes = true
			continue
		}
		for (const [expiresAt, rules] of byExpiry) {
			const value = maskFor(rules, catalog)
			if (value !== EMPTY_MASK) grantBuckets.push({ selector, expiresAt, value })
		}
	}
	for (const row of memberships) {
		referencedRoleIds.add(row.roleId)
		const ancestors = roleAncestors?.get(row.roleId)
		if (ancestors) {
			for (let index = 0; index < ancestors.length; index++)
				referencedRoleIds.add(ancestors[index]!)
		}
		const expiresAt = expiry(row.expiresAt)
		if (expiresAt <= now) continue
		const selector = compileSelector(catalog.scopes, storedSelector(row.selectorJson))
		if (selector) {
			memberBuckets.push({ selector, expiresAt, value: { roleId: row.roleId, expiresAt } })
			if (ancestors) {
				for (let index = 0; index < ancestors.length; index++) {
					memberBuckets.push({
						selector,
						expiresAt,
						value: { roleId: ancestors[index]!, expiresAt },
					})
				}
			}
		} else hasUnregisteredScopes = true
	}

	const index = buildIndex(grantBuckets, mergeMasks)
	const members = buildIndex(memberBuckets, mergePermanentRoles)
	const masks = new Set<CompactMask>()
	const scopes = new Set<readonly ScopeTerm[]>()
	let size = 2048 + referencedRoleIds.size * 96
	const chargeValue = (value: Perm.ScopeValue) => {
		size +=
			96 +
			(typeof value === 'string'
				? 48 + 2 * value.length
				: typeof value === 'bigint'
					? 32 + value.toString().length
					: 0)
	}
	const chargeMask = (mask: CompactMask) => {
		if (mask !== EMPTY_MASK) masks.add(mask)
	}
	const chargeMembers = (bindings: readonly RoleMembership[]) => {
		size += bindings.length * 96
	}
	function charge<T, Exact>(
		compiled: ScopeIndex<T, Exact>,
		exact: (value: Exact) => void,
		item: (value: T) => void,
	) {
		exact(compiled.global)
		for (const map of Object.values(compiled.exact ?? {})) {
			if (!map) continue
			for (const [value, entry] of map) {
				chargeValue(value)
				exact(entry)
			}
		}
		const buckets = new Set(compiled.unscopedTimed)
		for (const map of Object.values(compiled.guarded ?? {})) {
			if (!map) continue
			for (const [value, entries] of map) {
				chargeValue(value)
				size += entries.length * 96
				for (const entry of entries) buckets.add(entry)
			}
		}
		for (const bucket of buckets) {
			size += 96
			scopes.add(bucket.selector)
			item(bucket.value)
		}
	}
	charge(index, chargeMask, chargeMask)
	charge(members, chargeMembers, () => {
		size += 48
	})
	for (const terms of scopes) {
		for (const term of terms) {
			size += 96
			for (const value of term.values) chargeValue(value)
		}
	}
	for (const mask of masks) size += 128 + (mask.data ? 256 + mask.data.byteLength : 0)
	if (index.global !== EMPTY_MASK) size += 128
	return {
		...index,
		globalTiers:
			index.global === EMPTY_MASK
				? noTiers
				: [{ masks: [index.global], expiries: null, expiresAt: Infinity }],
		memberships: members,
		hasWildcards,
		hasUnresolvedRules,
		hasUnregisteredScopes,
		referencedRoleIds,
		size,
	}
}

function visitGuarded<T, Exact>(
	index: Pick<ScopeIndex<T, Exact>, 'unscopedTimed' | 'guarded'>,
	context: ContextValues,
	now: number,
	visit: (value: T, expiresAt: number) => boolean | void,
): boolean {
	for (const bucket of index.unscopedTimed) {
		if (now < bucket.expiresAt && visit(bucket.value, bucket.expiresAt)) return true
	}
	const { guarded } = index
	if (!guarded) return false
	for (let offset = 0; offset < context.size; offset++) {
		const entry = context.at(offset)
		const buckets = guarded[entry.ordinal]?.get(entry.value)
		if (!buckets) continue
		for (const bucket of buckets) {
			if (
				now < bucket.expiresAt &&
				(bucket.selector.length === 0 || matchesScope(bucket.selector, context)) &&
				visit(bucket.value, bucket.expiresAt)
			)
				return true
		}
	}
	return false
}

/** Enumerate context-dependent buckets. The global mask is available on the owner itself. */
export function visitConditionalMasks(
	index: OwnerIndex,
	context: ContextValues,
	now: number,
	visit: (mask: CompactMask, expiresAt: number) => boolean | void,
): boolean {
	const { exact } = index
	if (exact) {
		for (let offset = 0; offset < context.size; offset++) {
			const entry = context.at(offset)
			const mask = exact[entry.ordinal]?.get(entry.value)
			if (mask && visit(mask, Infinity)) return true
		}
	}
	return visitGuarded(index, context, now, visit)
}

export function activeMemberships(
	subject: OwnerIndex,
	context: ContextValues,
	now: number,
): readonly RoleMembership[] {
	const membership = subject.memberships
	if (!membership.hasConditional || (context.size === 0 && membership.unscopedTimed.length === 0))
		return membership.global

	let result: RoleMembership[] | undefined
	let byRole: Map<number, RoleMembership> | undefined
	const add = (next: RoleMembership) => {
		if (!result && !byRole && membership.global.length > 8)
			byRole = new Map(membership.global.map((role) => [role.roleId, role]))
		if (byRole) {
			const previous = byRole.get(next.roleId)
			if (!previous || previous.expiresAt < next.expiresAt) byRole.set(next.roleId, next)
			return
		}
		result ??= membership.global.slice()
		for (let index = 0; index < result.length; index++) {
			const current = result[index]!
			if (current.roleId !== next.roleId) continue
			if (current.expiresAt < next.expiresAt) result[index] = next
			return
		}
		result.push(next)
		// Avoid repeated searches when many overlapping roles match one context.
		if (result.length > 8) byRole = new Map(result.map((role) => [role.roleId, role]))
	}
	const { exact } = membership
	if (exact) {
		for (let offset = 0; offset < context.size; offset++) {
			const entry = context.at(offset)
			const roles = exact[entry.ordinal]?.get(entry.value)
			if (roles) for (const role of roles) add(role)
		}
	}
	visitGuarded(membership, context, now, add)
	return byRole ? [...byRole.values()] : (result ?? membership.global)
}
