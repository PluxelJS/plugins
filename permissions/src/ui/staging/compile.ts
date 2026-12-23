import {
	ALL_PERMISSIONS_DEFINITION,
	ALL_PERMISSIONS_TARGET,
	BASE_ROLE_ID,
	type PermissionRoleOverview,
	type PermissionRoleRef,
} from '../../contracts.ts'
import type { PermissionPolicyChangeDto } from '../../workbench.ts'
import { roleRefListsEqual, sortRoleRefs } from './keys.ts'
import type { StagingDraft } from './types.ts'

export function compileStagedChanges(
	draft: StagingDraft,
	baselineRoles: readonly PermissionRoleOverview[],
): PermissionPolicyChangeDto[] {
	const changes: PermissionPolicyChangeDto[] = []
	const deletedSet = new Set(draft.deletedRoleIds)
	const baselineById = new Map<number, PermissionRoleOverview>()
	for (const role of baselineRoles) baselineById.set(role.roleId, role)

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
		const baseline = baselineById.get(roleId)
		const baselineParents: PermissionRoleRef[] = (baseline?.parentIds ?? [])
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
			target:
				grant.definition === ALL_PERMISSIONS_DEFINITION
					? ALL_PERMISSIONS_TARGET
					: { definition: grant.definition, pattern: grant.pattern },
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
		} else if (!(member.role.ref in draft.createdRoles)) continue
		changes.push({
			kind: 'set-membership',
			subjectKey: member.subjectKey,
			role: member.role,
			selector: member.selector,
			expiresAt: member.expiresAt,
		})
	}

	return changes
}
