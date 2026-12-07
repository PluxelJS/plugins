import { baseLocale, m, type Locale } from '#i18n'
import { formatPluginDefinitionReference, type PluginDefinitionAddress } from '@pluxel/core'
import { formatScopeId } from '@pluxel/services/permissions'
import {
	BASE_ROLE_ID,
	type PermissionChangeOwner,
	type PermissionEffect,
	type PermissionGrant,
	type PermissionInheritedGrant,
	type PermissionMembership,
	type PermissionOwner,
	type PermissionOwnerPolicy,
	type PermissionRoleOverview,
	type PolicyRoleRef,
	type SerializedScopeSelector,
} from '../contracts.ts'
import type { PolicyChangeDto } from '../workbench.ts'

export type EntitySelection =
	| { readonly kind: 'role'; readonly roleId: number }
	| { readonly kind: 'new-role'; readonly ref: string }
	| { readonly kind: 'subject'; readonly subjectKey: string }

export type RowStatus = 'clean' | 'added' | 'modified' | 'removed'

export interface StagedNewRole {
	readonly ref: string
	readonly name: string
	readonly rank: number | null
	readonly description: string | null
	readonly parents: readonly PolicyRoleRef[]
}

export interface StagedRoleUpdate {
	readonly name?: string
	readonly rank?: number | null
	readonly description?: string | null
}

export interface StagedGrantAdd {
	readonly localId: string
	readonly owner: PermissionChangeOwner
	readonly definition: PluginDefinitionAddress
	readonly pattern: string
	readonly selector: SerializedScopeSelector
	readonly effect: PermissionEffect
	readonly expiresAt: number | null
	readonly allowInactive?: boolean
}

export interface StagedGrantUpdate {
	readonly grantId: number
	readonly owner: PermissionOwner
	readonly definition: PluginDefinitionAddress
	readonly originalPattern: string
	readonly pattern?: string
	readonly selector?: SerializedScopeSelector
	readonly effect?: PermissionEffect
	readonly expiresAt?: number | null
	readonly allowInactive?: boolean
}

export interface StagedGrantRevoke {
	readonly grantId: number
	readonly owner: PermissionOwner
	readonly definition: PluginDefinitionAddress
	readonly pattern: string
	readonly selector: SerializedScopeSelector
}

export interface StagedMembershipAdd {
	readonly localId: string
	readonly subjectKey: string
	readonly role: PolicyRoleRef
	readonly selector: SerializedScopeSelector
	readonly expiresAt: number | null
}

export interface StagedMembershipUpdate {
	readonly membershipId: number
	readonly subjectKey: string
	readonly roleId: number
	readonly selector?: SerializedScopeSelector
	readonly expiresAt?: number | null
}

export interface StagedMembershipRevoke {
	readonly membershipId: number
	readonly subjectKey: string
	readonly roleId: number
}

export interface StagingDraft {
	readonly nextSeq: number
	readonly createdRoles: Readonly<Record<string, StagedNewRole>>
	readonly updatedRoles: Readonly<Record<number, StagedRoleUpdate>>
	readonly deletedRoleIds: readonly number[]
	readonly roleParents: Readonly<Record<number, readonly PolicyRoleRef[]>>
	readonly addedGrants: readonly StagedGrantAdd[]
	readonly updatedGrants: Readonly<Record<number, StagedGrantUpdate>>
	readonly revokedGrants: Readonly<Record<number, StagedGrantRevoke>>
	readonly addedMemberships: readonly StagedMembershipAdd[]
	readonly updatedMemberships: Readonly<Record<number, StagedMembershipUpdate>>
	readonly revokedMemberships: Readonly<Record<number, StagedMembershipRevoke>>
}

export interface ProjectedRole {
	readonly ref: PolicyRoleRef
	readonly key: string
	readonly roleId: number | null
	readonly refId: string | null
	readonly name: string
	readonly rank: number | null
	readonly description: string | null
	readonly parents: readonly PolicyRoleRef[]
	readonly isBase: boolean
	readonly grantCount: number
	readonly memberCount: number
	readonly status: RowStatus
	readonly dirty: boolean
}

export interface ProjectedGrantRow {
	readonly rowKey: string
	readonly grantId: number | null
	readonly localId: string | null
	readonly owner: PermissionChangeOwner
	readonly definition: PluginDefinitionAddress
	readonly pattern: string
	readonly selector: SerializedScopeSelector
	readonly effect: PermissionEffect
	readonly expiresAt: number | null
	readonly allowInactive?: boolean
	readonly status: RowStatus
	readonly baseline?: PermissionGrant
}

export interface ProjectedMembershipRow {
	readonly rowKey: string
	readonly membershipId: number | null
	readonly localId: string | null
	readonly subjectKey: string
	readonly role: PolicyRoleRef
	readonly selector: SerializedScopeSelector
	readonly expiresAt: number | null
	readonly status: RowStatus
	readonly baseline?: PermissionMembership
}

export interface StagedDiffItem {
	readonly id: string
	readonly kind: 'add' | 'update' | 'remove'
	readonly category: 'role' | 'parents' | 'grant' | 'membership'
	readonly targetLabel: string
	readonly summary: string
	readonly undo: (draft: StagingDraft) => StagingDraft
}

export function createEmptyDraft(): StagingDraft {
	return {
		nextSeq: 1,
		createdRoles: {},
		updatedRoles: {},
		deletedRoleIds: [],
		roleParents: {},
		addedGrants: [],
		updatedGrants: {},
		revokedGrants: {},
		addedMemberships: [],
		updatedMemberships: {},
		revokedMemberships: {},
	}
}

export function roleRefKey(ref: PolicyRoleRef): string {
	return ref.kind === 'role' ? `role:${ref.roleId}` : `new:${ref.ref}`
}

export function ownerRefKey(owner: PermissionChangeOwner): string {
	switch (owner.kind) {
		case 'role':
			return `role:${owner.roleId}`
		case 'new-role':
			return `new:${owner.ref}`
		case 'subject':
			return `subject:${owner.subjectKey}`
	}
}

export function selectionKey(selection: EntitySelection): string {
	return ownerRefKey(selection)
}

