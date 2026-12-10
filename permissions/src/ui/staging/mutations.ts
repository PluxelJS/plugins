import type { Perm } from '@pluxel/services/permissions'
import type { PluginDefinitionAddress } from '@pluxel/core'
import { castDraft, create, type Draft } from 'mutative'
import {
	BASE_ROLE_ID,
	type PermissionChangeOwner,
	type PermissionGrant,
	type PermissionMembership,
	type PermissionRoleOverview,
	type PermissionRoleRef,
	type PermissionScopeSelectorDto,
} from '../../contracts.ts'
import {
	grantIdentityKey,
	membershipIdentityKey,
	normalizeDescription,
	normalizeSelector,
	ownerRefKey,
	roleRefKey,
	roleRefListsEqual,
	selectorsEqual,
	sortRoleRefs,
} from './keys.ts'
import type {
	StagedGrantAdd,
	StagedGrantUpdate,
	StagedMembershipAdd,
	StagedRoleUpdate,
	StagingDraft,
} from './types.ts'

let autoFreeze = Boolean(
	(import.meta as { env?: { VITEST?: unknown } }).env?.VITEST ||
	(typeof process !== 'undefined' && process.env?.VITEST),
)

export function setStagingAutoFreeze(enabled: boolean): void {
	autoFreeze = enabled
}

export function isStagingAutoFreezeEnabled(): boolean {
	return autoFreeze
}

function updateDraft(
	draft: StagingDraft,
	recipe: (state: Draft<StagingDraft>) => void,
): StagingDraft {
	return create(draft, recipe, { enableAutoFreeze: autoFreeze })
}

function deleteEntriesWhere<V>(
	record: Record<string, V> | Record<number, V>,
	predicate: (value: V) => boolean,
): void {
	const map = record as Record<string, V>
	for (const key of Object.keys(map)) {
		if (predicate(map[key]!)) {
			delete map[key]
		}
	}
}

function stripRoleParentReferences(
	state: Draft<StagingDraft>,
	targetKey: string,
	baselineRoles?: readonly PermissionRoleOverview[],
): void {
	for (const role of Object.values(state.createdRoles)) {
		if (role.parents.some((parent) => roleRefKey(parent) === targetKey)) {
			role.parents = role.parents.filter((parent) => roleRefKey(parent) !== targetKey)
		}
	}
	const deletedSet = baselineRoles ? new Set(state.deletedRoleIds) : undefined
	for (const key of Object.keys(state.roleParents)) {
		const roleId = Number(key)
		const parents = state.roleParents[roleId]!
		if (!parents.some((parent) => roleRefKey(parent) === targetKey)) continue
		const remaining = parents.filter((parent) => roleRefKey(parent) !== targetKey)
		if (baselineRoles && deletedSet) {
			const baseline = baselineRoles.find((entry) => entry.roleId === roleId)
			const baselineParents: PermissionRoleRef[] = (baseline?.parentIds ?? [])
				.filter((pid) => !deletedSet.has(pid))
				.map((pid) => ({ kind: 'role', roleId: pid }))
			if (roleRefListsEqual(remaining, baselineParents)) {
				delete state.roleParents[roleId]
				continue
			}
		}
		state.roleParents[roleId] = remaining
	}
}

function stripAddedRoleReferences(state: Draft<StagingDraft>, targetKey: string): void {
	if (state.addedGrants.some((grant) => ownerRefKey(grant.owner) === targetKey)) {
		state.addedGrants = state.addedGrants.filter((grant) => ownerRefKey(grant.owner) !== targetKey)
	}
	if (state.addedMemberships.some((membership) => roleRefKey(membership.role) === targetKey)) {
		state.addedMemberships = state.addedMemberships.filter(
			(membership) => roleRefKey(membership.role) !== targetKey,
		)
	}
}

