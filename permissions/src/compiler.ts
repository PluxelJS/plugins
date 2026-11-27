import type { PermissionCatalog } from './catalog.ts'
import { addWord, compactMask, EMPTY_MASK, mergeMasks, type CompactMask } from './compact-mask.ts'
import type { PermissionEffect } from './contracts.ts'
import { matchesScope, storedSelector, type ScopeTerm, type ScopeValue } from './scope.ts'

export const MAX_OWNER_ROWS = 2_000
export const MAX_OWNER_BYTES = 2 * 1024 * 1024

export interface GrantFact {
	readonly definitionKey: string
	readonly pattern: string
	readonly effect: PermissionEffect
	readonly selectorJson: string
	readonly expiresAt: number | null
}

export interface MembershipFact {
	readonly roleId: number
	readonly selectorJson: string
	readonly expiresAt: number | null
}

type IndexMap<T> = Map<number, Map<ScopeValue, T>>

interface Bucket<T> {
	readonly selector: readonly ScopeTerm[]
	readonly expiresAt: number
	readonly value: T
}

interface ScopeIndex<T, Exact> {
	readonly global: Exact
	readonly exact: ReadonlyMap<number, ReadonlyMap<ScopeValue, Exact>>
	readonly guarded: ReadonlyMap<number, ReadonlyMap<ScopeValue, readonly Bucket<T>[]>>
	readonly unscopedTimed: readonly Bucket<T>[]
}

type MembershipIndex = ScopeIndex<number, readonly number[]>

export interface OwnerIndex extends ScopeIndex<CompactMask, CompactMask> {
	readonly memberships: MembershipIndex
	readonly hasWildcards: boolean
	readonly hasUnresolvedRules: boolean
	readonly hasUnregisteredScopes: boolean
	readonly referencedRoleIds: ReadonlySet<number>
	readonly size: number
}

function addPosting<T>(map: IndexMap<T[]>, ordinal: number, value: ScopeValue, entry: T): void {
	let byValue = map.get(ordinal)
	if (!byValue) map.set(ordinal, (byValue = new Map()))
	const posting = byValue.get(value)
	if (posting) posting.push(entry)
	else byValue.set(value, [entry])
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
	for (const bucket of buckets) {
		const { selector, expiresAt, value } = bucket
		if (selector.length === 0) {
			if (expiresAt === Infinity) global.push(value)
			else unscopedTimed.push(bucket)
		} else if (selector.length === 1 && expiresAt === Infinity) {
			const term = selector[0]!
			for (const item of term.values) addPosting(exactEntries, term.ordinal, item, value)
		} else {
			const term = anchor(selector, counts)
			for (const item of term.values) addPosting(guarded, term.ordinal, item, bucket)
		}
	}
	for (const [ordinal, byValue] of exactEntries) {
		exact.set(ordinal, new Map([...byValue].map(([value, entries]) => [value, merge(entries)])))
	}
	return { global: merge(global), exact, guarded, unscopedTimed }
}

export function specificity(pattern: string): number {
	return pattern === '*' ? 0 : pattern.endsWith('.*') ? pattern.length : Infinity
}

export function expiry(value: number | null): number {
	return value ?? Infinity
}

function maskFor(grants: readonly GrantFact[], catalog: PermissionCatalog): CompactMask {
	const winners = new Map<
		number,
		{ word: number; bit: number; score: number; effect: PermissionEffect }
	>()
	for (const grant of grants) {
		const score = specificity(grant.pattern)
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
): OwnerIndex {
	const grouped = new Map<string, Map<number, GrantFact[]>>()
	const grantBuckets: Bucket<CompactMask>[] = []
	const memberBuckets: Bucket<number>[] = []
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
		const selector = catalog.scopes.compile(storedSelector(json))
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
		const expiresAt = expiry(row.expiresAt)
		if (expiresAt <= now) continue
		const selector = catalog.scopes.compile(storedSelector(row.selectorJson))
		if (selector) memberBuckets.push({ selector, expiresAt, value: row.roleId })
		else hasUnregisteredScopes = true
	}

	const index = buildIndex(grantBuckets, mergeMasks)
	const members = buildIndex(memberBuckets, (entries) => entries)
	const masks = new Set<CompactMask>()
	const scopes = new Set<readonly ScopeTerm[]>()
	let size = 2048 + referencedRoleIds.size * 96
	const chargeValue = (value: ScopeValue) => {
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
	const chargeMembers = (ids: readonly number[]) => {
		size += ids.length * 96
	}
	function charge<T, Exact>(
		compiled: ScopeIndex<T, Exact>,
		exact: (value: Exact) => void,
		item: (value: T) => void,
	) {
		exact(compiled.global)
		for (const map of compiled.exact.values()) {
			for (const [value, entry] of map) {
				chargeValue(value)
				exact(entry)
			}
		}
		const buckets = new Set(compiled.unscopedTimed)
		for (const map of compiled.guarded.values()) {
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
	charge(members, chargeMembers, () => {})
	for (const terms of scopes) {
		for (const term of terms) {
			size += 96
			for (const value of term.values) chargeValue(value)
		}
	}
	for (const mask of masks) size += 128 + (mask.data ? 256 + mask.data.byteLength : 0)
	return {
		...index,
		memberships: members,
		hasWildcards,
		hasUnresolvedRules,
		hasUnregisteredScopes,
		referencedRoleIds,
		size,
	}
}

function visitGuarded<T, Exact>(
	index: ScopeIndex<T, Exact>,
	context: ReadonlyMap<number, ScopeValue>,
	now: number,
	visit: (value: T, expiresAt: number) => boolean | void,
): boolean {
	for (const bucket of index.unscopedTimed) {
		if (now < bucket.expiresAt && visit(bucket.value, bucket.expiresAt)) return true
	}
	for (const [ordinal, value] of context) {
		const buckets = index.guarded.get(ordinal)?.get(value)
		if (!buckets) continue
		for (const bucket of buckets) {
			if (
				now < bucket.expiresAt &&
				matchesScope(bucket.selector, context) &&
				visit(bucket.value, bucket.expiresAt)
			)
				return true
		}
	}
	return false
}

export function visitMasks(
	index: OwnerIndex,
	context: ReadonlyMap<number, ScopeValue>,
	now: number,
	visit: (mask: CompactMask, expiresAt: number) => boolean | void,
): boolean {
	if (index.global !== EMPTY_MASK && visit(index.global, Infinity)) return true
	for (const [ordinal, value] of context) {
		const exact = index.exact.get(ordinal)?.get(value)
		if (exact && visit(exact, Infinity)) return true
	}
	return visitGuarded(index, context, now, visit)
}

export function activeMemberships(
	index: OwnerIndex,
	context: ReadonlyMap<number, ScopeValue>,
	now: number,
): Map<number, number> {
	const result = new Map<number, number>()
	const add = (roleId: number, expiresAt: number) => {
		if (expiresAt > (result.get(roleId) ?? 0)) result.set(roleId, expiresAt)
	}
	const memberships = index.memberships
	for (const id of memberships.global) add(id, Infinity)
	for (const [ordinal, value] of context) {
		const exact = memberships.exact.get(ordinal)?.get(value)
		if (exact) for (const id of exact) add(id, Infinity)
	}
	visitGuarded(memberships, context, now, add)
	return result
}