export function normalizeSelector(selector: SerializedScopeSelector): SerializedScopeSelector {
	const map = new Map<
		string,
		{
			readonly definition?: PluginDefinitionAddress
			readonly key: string
			readonly values: Set<string>
		}
	>()
	for (const term of selector) {
		const key = term.key.trim()
		if (!key) continue
		const scopeId = formatScopeId(term.definition, key)
		let entry = map.get(scopeId)
		for (const raw of term.values) {
			const val = raw.trim()
			if (!val) continue
			if (!entry) {
				entry = {
					...(term.definition ? { definition: term.definition } : {}),
					key,
					values: new Set(),
				}
				map.set(scopeId, entry)
			}
			entry.values.add(val)
		}
	}
	const sortedEntries = [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
	const normalized: {
		readonly definition?: PluginDefinitionAddress
		readonly key: string
		readonly values: readonly string[]
	}[] = []
	for (const [, entry] of sortedEntries) {
		const sortedValues = [...entry.values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
		normalized.push(
			entry.definition
				? { definition: entry.definition, key: entry.key, values: sortedValues }
				: { key: entry.key, values: sortedValues },
		)
	}
	return normalized
}

export function selectorKey(selector: SerializedScopeSelector): string {
	return JSON.stringify(
		normalizeSelector(selector).map((term) => [
			formatScopeId(term.definition, term.key),
			term.values,
		]),
	)
}

export function selectorsEqual(
	left: SerializedScopeSelector,
	right: SerializedScopeSelector,
): boolean {
	return selectorKey(left) === selectorKey(right)
}

export function mergeSelectorTerms(
	base: SerializedScopeSelector,
	extra: SerializedScopeSelector,
): SerializedScopeSelector {
	const combined = [...base, ...extra]
	return normalizeSelector(combined)
}

function normalizeDescription(value: string | null | undefined): string | null | undefined {
	if (value === undefined) return undefined
	if (value === null) return null
	const trimmed = value.trim()
	return trimmed.length === 0 ? null : trimmed
}

function sortRoleRefs(refs: readonly PolicyRoleRef[]): readonly PolicyRoleRef[] {
	const dedup = new Map<string, PolicyRoleRef>()
	for (const ref of refs) {
		if (ref.kind === 'role' && ref.roleId === BASE_ROLE_ID) continue
		dedup.set(roleRefKey(ref), ref)
	}
	return [...dedup.values()].sort((a, b) => {
		const ka = roleRefKey(a)
		const kb = roleRefKey(b)
		return ka < kb ? -1 : ka > kb ? 1 : 0
	})
}

function roleRefListsEqual(
	left: readonly PolicyRoleRef[],
	right: readonly PolicyRoleRef[],
): boolean {
	const a = sortRoleRefs(left)
	const b = sortRoleRefs(right)
	if (a.length !== b.length) return false
	for (let index = 0; index < a.length; index++) {
		if (roleRefKey(a[index]!) !== roleRefKey(b[index]!)) return false
	}
	return true
}

function omitNumericKey<T>(
	record: Readonly<Record<number, T>>,
	key: number,
): Readonly<Record<number, T>> {
	if (!(key in record)) return record
	const next = { ...record }
	delete next[key]
	return next
}

function grantIdentityKey(
	owner: PermissionChangeOwner,
	definition: PluginDefinitionAddress,
	pattern: string,
	selector: SerializedScopeSelector,
): string {
	return JSON.stringify([
		ownerRefKey(owner),
		formatPluginDefinitionReference(definition),
		pattern,
		selectorKey(selector),
	])
}

function membershipIdentityKey(
	subjectKey: string,
	role: PolicyRoleRef,
	selector: SerializedScopeSelector,
): string {
	return JSON.stringify([subjectKey, roleRefKey(role), selectorKey(selector)])
}

export function stageCreateRole(
	draft: StagingDraft,
	input: {
		readonly name: string
		readonly rank?: number | null
		readonly description?: string | null
		readonly parents?: readonly PolicyRoleRef[]
	},
): { readonly draft: StagingDraft; readonly ref: string } {
	const ref = `new-role-${draft.nextSeq}`
	const created: StagedNewRole = {
		ref,
		name: input.name.trim(),
		rank: input.rank ?? null,
		description: normalizeDescription(input.description) ?? null,
		parents: sortRoleRefs(input.parents ?? []),
	}
	return {
		ref,
		draft: {
			...draft,
			nextSeq: draft.nextSeq + 1,
			createdRoles: { ...draft.createdRoles, [ref]: created },
		},
	}
}

export function stageUpdateNewRole(
	draft: StagingDraft,
	ref: string,
	patch: {
		readonly name?: string
		readonly rank?: number | null
		readonly description?: string | null
		readonly parents?: readonly PolicyRoleRef[]
	},
): StagingDraft {
	const current = draft.createdRoles[ref]
	if (!current) return draft
	const next: StagedNewRole = {
		ref,
		name: patch.name !== undefined ? patch.name : current.name,
		rank: patch.rank !== undefined ? patch.rank : current.rank,
		description:
			patch.description !== undefined
				? (normalizeDescription(patch.description) ?? null)
				: current.description,
		parents:
			patch.parents !== undefined
				? sortRoleRefs(patch.parents.filter((p) => !(p.kind === 'new-role' && p.ref === ref)))
				: current.parents,
	}
	return {
		...draft,
		createdRoles: { ...draft.createdRoles, [ref]: next },
	}
}

export function stageDeleteNewRole(draft: StagingDraft, ref: string): StagingDraft {
	if (!(ref in draft.createdRoles)) return draft
	const targetKey = `new:${ref}`
	const nextCreated: Record<string, StagedNewRole> = {}
	for (const [k, role] of Object.entries(draft.createdRoles)) {
		if (k === ref) continue
		nextCreated[k] = {
			...role,
			parents: role.parents.filter((parent) => roleRefKey(parent) !== targetKey),
		}
	}
	const nextRoleParents: Record<number, readonly PolicyRoleRef[]> = {}
	for (const [k, parents] of Object.entries(draft.roleParents)) {
		nextRoleParents[Number(k)] = parents.filter((parent) => roleRefKey(parent) !== targetKey)
	}
	return {
		...draft,
		createdRoles: nextCreated,
		roleParents: nextRoleParents,
		addedGrants: draft.addedGrants.filter((g) => ownerRefKey(g.owner) !== targetKey),
		addedMemberships: draft.addedMemberships.filter(
			(membership) => roleRefKey(membership.role) !== targetKey,
		),
	}
}

export function stageUpdateRole(
	draft: StagingDraft,
	baselineRole: Pick<PermissionRoleOverview, 'roleId' | 'name' | 'rank' | 'description' | 'isBase'>,
	patch: StagedRoleUpdate,
): StagingDraft {
	const { roleId } = baselineRole
	if (draft.deletedRoleIds.includes(roleId)) return draft
	const prev = draft.updatedRoles[roleId] ?? {}
	const mergedName = patch.name !== undefined ? patch.name : (prev.name ?? baselineRole.name)
	const mergedRank = baselineRole.isBase
		? null
		: patch.rank !== undefined
			? patch.rank
			: prev.rank !== undefined
				? prev.rank
				: baselineRole.rank
	const mergedDesc =
		patch.description !== undefined
			? (normalizeDescription(patch.description) ?? null)
			: prev.description !== undefined
				? prev.description
				: baselineRole.description

	const diff: { name?: string; rank?: number | null; description?: string | null } = {}
	if (mergedName !== baselineRole.name) diff.name = mergedName
	if (mergedRank !== baselineRole.rank) diff.rank = mergedRank
	if (mergedDesc !== baselineRole.description) diff.description = mergedDesc

	if (Object.keys(diff).length === 0) {
		return {
			...draft,
			updatedRoles: omitNumericKey(draft.updatedRoles, roleId),
		}
	}
	return {
		...draft,
		updatedRoles: { ...draft.updatedRoles, [roleId]: diff },
	}
}

export function stageDeleteRole(draft: StagingDraft, roleId: number): StagingDraft {
	if (roleId === BASE_ROLE_ID) return draft
	if (draft.deletedRoleIds.includes(roleId)) return draft
	const targetKey = `role:${roleId}`

	const nextCreated: Record<string, StagedNewRole> = {}
	for (const [k, role] of Object.entries(draft.createdRoles)) {
		nextCreated[k] = {
			...role,
			parents: role.parents.filter((parent) => roleRefKey(parent) !== targetKey),
		}
	}

	const nextRoleParents: Record<number, readonly PolicyRoleRef[]> = {}
	for (const [k, parents] of Object.entries(draft.roleParents)) {
		const id = Number(k)
		if (id === roleId) continue
		nextRoleParents[id] = parents.filter((parent) => roleRefKey(parent) !== targetKey)
	}

	const nextUpdatedGrants: Record<number, StagedGrantUpdate> = {}
	for (const [k, update] of Object.entries(draft.updatedGrants)) {
		if (update.owner.kind === 'role' && update.owner.roleId === roleId) continue
		nextUpdatedGrants[Number(k)] = update
	}

	const nextRevokedGrants: Record<number, StagedGrantRevoke> = {}
	for (const [k, revoke] of Object.entries(draft.revokedGrants)) {
		if (revoke.owner.kind === 'role' && revoke.owner.roleId === roleId) continue
		nextRevokedGrants[Number(k)] = revoke
	}

	const nextUpdatedMemberships: Record<number, StagedMembershipUpdate> = {}
	for (const [k, update] of Object.entries(draft.updatedMemberships)) {
		if (update.roleId === roleId) continue
		nextUpdatedMemberships[Number(k)] = update
	}

	const nextRevokedMemberships: Record<number, StagedMembershipRevoke> = {}
	for (const [k, revoke] of Object.entries(draft.revokedMemberships)) {
		if (revoke.roleId === roleId) continue
		nextRevokedMemberships[Number(k)] = revoke
	}

	return {
		...draft,
		createdRoles: nextCreated,
		updatedRoles: omitNumericKey(draft.updatedRoles, roleId),
		deletedRoleIds: [...draft.deletedRoleIds, roleId],
		roleParents: nextRoleParents,
		addedGrants: draft.addedGrants.filter((g) => ownerRefKey(g.owner) !== targetKey),
		updatedGrants: nextUpdatedGrants,
		revokedGrants: nextRevokedGrants,
		addedMemberships: draft.addedMemberships.filter(
			(membership) => roleRefKey(membership.role) !== targetKey,
		),
		updatedMemberships: nextUpdatedMemberships,
		revokedMemberships: nextRevokedMemberships,
	}
}

export function undoDeleteRole(draft: StagingDraft, roleId: number): StagingDraft {
	if (!draft.deletedRoleIds.includes(roleId)) return draft
	return {
		...draft,
		deletedRoleIds: draft.deletedRoleIds.filter((id) => id !== roleId),
	}
}

export function stageSetRoleParents(
	draft: StagingDraft,
	role: PolicyRoleRef,
	parents: readonly PolicyRoleRef[],
	baselineRoles: readonly PermissionRoleOverview[],
): StagingDraft {
	const selfKey = roleRefKey(role)
	const deletedSet = new Set(draft.deletedRoleIds)
	const cleaned = sortRoleRefs(
		parents.filter((parent) => {
			if (roleRefKey(parent) === selfKey) return false
			if (
				parent.kind === 'role' &&
				(parent.roleId === BASE_ROLE_ID || deletedSet.has(parent.roleId))
			)
				return false
			if (parent.kind === 'new-role' && !(parent.ref in draft.createdRoles)) return false
			return true
		}),
	)

	if (role.kind === 'new-role') {
		return stageUpdateNewRole(draft, role.ref, { parents: cleaned })
	}
	if (role.roleId === BASE_ROLE_ID || deletedSet.has(role.roleId)) return draft

	const baseline = baselineRoles.find((r) => r.roleId === role.roleId)
	const baselineParents: PolicyRoleRef[] = (baseline?.parentIds ?? [])
		.filter((pid) => !deletedSet.has(pid))
		.map((roleId) => ({ kind: 'role', roleId }))

	if (roleRefListsEqual(cleaned, baselineParents)) {
		return {
			...draft,
			roleParents: omitNumericKey(draft.roleParents, role.roleId),
		}
	}
	return {
		...draft,
		roleParents: { ...draft.roleParents, [role.roleId]: cleaned },
	}
}

/**
 * Checks whether adding `childRef -> candidateParentRef` would introduce a cycle
 * into the projected role DAG.
 */
export function wouldCreateCycle(
	roles: readonly Pick<ProjectedRole, 'ref' | 'parents' | 'status'>[],
	childRef: PolicyRoleRef,
	candidateParentRef: PolicyRoleRef,
): boolean {
	const childKey = roleRefKey(childRef)
	const candidateKey = roleRefKey(candidateParentRef)
	if (childKey === candidateKey) return true

	const map = new Map<string, readonly PolicyRoleRef[]>()
	for (const role of roles) {
		if (role.status === 'removed') continue
		map.set(roleRefKey(role.ref), role.parents)
	}

	const visited = new Set<string>([candidateKey])
	const queue: string[] = [candidateKey]
	while (queue.length > 0) {
		const current = queue.shift()!
		const parents = map.get(current)
		if (!parents) continue
		for (const parent of parents) {
			const pk = roleRefKey(parent)
			if (pk === childKey) return true
			if (!visited.has(pk)) {
				visited.add(pk)
				queue.push(pk)
			}
		}
	}
	return false
}

export function getReachableAncestors(
	roles: readonly Pick<ProjectedRole, 'ref' | 'parents' | 'status'>[],
	startRef: PolicyRoleRef,
): readonly PolicyRoleRef[] {
	const map = new Map<string, readonly PolicyRoleRef[]>()
	for (const role of roles) {
		if (role.status === 'removed') continue
		map.set(roleRefKey(role.ref), role.parents)
	}
	const startKey = roleRefKey(startRef)
	const visited = new Set<string>([startKey])
	const result: PolicyRoleRef[] = []
	const queue: string[] = [startKey]
	while (queue.length > 0) {
		const current = queue.shift()!
		const parents = map.get(current)
		if (!parents) continue
		for (const parent of parents) {
			const pk = roleRefKey(parent)
			if (!visited.has(pk)) {
				visited.add(pk)
				result.push(parent)
				queue.push(pk)
			}
		}
	}
	return result
}

/**
 * Reorders ranked roles into clean descending multiples of 10 (`N * 10, (N - 1) * 10, ..., 10`),
 * staging updates only for roles whose rank actually differs from baseline.
 */
export function reorderRankedRoles(
	draft: StagingDraft,
	baselineRoles: readonly PermissionRoleOverview[],
	orderedRoles: readonly (number | PolicyRoleRef)[],
): StagingDraft {
	const count = orderedRoles.length
	let next = draft
	for (let index = 0; index < count; index++) {
		const target = orderedRoles[index]!
		const nextRank = (count - index) * 10
		if (typeof target === 'number' || target.kind === 'role') {
			const roleId = typeof target === 'number' ? target : target.roleId
			const baseline = baselineRoles.find((r) => r.roleId === roleId)
			if (!baseline || baseline.isBase) continue
			next = stageUpdateRole(next, baseline, { rank: nextRank })
		} else {
			next = stageUpdateNewRole(next, target.ref, { rank: nextRank })
		}
	}
	return next
}

export function stageAddGrant(
	draft: StagingDraft,
	input: {
		readonly owner: PermissionChangeOwner
		readonly definition: PluginDefinitionAddress
		readonly pattern: string
		readonly selector?: SerializedScopeSelector
		readonly effect: PermissionEffect
		readonly expiresAt?: number | null
		readonly allowInactive?: boolean
	},
): StagingDraft {
	const normalizedSelector = normalizeSelector(input.selector ?? [])
	const idKey = grantIdentityKey(input.owner, input.definition, input.pattern, normalizedSelector)

	// If an identical existing grant was previously marked revoked, coalesce into an update instead
	// to avoid duplicate-key conflict in the same applyChanges batch.
	if (input.owner.kind !== 'new-role') {
		const matchingRevoke = Object.values(draft.revokedGrants).find(
			(r) => grantIdentityKey(r.owner, r.definition, r.pattern, r.selector) === idKey,
		)
		if (matchingRevoke) {
			const nextRevoked = omitNumericKey(draft.revokedGrants, matchingRevoke.grantId)
			const updated: StagedGrantUpdate = {
				grantId: matchingRevoke.grantId,
				owner: matchingRevoke.owner,
				definition: matchingRevoke.definition,
				originalPattern: matchingRevoke.pattern,
				effect: input.effect,
				expiresAt: input.expiresAt ?? null,
				...(input.allowInactive ? { allowInactive: true } : {}),
			}
			return {
				...draft,
				revokedGrants: nextRevoked,
				updatedGrants: { ...draft.updatedGrants, [matchingRevoke.grantId]: updated },
			}
		}
	}

	const existingIndex = draft.addedGrants.findIndex(
		(g) => grantIdentityKey(g.owner, g.definition, g.pattern, g.selector) === idKey,
	)
	if (existingIndex >= 0) {
		const prev = draft.addedGrants[existingIndex]!
		const merged: StagedGrantAdd = {
			...prev,
			effect: input.effect,
			expiresAt: input.expiresAt ?? null,
			...(input.allowInactive || prev.allowInactive ? { allowInactive: true } : {}),
		}
		const nextAdded = draft.addedGrants.slice()
		nextAdded[existingIndex] = merged
		return { ...draft, addedGrants: nextAdded }
	}

	const added: StagedGrantAdd = {
		localId: `grant-${draft.nextSeq}`,
		owner: input.owner,
		definition: input.definition,
		pattern: input.pattern,
		selector: normalizedSelector,
		effect: input.effect,
		expiresAt: input.expiresAt ?? null,
		...(input.allowInactive ? { allowInactive: true } : {}),
	}
	return {
		...draft,
		nextSeq: draft.nextSeq + 1,
		addedGrants: [...draft.addedGrants, added],
	}
}

export function stageUpdateAddedGrant(
	draft: StagingDraft,
	localId: string,
	patch: {
		readonly pattern?: string
		readonly selector?: SerializedScopeSelector
		readonly effect?: PermissionEffect
		readonly expiresAt?: number | null
		readonly allowInactive?: boolean
	},
): StagingDraft {
	const index = draft.addedGrants.findIndex((g) => g.localId === localId)
	if (index < 0) return draft
	const current = draft.addedGrants[index]!
	const updated: StagedGrantAdd = {
		...current,
		pattern: patch.pattern !== undefined ? patch.pattern : current.pattern,
		selector: patch.selector !== undefined ? normalizeSelector(patch.selector) : current.selector,
		effect: patch.effect !== undefined ? patch.effect : current.effect,
		expiresAt: patch.expiresAt !== undefined ? patch.expiresAt : current.expiresAt,
		...(patch.allowInactive !== undefined
			? patch.allowInactive
				? { allowInactive: true }
				: {}
			: current.allowInactive
				? { allowInactive: true }
				: {}),
	}
	const nextAdded = draft.addedGrants.slice()
	nextAdded[index] = updated
	return { ...draft, addedGrants: nextAdded }
}

export function stageRemoveAddedGrant(draft: StagingDraft, localId: string): StagingDraft {
	if (!draft.addedGrants.some((g) => g.localId === localId)) return draft
	return {
		...draft,
		addedGrants: draft.addedGrants.filter((g) => g.localId !== localId),
	}
}

export function stageUpdateGrant(
	draft: StagingDraft,
	baselineGrant: PermissionGrant,
	patch: {
		readonly pattern?: string
		readonly selector?: SerializedScopeSelector
		readonly effect?: PermissionEffect
		readonly expiresAt?: number | null
		readonly allowInactive?: boolean
	},
): StagingDraft {
	const { grantId } = baselineGrant
	const nextRevoked = omitNumericKey(draft.revokedGrants, grantId)
	const prev = draft.updatedGrants[grantId]

	const mergedPattern =
		patch.pattern !== undefined ? patch.pattern : (prev?.pattern ?? baselineGrant.pattern)
	const mergedSelector =
		patch.selector !== undefined
			? normalizeSelector(patch.selector)
			: (prev?.selector ?? baselineGrant.selector)
	const mergedEffect =
		patch.effect !== undefined ? patch.effect : (prev?.effect ?? baselineGrant.effect)
	const mergedExpiresAt =
		patch.expiresAt !== undefined
			? patch.expiresAt
			: prev?.expiresAt !== undefined
				? prev.expiresAt
				: baselineGrant.expiresAt
	const allowInactive = patch.allowInactive ?? prev?.allowInactive

	const changedPattern = mergedPattern !== baselineGrant.pattern
	const changedSelector = !selectorsEqual(mergedSelector, baselineGrant.selector)
	const changedEffect = mergedEffect !== baselineGrant.effect
	const changedExpiresAt = mergedExpiresAt !== baselineGrant.expiresAt

	if (!changedPattern && !changedSelector && !changedEffect && !changedExpiresAt) {
		return {
			...draft,
			revokedGrants: nextRevoked,
			updatedGrants: omitNumericKey(draft.updatedGrants, grantId),
		}
	}

	const nextUpdate: StagedGrantUpdate = {
		grantId,
		owner: baselineGrant.owner,
		definition: baselineGrant.definition,
		originalPattern: baselineGrant.pattern,
		...(changedPattern ? { pattern: mergedPattern } : {}),
		...(changedSelector ? { selector: mergedSelector } : {}),
		...(changedEffect ? { effect: mergedEffect } : {}),
		...(changedExpiresAt ? { expiresAt: mergedExpiresAt } : {}),
		...(allowInactive ? { allowInactive: true } : {}),
	}
	return {
		...draft,
		revokedGrants: nextRevoked,
		updatedGrants: { ...draft.updatedGrants, [grantId]: nextUpdate },
	}
}

export function stageRevokeGrant(
	draft: StagingDraft,
	baselineGrant: PermissionGrant,
): StagingDraft {
	const { grantId } = baselineGrant
	return {
		...draft,
		updatedGrants: omitNumericKey(draft.updatedGrants, grantId),
		revokedGrants: {
			...draft.revokedGrants,
			[grantId]: {
				grantId,
				owner: baselineGrant.owner,
				definition: baselineGrant.definition,
				pattern: baselineGrant.pattern,
				selector: baselineGrant.selector,
			},
		},
	}
}

export function undoGrantChange(draft: StagingDraft, grantId: number): StagingDraft {
	return {
		...draft,
		updatedGrants: omitNumericKey(draft.updatedGrants, grantId),
		revokedGrants: omitNumericKey(draft.revokedGrants, grantId),
	}
}

export function stageAddMembership(
	draft: StagingDraft,
	input: {
		readonly subjectKey: string
		readonly role: PolicyRoleRef
		readonly selector?: SerializedScopeSelector
		readonly expiresAt?: number | null
	},
): StagingDraft {
	if (input.role.kind === 'role' && input.role.roleId === BASE_ROLE_ID) return draft
	const subjectKey = input.subjectKey.trim()
	if (!subjectKey) return draft
	const normalizedSelector = normalizeSelector(input.selector ?? [])
	const idKey = membershipIdentityKey(subjectKey, input.role, normalizedSelector)

	const existingIndex = draft.addedMemberships.findIndex(
		(membership) =>
			membershipIdentityKey(membership.subjectKey, membership.role, membership.selector) === idKey,
	)
	if (existingIndex >= 0) {
		const prev = draft.addedMemberships[existingIndex]!
		const nextAdded = draft.addedMemberships.slice()
		nextAdded[existingIndex] = { ...prev, expiresAt: input.expiresAt ?? null }
		return { ...draft, addedMemberships: nextAdded }
	}

	const added: StagedMembershipAdd = {
		localId: `member-${draft.nextSeq}`,
		subjectKey,
		role: input.role,
		selector: normalizedSelector,
		expiresAt: input.expiresAt ?? null,
	}
	return {
		...draft,
		nextSeq: draft.nextSeq + 1,
		addedMemberships: [...draft.addedMemberships, added],
	}
}

export function stageUpdateAddedMembership(
	draft: StagingDraft,
	localId: string,
	patch: { readonly selector?: SerializedScopeSelector; readonly expiresAt?: number | null },
): StagingDraft {
	const index = draft.addedMemberships.findIndex((membership) => membership.localId === localId)
	if (index < 0) return draft
	const current = draft.addedMemberships[index]!
	const nextAdded = draft.addedMemberships.slice()
	nextAdded[index] = {
		...current,
		selector: patch.selector !== undefined ? normalizeSelector(patch.selector) : current.selector,
		expiresAt: patch.expiresAt !== undefined ? patch.expiresAt : current.expiresAt,
	}
	return { ...draft, addedMemberships: nextAdded }
}

export function stageRemoveAddedMembership(draft: StagingDraft, localId: string): StagingDraft {
	if (!draft.addedMemberships.some((membership) => membership.localId === localId)) return draft
	return {
		...draft,
		addedMemberships: draft.addedMemberships.filter((membership) => membership.localId !== localId),
	}
}

export function stageUpdateMembership(
	draft: StagingDraft,
	baselineMembership: PermissionMembership,
	patch: { readonly selector?: SerializedScopeSelector; readonly expiresAt?: number | null },
): StagingDraft {
	const { membershipId } = baselineMembership
	const nextRevoked = omitNumericKey(draft.revokedMemberships, membershipId)
	const prev = draft.updatedMemberships[membershipId]

	const mergedSelector =
		patch.selector !== undefined
			? normalizeSelector(patch.selector)
			: (prev?.selector ?? baselineMembership.selector)
	const mergedExpiresAt =
		patch.expiresAt !== undefined
			? patch.expiresAt
			: prev?.expiresAt !== undefined
				? prev.expiresAt
				: baselineMembership.expiresAt

	const changedSelector = !selectorsEqual(mergedSelector, baselineMembership.selector)
	const changedExpiresAt = mergedExpiresAt !== baselineMembership.expiresAt

	if (!changedSelector && !changedExpiresAt) {
		return {
			...draft,
			revokedMemberships: nextRevoked,
			updatedMemberships: omitNumericKey(draft.updatedMemberships, membershipId),
		}
	}

	return {
		...draft,
		revokedMemberships: nextRevoked,
		updatedMemberships: {
			...draft.updatedMemberships,
			[membershipId]: {
				membershipId,
				subjectKey: baselineMembership.subjectKey,
				roleId: baselineMembership.roleId,
				...(changedSelector ? { selector: mergedSelector } : {}),
				...(changedExpiresAt ? { expiresAt: mergedExpiresAt } : {}),
			},
		},
	}
}

export function stageRevokeMembership(
	draft: StagingDraft,
	baselineMembership: PermissionMembership,
): StagingDraft {
	const { membershipId } = baselineMembership
	return {
		...draft,
		updatedMemberships: omitNumericKey(draft.updatedMemberships, membershipId),
		revokedMemberships: {
			...draft.revokedMemberships,
			[membershipId]: {
				membershipId,
				subjectKey: baselineMembership.subjectKey,
				roleId: baselineMembership.roleId,
			},
		},
	}
}

export function undoMembershipChange(draft: StagingDraft, membershipId: number): StagingDraft {
	return {
		...draft,
		updatedMemberships: omitNumericKey(draft.updatedMemberships, membershipId),
		revokedMemberships: omitNumericKey(draft.revokedMemberships, membershipId),
	}
}

export function compileStagedChanges(
	draft: StagingDraft,
	baselineRoles: readonly PermissionRoleOverview[],
): PolicyChangeDto[] {
	const changes: PolicyChangeDto[] = []
	const deletedSet = new Set(draft.deletedRoleIds)

	// 1. Create new roles (including their initial parents so server sets parents once)
	for (const role of Object.values(draft.createdRoles)) {
		const validParents = role.parents.filter((parent) =>
			parent.kind === 'role'
				? !deletedSet.has(parent.roleId) && parent.roleId !== BASE_ROLE_ID
				: parent.ref in draft.createdRoles,
		)
		changes.push({
			kind: 'create-role',
			ref: role.ref,
			name: role.name,
			rank: role.rank,
			description: role.description,
			...(validParents.length > 0 ? { parents: validParents } : {}),
		})
	}

	// 2. Update existing roles
	for (const [idStr, update] of Object.entries(draft.updatedRoles)) {
		const roleId = Number(idStr)
		if (deletedSet.has(roleId)) continue
		if (
			update.name === undefined &&
			update.rank === undefined &&
			update.description === undefined
		) {
			continue
		}
		changes.push({
			kind: 'update-role',
			roleId,
			...(update.name !== undefined ? { name: update.name } : {}),
			...(update.rank !== undefined ? { rank: update.rank } : {}),
			...(update.description !== undefined ? { description: update.description } : {}),
		})
	}

	// 3. Delete roles
	for (const roleId of draft.deletedRoleIds) {
		if (roleId === BASE_ROLE_ID) continue
		changes.push({ kind: 'delete-role', roleId })
	}

	// 4. Set role parents for existing non-deleted roles
	for (const [idStr, parents] of Object.entries(draft.roleParents)) {
		const roleId = Number(idStr)
		if (roleId === BASE_ROLE_ID || deletedSet.has(roleId)) continue
		const validParents = sortRoleRefs(
			parents.filter((parent) =>
				parent.kind === 'role'
					? !deletedSet.has(parent.roleId) && parent.roleId !== BASE_ROLE_ID
					: parent.ref in draft.createdRoles,
			),
		)
		const baseline = baselineRoles.find((r) => r.roleId === roleId)
		const baselineParents: PolicyRoleRef[] = (baseline?.parentIds ?? [])
			.filter((pid) => !deletedSet.has(pid))
			.map((id) => ({ kind: 'role', roleId: id }))
		if (roleRefListsEqual(validParents, baselineParents)) continue
		changes.push({
			kind: 'set-role-parents',
			role: { kind: 'role', roleId },
			parents: validParents,
		})
	}

	// 5. Grants: revokes -> updates -> adds
	for (const revoke of Object.values(draft.revokedGrants)) {
		if (revoke.owner.kind === 'role' && deletedSet.has(revoke.owner.roleId)) continue
		changes.push({ kind: 'revoke-grant', grantId: revoke.grantId })
	}

	for (const update of Object.values(draft.updatedGrants)) {
		if (update.owner.kind === 'role' && deletedSet.has(update.owner.roleId)) continue
		changes.push({
			kind: 'update-grant',
			grantId: update.grantId,
			...(update.pattern !== undefined ? { pattern: update.pattern } : {}),
			...(update.selector !== undefined ? { selector: update.selector } : {}),
			...(update.effect !== undefined ? { effect: update.effect } : {}),
			...(update.expiresAt !== undefined ? { expiresAt: update.expiresAt } : {}),
			...(update.allowInactive ? { allowInactive: true } : {}),
		})
	}

	for (const grant of draft.addedGrants) {
		if (grant.owner.kind === 'role' && deletedSet.has(grant.owner.roleId)) continue
		if (grant.owner.kind === 'new-role' && !(grant.owner.ref in draft.createdRoles)) continue
		changes.push({
			kind: 'set-grant',
			owner: grant.owner,
			target: { definition: grant.definition, pattern: grant.pattern },
			selector: grant.selector,
			effect: grant.effect,
			expiresAt: grant.expiresAt,
			...(grant.allowInactive ? { allowInactive: true } : {}),
		})
	}

	// 6. Memberships: revokes -> updates -> adds
	for (const revoke of Object.values(draft.revokedMemberships)) {
		if (deletedSet.has(revoke.roleId)) continue
		changes.push({ kind: 'revoke-membership', membershipId: revoke.membershipId })
	}

	for (const update of Object.values(draft.updatedMemberships)) {
		if (deletedSet.has(update.roleId)) continue
		changes.push({
			kind: 'update-membership',
			membershipId: update.membershipId,
			...(update.selector !== undefined ? { selector: update.selector } : {}),
			...(update.expiresAt !== undefined ? { expiresAt: update.expiresAt } : {}),
		})
	}

	for (const member of draft.addedMemberships) {
		if (member.role.kind === 'role') {
			if (deletedSet.has(member.role.roleId)) continue
			changes.push({
				kind: 'assign-role',
				subjectKey: member.subjectKey,
				roleId: member.role.roleId,
				selector: member.selector,
				expiresAt: member.expiresAt,
			})
		} else {
			if (!(member.role.ref in draft.createdRoles)) continue
			changes.push({
				kind: 'assign-role',
				subjectKey: member.subjectKey,
				roleRef: member.role.ref,
				selector: member.selector,
				expiresAt: member.expiresAt,
			})
		}
	}

	return changes
}

export function buildRoleNameMap(
	baselineRoles: readonly PermissionRoleOverview[],
	draft: StagingDraft,
): ReadonlyMap<string, string> {
	const map = new Map<string, string>()
	for (const role of baselineRoles) {
		const updatedName = draft.updatedRoles[role.roleId]?.name
		map.set(`role:${role.roleId}`, updatedName ?? role.name)
	}
	for (const role of Object.values(draft.createdRoles)) {
		map.set(`new:${role.ref}`, role.name)
	}
	return map
}

function resolveOwnerLabel(
	owner: PermissionChangeOwner,
	roleNameMap: ReadonlyMap<string, string>,
	locale: Locale,
): string {
	if (owner.kind === 'subject') return owner.subjectKey
	const key = roleRefKey(owner)
	return (
		roleNameMap.get(key) ??
		(owner.kind === 'role' ? m.role_number({ roleId: owner.roleId }, { locale }) : owner.ref)
	)
}

function resolveRoleRefLabel(
	ref: PolicyRoleRef,
	roleNameMap: ReadonlyMap<string, string>,
	locale: Locale,
): string {
	return (
		roleNameMap.get(roleRefKey(ref)) ??
		(ref.kind === 'role' ? m.role_number({ roleId: ref.roleId }, { locale }) : ref.ref)
	)
}

export function describeStagedChanges(
	draft: StagingDraft,
	roleNameMap: ReadonlyMap<string, string>,
	locale: Locale = baseLocale,
): readonly StagedDiffItem[] {
	const items: StagedDiffItem[] = []

	for (const role of Object.values(draft.createdRoles)) {
		const rankLabel = role.rank !== null ? `Rank ${role.rank}` : m.unranked({}, { locale })
		items.push({
			id: `create-role:${role.ref}`,
			kind: 'add',
			category: 'role',
			targetLabel: role.name,
			summary: m.draft_create_role({ name: role.name, rankLabel }, { locale }),
			undo: (current) => stageDeleteNewRole(current, role.ref),
		})
	}

	for (const [idStr, update] of Object.entries(draft.updatedRoles)) {
		const roleId = Number(idStr)
		const label = roleNameMap.get(`role:${roleId}`) ?? m.role_number({ roleId }, { locale })
		const parts: string[] = []
		if (update.name !== undefined)
			parts.push(m.draft_rename_role({ name: update.name }, { locale }))
		if (update.rank !== undefined)
			parts.push(
				update.rank === null ? m.draft_remove_rank({}, { locale }) : `Rank → ${update.rank}`,
			)
		if (update.description !== undefined)
			parts.push(
				update.description === null
					? m.draft_clear_note({}, { locale })
					: m.draft_update_note({}, { locale }),
			)
		items.push({
			id: `update-role:${roleId}`,
			kind: 'update',
			category: 'role',
			targetLabel: label,
			summary: m.draft_update_role({ value1: parts.join('、') }, { locale }),
			undo: (current) => ({
				...current,
				updatedRoles: omitNumericKey(current.updatedRoles, roleId),
			}),
		})
	}

	for (const roleId of draft.deletedRoleIds) {
		const label = roleNameMap.get(`role:${roleId}`) ?? m.role_number({ roleId }, { locale })
		items.push({
			id: `delete-role:${roleId}`,
			kind: 'remove',
			category: 'role',
			targetLabel: label,
			summary: m.draft_delete_role({ label }, { locale }),
			undo: (current) => undoDeleteRole(current, roleId),
		})
	}

	for (const [idStr, parents] of Object.entries(draft.roleParents)) {
		const roleId = Number(idStr)
		const label = roleNameMap.get(`role:${roleId}`) ?? m.role_number({ roleId }, { locale })
		const parentNames = parents.map((p) => resolveRoleRefLabel(p, roleNameMap, locale))
		items.push({
			id: `set-parents:${roleId}`,
			kind: 'update',
			category: 'parents',
			targetLabel: label,
			summary:
				parentNames.length > 0
					? m.draft_set_parents({ value1: parentNames.join('、') }, { locale })
					: m.draft_clear_parents({}, { locale }),
			undo: (current) => ({
				...current,
				roleParents: omitNumericKey(current.roleParents, roleId),
			}),
		})
	}

	for (const grant of draft.addedGrants) {
		const targetLabel = resolveOwnerLabel(grant.owner, roleNameMap, locale)
		items.push({
			id: `add-grant:${grant.localId}`,
			kind: 'add',
			category: 'grant',
			targetLabel,
			summary: `${grant.effect === 'allow' ? m.allow({}, { locale }) : m.deny({}, { locale })} ${grant.pattern}`,
			undo: (current) => stageRemoveAddedGrant(current, grant.localId),
		})
	}

	for (const update of Object.values(draft.updatedGrants)) {
		const targetLabel = resolveOwnerLabel(update.owner, roleNameMap, locale)
		const parts: string[] = []
		if (update.effect !== undefined)
			parts.push(
				update.effect === 'allow'
					? m.draft_change_to_allow({}, { locale })
					: m.draft_change_to_deny({}, { locale }),
			)
		if (update.pattern !== undefined)
			parts.push(m.draft_change_pattern({ pattern: update.pattern }, { locale }))
		if (update.selector !== undefined) parts.push(m.draft_change_context({}, { locale }))
		if (update.expiresAt !== undefined)
			parts.push(
				update.expiresAt === null
					? m.draft_set_permanent({}, { locale })
					: m.draft_change_expiry({}, { locale }),
			)
		items.push({
			id: `update-grant:${update.grantId}`,
			kind: 'update',
			category: 'grant',
			targetLabel,
			summary: `${update.pattern ?? update.originalPattern}（${parts.join('、')}）`,
			undo: (current) => undoGrantChange(current, update.grantId),
		})
	}

	for (const revoke of Object.values(draft.revokedGrants)) {
		const targetLabel = resolveOwnerLabel(revoke.owner, roleNameMap, locale)
		items.push({
			id: `revoke-grant:${revoke.grantId}`,
			kind: 'remove',
			category: 'grant',
			targetLabel,
			summary: m.draft_revoke_rule({ pattern: revoke.pattern }, { locale }),
			undo: (current) => undoGrantChange(current, revoke.grantId),
		})
	}

	for (const member of draft.addedMemberships) {
		const roleName = resolveRoleRefLabel(member.role, roleNameMap, locale)
		items.push({
			id: `add-member:${member.localId}`,
			kind: 'add',
			category: 'membership',
			targetLabel: member.subjectKey,
			summary: m.draft_bind_role({ roleName }, { locale }),
			undo: (current) => stageRemoveAddedMembership(current, member.localId),
		})
	}

	for (const update of Object.values(draft.updatedMemberships)) {
		const roleName =
			roleNameMap.get(`role:${update.roleId}`) ??
			m.role_number({ roleId: update.roleId }, { locale })
		const parts: string[] = []
		if (update.selector !== undefined) parts.push(m.draft_change_context({}, { locale }))
		if (update.expiresAt !== undefined)
			parts.push(
				update.expiresAt === null
					? m.draft_set_permanent({}, { locale })
					: m.draft_change_expiry({}, { locale }),
			)
		items.push({
			id: `update-member:${update.membershipId}`,
			kind: 'update',
			category: 'membership',
			targetLabel: update.subjectKey,
			summary: m.draft_change_binding({ roleName, value2: parts.join('、') }, { locale }),
			undo: (current) => undoMembershipChange(current, update.membershipId),
		})
	}

	for (const revoke of Object.values(draft.revokedMemberships)) {
		const roleName =
			roleNameMap.get(`role:${revoke.roleId}`) ??
			m.role_number({ roleId: revoke.roleId }, { locale })
		items.push({
			id: `revoke-member:${revoke.membershipId}`,
			kind: 'remove',
			category: 'membership',
			targetLabel: revoke.subjectKey,
			summary: m.draft_remove_binding({ roleName }, { locale }),
			undo: (current) => undoMembershipChange(current, revoke.membershipId),
		})
	}

	return items
}

export function countStagedChanges(draft: StagingDraft): number {
	return (
		Object.keys(draft.createdRoles).length +
		Object.keys(draft.updatedRoles).length +
		draft.deletedRoleIds.length +
		Object.keys(draft.roleParents).length +
		draft.addedGrants.length +
		Object.keys(draft.updatedGrants).length +
		Object.keys(draft.revokedGrants).length +
		draft.addedMemberships.length +
		Object.keys(draft.updatedMemberships).length +
		Object.keys(draft.revokedMemberships).length
	)
}

export function hasSubjectStagedChanges(draft: StagingDraft, subjectKey: string): boolean {
	if (
		draft.addedGrants.some((g) => g.owner.kind === 'subject' && g.owner.subjectKey === subjectKey)
	)
		return true
	if (
		Object.values(draft.updatedGrants).some(
			(g) => g.owner.kind === 'subject' && g.owner.subjectKey === subjectKey,
		)
	)
		return true
	if (
		Object.values(draft.revokedGrants).some(
			(g) => g.owner.kind === 'subject' && g.owner.subjectKey === subjectKey,
		)
	)
		return true
	if (draft.addedMemberships.some((membership) => membership.subjectKey === subjectKey)) return true
	if (
		Object.values(draft.updatedMemberships).some(
			(membership) => membership.subjectKey === subjectKey,
		)
	)
		return true
	if (
		Object.values(draft.revokedMemberships).some(
			(membership) => membership.subjectKey === subjectKey,
		)
	)
		return true
	return false
}

export function applyDraftToRoles(
	baselineRoles: readonly PermissionRoleOverview[],
	draft: StagingDraft,
): readonly ProjectedRole[] {
	const deletedSet = new Set(draft.deletedRoleIds)
	const result: ProjectedRole[] = []

	for (const role of baselineRoles) {
		const isRemoved = deletedSet.has(role.roleId)
		const update = draft.updatedRoles[role.roleId]
		const stagedParents = draft.roleParents[role.roleId]
		const parents: readonly PolicyRoleRef[] = stagedParents
			? stagedParents
			: role.parentIds
					.filter((pid) => !deletedSet.has(pid))
					.map((pid) => ({ kind: 'role' as const, roleId: pid }))

		const addedGrantsForRole = draft.addedGrants.filter(
			(g) => g.owner.kind === 'role' && g.owner.roleId === role.roleId,
		).length
		const revokedGrantsForRole = Object.values(draft.revokedGrants).filter(
			(g) => g.owner.kind === 'role' && g.owner.roleId === role.roleId,
		).length
		const updatedGrantsForRole = Object.values(draft.updatedGrants).filter(
			(g) => g.owner.kind === 'role' && g.owner.roleId === role.roleId,
		).length

		const addedMembersForRole = draft.addedMemberships.filter(
			(membership) => membership.role.kind === 'role' && membership.role.roleId === role.roleId,
		).length
		const revokedMembersForRole = Object.values(draft.revokedMemberships).filter(
			(membership) => membership.roleId === role.roleId,
		).length
		const updatedMembersForRole = Object.values(draft.updatedMemberships).filter(
			(membership) => membership.roleId === role.roleId,
		).length

		const status: RowStatus = isRemoved ? 'removed' : update || stagedParents ? 'modified' : 'clean'

		const dirty =
			status !== 'clean' ||
			addedGrantsForRole > 0 ||
			revokedGrantsForRole > 0 ||
			updatedGrantsForRole > 0 ||
			addedMembersForRole > 0 ||
			revokedMembersForRole > 0 ||
			updatedMembersForRole > 0

		result.push({
			ref: { kind: 'role', roleId: role.roleId },
			key: `role:${role.roleId}`,
			roleId: role.roleId,
			refId: null,
			name: update?.name ?? role.name,
			rank: update?.rank !== undefined ? update.rank : role.rank,
			description: update?.description !== undefined ? update.description : role.description,
			parents,
			isBase: role.isBase,
			grantCount: Math.max(0, role.grantCount + addedGrantsForRole - revokedGrantsForRole),
			memberCount: Math.max(0, role.memberCount + addedMembersForRole - revokedMembersForRole),
			status,
			dirty,
		})
	}

	for (const created of Object.values(draft.createdRoles)) {
		const grantCount = draft.addedGrants.filter(
			(g) => g.owner.kind === 'new-role' && g.owner.ref === created.ref,
		).length
		const memberCount = draft.addedMemberships.filter(
			(membership) => membership.role.kind === 'new-role' && membership.role.ref === created.ref,
		).length
		result.push({
			ref: { kind: 'new-role', ref: created.ref },
			key: `new:${created.ref}`,
			roleId: null,
			refId: created.ref,
			name: created.name,
			rank: created.rank,
			description: created.description,
			parents: created.parents,
			isBase: false,
			grantCount,
			memberCount,
			status: 'added',
			dirty: true,
		})
	}

	return result
}

export function applyDraftToOwnerPolicy(
	selection: EntitySelection,
	baselinePolicy: PermissionOwnerPolicy | undefined,
	draft: StagingDraft,
): {
	readonly directGrants: readonly ProjectedGrantRow[]
	readonly inheritedGrants: readonly PermissionInheritedGrant[]
	readonly memberships: readonly ProjectedMembershipRow[]
} {
	const targetOwnerKey = ownerRefKey(selection)
	const directGrants: ProjectedGrantRow[] = []

	if (baselinePolicy) {
		for (const grant of baselinePolicy.directGrants) {
			if (grant.grantId in draft.revokedGrants) {
				directGrants.push({
					rowKey: `existing:${grant.grantId}`,
					grantId: grant.grantId,
					localId: null,
					owner: grant.owner,
					definition: grant.definition,
					pattern: grant.pattern,
					selector: grant.selector,
					effect: grant.effect,
					expiresAt: grant.expiresAt,
					status: 'removed',
					baseline: grant,
				})
				continue
			}
			const update = draft.updatedGrants[grant.grantId]
			if (update) {
				directGrants.push({
					rowKey: `existing:${grant.grantId}`,
					grantId: grant.grantId,
					localId: null,
					owner: grant.owner,
					definition: grant.definition,
					pattern: update.pattern ?? grant.pattern,
					selector: update.selector ?? grant.selector,
					effect: update.effect ?? grant.effect,
					expiresAt: update.expiresAt !== undefined ? update.expiresAt : grant.expiresAt,
					...(update.allowInactive ? { allowInactive: true } : {}),
					status: 'modified',
					baseline: grant,
				})
				continue
			}
			directGrants.push({
				rowKey: `existing:${grant.grantId}`,
				grantId: grant.grantId,
				localId: null,
				owner: grant.owner,
				definition: grant.definition,
				pattern: grant.pattern,
				selector: grant.selector,
				effect: grant.effect,
				expiresAt: grant.expiresAt,
				status: 'clean',
				baseline: grant,
			})
		}
	}

	for (const added of draft.addedGrants) {
		if (ownerRefKey(added.owner) !== targetOwnerKey) continue
		directGrants.push({
			rowKey: `local:${added.localId}`,
			grantId: null,
			localId: added.localId,
			owner: added.owner,
			definition: added.definition,
			pattern: added.pattern,
			selector: added.selector,
			effect: added.effect,
			expiresAt: added.expiresAt,
			...(added.allowInactive ? { allowInactive: true } : {}),
			status: 'added',
		})
	}

	const memberships: ProjectedMembershipRow[] = []
	if (baselinePolicy) {
		for (const membership of baselinePolicy.memberships) {
			if (membership.membershipId in draft.revokedMemberships) {
				memberships.push({
					rowKey: `existing:${membership.membershipId}`,
					membershipId: membership.membershipId,
					localId: null,
					subjectKey: membership.subjectKey,
					role: { kind: 'role', roleId: membership.roleId },
					selector: membership.selector,
					expiresAt: membership.expiresAt,
					status: 'removed',
					baseline: membership,
				})
				continue
			}
			const update = draft.updatedMemberships[membership.membershipId]
			if (update) {
				memberships.push({
					rowKey: `existing:${membership.membershipId}`,
					membershipId: membership.membershipId,
					localId: null,
					subjectKey: membership.subjectKey,
					role: { kind: 'role', roleId: membership.roleId },
					selector: update.selector ?? membership.selector,
					expiresAt: update.expiresAt !== undefined ? update.expiresAt : membership.expiresAt,
					status: 'modified',
					baseline: membership,
				})
				continue
			}
			memberships.push({
				rowKey: `existing:${membership.membershipId}`,
				membershipId: membership.membershipId,
				localId: null,
				subjectKey: membership.subjectKey,
				role: { kind: 'role', roleId: membership.roleId },
				selector: membership.selector,
				expiresAt: membership.expiresAt,
				status: 'clean',
				baseline: membership,
			})
		}
	}

	for (const added of draft.addedMemberships) {
		const matches =
			selection.kind === 'subject'
				? added.subjectKey === selection.subjectKey
				: roleRefKey(added.role) === targetOwnerKey
		if (!matches) continue
		memberships.push({
			rowKey: `local:${added.localId}`,
			membershipId: null,
			localId: added.localId,
			subjectKey: added.subjectKey,
			role: added.role,
			selector: added.selector,
			expiresAt: added.expiresAt,
			status: 'added',
		})
	}

	return {
		directGrants,
		inheritedGrants: baselinePolicy?.inheritedGrants ?? [],
		memberships,
	}
}