function applyNewRoleUpdate(
	state: Draft<StagingDraft>,
	ref: string,
	patch: {
		readonly name?: string
		readonly rank?: number | null
		readonly description?: string | null
		readonly parents?: readonly PermissionRoleRef[]
	},
): void {
	const current = state.createdRoles[ref]
	if (!current) return
	if (patch.name !== undefined && patch.name !== current.name) {
		current.name = patch.name
	}
	if (patch.rank !== undefined && patch.rank !== current.rank) {
		current.rank = patch.rank
	}
	if (patch.description !== undefined) {
		const nextDescription = normalizeDescription(patch.description) ?? null
		if (nextDescription !== current.description) {
			current.description = nextDescription
		}
	}
	if (patch.parents !== undefined) {
		const nextParents = sortRoleRefs(
			patch.parents.filter((parent) => !(parent.kind === 'new-role' && parent.ref === ref)),
		)
		if (!roleRefListsEqual(nextParents, current.parents)) {
			current.parents = castDraft(nextParents)
		}
	}
}

function applyRoleUpdate(
	state: Draft<StagingDraft>,
	baselineRole: Pick<PermissionRoleOverview, 'roleId' | 'name' | 'rank' | 'description' | 'isBase'>,
	patch: StagedRoleUpdate,
): void {
	const { roleId } = baselineRole
	if (state.deletedRoleIds.includes(roleId)) return
	const prev = state.updatedRoles[roleId]
	const mergedName = patch.name !== undefined ? patch.name : (prev?.name ?? baselineRole.name)
	const mergedRank = baselineRole.isBase
		? null
		: patch.rank !== undefined
			? patch.rank
			: prev?.rank !== undefined
				? prev.rank
				: baselineRole.rank
	const mergedDesc =
		patch.description !== undefined
			? (normalizeDescription(patch.description) ?? null)
			: prev?.description !== undefined
				? prev.description
				: baselineRole.description

	const diff: { name?: string; rank?: number | null; description?: string | null } = {}
	if (mergedName !== baselineRole.name) diff.name = mergedName
	if (mergedRank !== baselineRole.rank) diff.rank = mergedRank
	if (mergedDesc !== baselineRole.description) diff.description = mergedDesc

	if (Object.keys(diff).length === 0) {
		if (roleId in state.updatedRoles) delete state.updatedRoles[roleId]
		return
	}
	if (
		prev &&
		prev.name === diff.name &&
		prev.rank === diff.rank &&
		prev.description === diff.description
	) {
		return
	}
	state.updatedRoles[roleId] = diff
}

export function stageCreateRole(
	draft: StagingDraft,
	input: {
		readonly name: string
		readonly rank?: number | null
		readonly description?: string | null
		readonly parents?: readonly PermissionRoleRef[]
	},
): { readonly draft: StagingDraft; readonly ref: string } {
	const ref = `new-role-${draft.nextSeq}`
	const nextDraft = updateDraft(draft, (state) => {
		state.nextSeq += 1
		state.createdRoles[ref] = castDraft({
			ref,
			name: input.name.trim(),
			rank: input.rank ?? null,
			description: normalizeDescription(input.description) ?? null,
			parents: sortRoleRefs(input.parents ?? []),
		})
	})
	return { ref, draft: nextDraft }
}

export function stageUpdateNewRole(
	draft: StagingDraft,
	ref: string,
	patch: {
		readonly name?: string
		readonly rank?: number | null
		readonly description?: string | null
		readonly parents?: readonly PermissionRoleRef[]
	},
): StagingDraft {
	if (!(ref in draft.createdRoles)) return draft
	return updateDraft(draft, (state) => {
		applyNewRoleUpdate(state, ref, patch)
	})
}

export function stageDeleteNewRole(
	draft: StagingDraft,
	ref: string,
	baselineRoles?: readonly PermissionRoleOverview[],
): StagingDraft {
	if (!(ref in draft.createdRoles)) return draft
	const targetKey = `new:${ref}`
	return updateDraft(draft, (state) => {
		delete state.createdRoles[ref]
		stripRoleParentReferences(state, targetKey, baselineRoles)
		stripAddedRoleReferences(state, targetKey)
	})
}

export function stageUpdateRole(
	draft: StagingDraft,
	baselineRole: Pick<PermissionRoleOverview, 'roleId' | 'name' | 'rank' | 'description' | 'isBase'>,
	patch: StagedRoleUpdate,
): StagingDraft {
	if (draft.deletedRoleIds.includes(baselineRole.roleId)) return draft
	return updateDraft(draft, (state) => {
		applyRoleUpdate(state, baselineRole, patch)
	})
}

export function undoRoleUpdate(draft: StagingDraft, roleId: number): StagingDraft {
	if (!(roleId in draft.updatedRoles)) return draft
	return updateDraft(draft, (state) => {
		delete state.updatedRoles[roleId]
	})
}

export function stageDeleteRole(
	draft: StagingDraft,
	roleId: number,
	baselineRoles?: readonly PermissionRoleOverview[],
): StagingDraft {
	if (roleId === BASE_ROLE_ID || draft.deletedRoleIds.includes(roleId)) return draft
	const targetKey = `role:${roleId}`
	return updateDraft(draft, (state) => {
		state.deletedRoleIds.push(roleId)
		stripRoleParentReferences(state, targetKey, baselineRoles)
		if (roleId in state.updatedRoles) delete state.updatedRoles[roleId]
		if (roleId in state.roleParents) delete state.roleParents[roleId]
		stripAddedRoleReferences(state, targetKey)
		deleteEntriesWhere(
			state.updatedGrants,
			(update) => update.owner.kind === 'role' && update.owner.roleId === roleId,
		)
		deleteEntriesWhere(
			state.revokedGrants,
			(revoke) => revoke.owner.kind === 'role' && revoke.owner.roleId === roleId,
		)
		deleteEntriesWhere(state.updatedMemberships, (update) => update.roleId === roleId)
		deleteEntriesWhere(state.revokedMemberships, (revoke) => revoke.roleId === roleId)
	})
}

export function undoDeleteRole(draft: StagingDraft, roleId: number): StagingDraft {
	const index = draft.deletedRoleIds.indexOf(roleId)
	if (index < 0) return draft
	return updateDraft(draft, (state) => {
		state.deletedRoleIds.splice(index, 1)
	})
}

export function stageSetRoleParents(
	draft: StagingDraft,
	role: PermissionRoleRef,
	parents: readonly PermissionRoleRef[],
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

	const baseline = baselineRoles.find((entry) => entry.roleId === role.roleId)
	const baselineParents: PermissionRoleRef[] = (baseline?.parentIds ?? [])
		.filter((pid) => !deletedSet.has(pid))
		.map((roleId) => ({ kind: 'role', roleId }))

	if (roleRefListsEqual(cleaned, baselineParents)) {
		if (!(role.roleId in draft.roleParents)) return draft
		return updateDraft(draft, (state) => {
			delete state.roleParents[role.roleId]
		})
	}
	const existing = draft.roleParents[role.roleId]
	if (existing && roleRefListsEqual(existing, cleaned)) return draft
	return updateDraft(draft, (state) => {
		state.roleParents[role.roleId] = castDraft(cleaned)
	})
}

export function undoRoleParentsChange(draft: StagingDraft, roleId: number): StagingDraft {
	if (!(roleId in draft.roleParents)) return draft
	return updateDraft(draft, (state) => {
		delete state.roleParents[roleId]
	})
}

/**
 * Reorders ranked roles into clean descending multiples of 10 (`N * 10, (N - 1) * 10, ..., 10`),
 * staging updates only for roles whose rank actually differs from baseline.
 */
export function reorderRankedRoles(
	draft: StagingDraft,
	baselineRoles: readonly PermissionRoleOverview[],
	orderedRoles: readonly (number | PermissionRoleRef)[],
): StagingDraft {
	const count = orderedRoles.length
	if (count === 0) return draft
	const baselineById = new Map<number, PermissionRoleOverview>()
	for (const role of baselineRoles) baselineById.set(role.roleId, role)

	return updateDraft(draft, (state) => {
		for (let index = 0; index < count; index++) {
			const target = orderedRoles[index]!
			const nextRank = (count - index) * 10
			if (typeof target === 'number' || target.kind === 'role') {
				const roleId = typeof target === 'number' ? target : target.roleId
				const baseline = baselineById.get(roleId)
				if (!baseline || baseline.isBase) continue
				applyRoleUpdate(state, baseline, { rank: nextRank })
			} else {
				applyNewRoleUpdate(state, target.ref, { rank: nextRank })
			}
		}
	})
}

export function stageAddGrant(
	draft: StagingDraft,
	input: {
		readonly owner: PermissionChangeOwner
		readonly definition: PluginDefinitionAddress
		readonly pattern: string
		readonly selector?: PermissionScopeSelectorDto
		readonly effect: Perm.ActionEffect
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
			(revoke) =>
				grantIdentityKey(revoke.owner, revoke.definition, revoke.pattern, revoke.selector) ===
				idKey,
		)
		if (matchingRevoke) {
			const updated: StagedGrantUpdate = {
				grantId: matchingRevoke.grantId,
				owner: matchingRevoke.owner,
				definition: matchingRevoke.definition,
				originalPattern: matchingRevoke.pattern,
				effect: input.effect,
				expiresAt: input.expiresAt ?? null,
				...(input.allowInactive ? { allowInactive: true } : {}),
			}
			return updateDraft(draft, (state) => {
				delete state.revokedGrants[matchingRevoke.grantId]
				state.updatedGrants[matchingRevoke.grantId] = castDraft(updated)
			})
		}
	}

	const existingIndex = draft.addedGrants.findIndex(
		(grant) =>
			grantIdentityKey(grant.owner, grant.definition, grant.pattern, grant.selector) === idKey,
	)
	if (existingIndex >= 0) {
		return updateDraft(draft, (state) => {
			const target = state.addedGrants[existingIndex]!
			target.effect = input.effect
			target.expiresAt = input.expiresAt ?? null
			if (input.allowInactive) target.allowInactive = true
		})
	}

	return updateDraft(draft, (state) => {
		const added: StagedGrantAdd = {
			localId: `grant-${state.nextSeq}`,
			owner: input.owner,
			definition: input.definition,
			pattern: input.pattern,
			selector: normalizedSelector,
			effect: input.effect,
			expiresAt: input.expiresAt ?? null,
			...(input.allowInactive ? { allowInactive: true } : {}),
		}
		state.nextSeq += 1
		state.addedGrants.push(castDraft(added))
	})
}

export function stageUpdateAddedGrant(
	draft: StagingDraft,
	localId: string,
	patch: {
		readonly pattern?: string
		readonly selector?: PermissionScopeSelectorDto
		readonly effect?: Perm.ActionEffect
		readonly expiresAt?: number | null
		readonly allowInactive?: boolean
	},
): StagingDraft {
	const index = draft.addedGrants.findIndex((grant) => grant.localId === localId)
	if (index < 0) return draft
	return updateDraft(draft, (state) => {
		const target = state.addedGrants[index]!
		if (patch.pattern !== undefined) target.pattern = patch.pattern
		if (patch.selector !== undefined) target.selector = castDraft(normalizeSelector(patch.selector))
		if (patch.effect !== undefined) target.effect = patch.effect
		if (patch.expiresAt !== undefined) target.expiresAt = patch.expiresAt
		if (patch.allowInactive !== undefined) {
			if (patch.allowInactive) target.allowInactive = true
			else delete target.allowInactive
		}
	})
}

export function stageRemoveAddedGrant(draft: StagingDraft, localId: string): StagingDraft {
	const index = draft.addedGrants.findIndex((grant) => grant.localId === localId)
	if (index < 0) return draft
	return updateDraft(draft, (state) => {
		state.addedGrants.splice(index, 1)
	})
}

export function stageUpdateGrant(
	draft: StagingDraft,
	baselineGrant: PermissionGrant,
	patch: {
		readonly pattern?: string
		readonly selector?: PermissionScopeSelectorDto
		readonly effect?: Perm.ActionEffect
		readonly expiresAt?: number | null
		readonly allowInactive?: boolean
	},
): StagingDraft {
	const { grantId } = baselineGrant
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
		if (!(grantId in draft.revokedGrants) && !(grantId in draft.updatedGrants)) return draft
		return updateDraft(draft, (state) => {
			if (grantId in state.revokedGrants) delete state.revokedGrants[grantId]
			if (grantId in state.updatedGrants) delete state.updatedGrants[grantId]
		})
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
	return updateDraft(draft, (state) => {
		if (grantId in state.revokedGrants) delete state.revokedGrants[grantId]
		state.updatedGrants[grantId] = castDraft(nextUpdate)
	})
}

export function stageRevokeGrant(
	draft: StagingDraft,
	baselineGrant: PermissionGrant,
): StagingDraft {
	const { grantId } = baselineGrant
	return updateDraft(draft, (state) => {
		if (grantId in state.updatedGrants) delete state.updatedGrants[grantId]
		state.revokedGrants[grantId] = castDraft({
			grantId,
			owner: baselineGrant.owner,
			definition: baselineGrant.definition,
			pattern: baselineGrant.pattern,
			selector: baselineGrant.selector,
		})
	})
}

export function undoGrantChange(draft: StagingDraft, grantId: number): StagingDraft {
	if (!(grantId in draft.updatedGrants) && !(grantId in draft.revokedGrants)) return draft
	return updateDraft(draft, (state) => {
		if (grantId in state.updatedGrants) delete state.updatedGrants[grantId]
		if (grantId in state.revokedGrants) delete state.revokedGrants[grantId]
	})
}

export function stageAddMembership(
	draft: StagingDraft,
	input: {
		readonly subjectKey: string
		readonly role: PermissionRoleRef
		readonly selector?: PermissionScopeSelectorDto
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
		return updateDraft(draft, (state) => {
			state.addedMemberships[existingIndex]!.expiresAt = input.expiresAt ?? null
		})
	}

	return updateDraft(draft, (state) => {
		const added: StagedMembershipAdd = {
			localId: `member-${state.nextSeq}`,
			subjectKey,
			role: input.role,
			selector: normalizedSelector,
			expiresAt: input.expiresAt ?? null,
		}
		state.nextSeq += 1
		state.addedMemberships.push(castDraft(added))
	})
}

export function stageUpdateAddedMembership(
	draft: StagingDraft,
	localId: string,
	patch: { readonly selector?: PermissionScopeSelectorDto; readonly expiresAt?: number | null },
): StagingDraft {
	const index = draft.addedMemberships.findIndex((membership) => membership.localId === localId)
	if (index < 0) return draft
	return updateDraft(draft, (state) => {
		const target = state.addedMemberships[index]!
		if (patch.selector !== undefined) target.selector = castDraft(normalizeSelector(patch.selector))
		if (patch.expiresAt !== undefined) target.expiresAt = patch.expiresAt
	})
}

export function stageRemoveAddedMembership(draft: StagingDraft, localId: string): StagingDraft {
	const index = draft.addedMemberships.findIndex((membership) => membership.localId === localId)
	if (index < 0) return draft
	return updateDraft(draft, (state) => {
		state.addedMemberships.splice(index, 1)
	})
}

export function stageUpdateMembership(
	draft: StagingDraft,
	baselineMembership: PermissionMembership,
	patch: { readonly selector?: PermissionScopeSelectorDto; readonly expiresAt?: number | null },
): StagingDraft {
	const { membershipId } = baselineMembership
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
		if (
			!(membershipId in draft.revokedMemberships) &&
			!(membershipId in draft.updatedMemberships)
		) {
			return draft
		}
		return updateDraft(draft, (state) => {
			if (membershipId in state.revokedMemberships) delete state.revokedMemberships[membershipId]
			if (membershipId in state.updatedMemberships) delete state.updatedMemberships[membershipId]
		})
	}

	return updateDraft(draft, (state) => {
		if (membershipId in state.revokedMemberships) delete state.revokedMemberships[membershipId]
		state.updatedMemberships[membershipId] = castDraft({
			membershipId,
			subjectKey: baselineMembership.subjectKey,
			roleId: baselineMembership.roleId,
			...(changedSelector ? { selector: mergedSelector } : {}),
			...(changedExpiresAt ? { expiresAt: mergedExpiresAt } : {}),
		})
	})
}

export function stageRevokeMembership(
	draft: StagingDraft,
	baselineMembership: PermissionMembership,
): StagingDraft {
	const { membershipId } = baselineMembership
	return updateDraft(draft, (state) => {
		if (membershipId in state.updatedMemberships) delete state.updatedMemberships[membershipId]
		state.revokedMemberships[membershipId] = {
			membershipId,
			subjectKey: baselineMembership.subjectKey,
			roleId: baselineMembership.roleId,
		}
	})
}

export function undoMembershipChange(draft: StagingDraft, membershipId: number): StagingDraft {
	if (!(membershipId in draft.updatedMemberships) && !(membershipId in draft.revokedMemberships)) {
		return draft
	}
	return updateDraft(draft, (state) => {
		if (membershipId in state.updatedMemberships) delete state.updatedMemberships[membershipId]
		if (membershipId in state.revokedMemberships) delete state.revokedMemberships[membershipId]
	})
}
