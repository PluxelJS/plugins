import { baseLocale, type Locale } from '#i18n'
import { m } from '#i18n/messages'
import type {
	PermissionChangeOwner,
	PermissionInheritedGrant,
	PermissionOwnerPolicy,
	PermissionRoleOverview,
	PermissionRoleRef,
} from '../../contracts.ts'
import { ownerRefKey, roleRefKey } from './keys.ts'
import {
	stageDeleteNewRole,
	stageRemoveAddedGrant,
	stageRemoveAddedMembership,
	undoDeleteRole,
	undoGrantChange,
	undoMembershipChange,
	undoRoleParentsChange,
	undoRoleUpdate,
} from './mutations.ts'
import type {
	EntitySelection,
	ProjectedGrantRow,
	ProjectedMembershipRow,
	ProjectedRole,
	RowStatus,
	StagedDiffItem,
	StagingDraft,
} from './types.ts'

function groupRoleChildren(roles: readonly ProjectedRole[]) {
	const children = new Map<string, ProjectedRole[]>()
	for (const candidate of roles) {
		for (const parent of candidate.parents) {
			const key = roleRefKey(parent)
			const group = children.get(key)
			if (group) group.push(candidate)
			else children.set(key, [candidate])
		}
	}

	return children
}

interface RoleTreeRow {
	readonly key: string
	readonly role: ProjectedRole
	readonly depth: number
}

/** Keep the sidebar's rank/name order and show a shared role under each of its parents. */
export function buildRoleTreeRows(sortedRoles: readonly ProjectedRole[]): readonly RoleTreeRow[] {
	const included = new Set(sortedRoles.map((role) => role.key))
	const children = groupRoleChildren(sortedRoles)
	const pending: RoleTreeRow[] = []
	for (let index = sortedRoles.length - 1; index >= 0; index--) {
		const role = sortedRoles[index]!
		if (role.parents.every((parent) => !included.has(roleRefKey(parent)))) {
			pending.push({ key: role.key, role, depth: 0 })
		}
	}
	const rows: RoleTreeRow[] = []
	while (pending.length > 0) {
		const row = pending.pop()!
		rows.push(row)
		const group = children.get(row.role.key)
		if (!group) continue
		// Each edge gets one row. Only the first occurrence expands the role's children.
		children.delete(row.role.key)
		for (let index = group.length - 1; index >= 0; index--) {
			const child = group[index]!
			pending.push({ key: `${row.role.key}/${child.key}`, role: child, depth: row.depth + 1 })
		}
	}
	return rows
}

export function projectRoleRelations(roles: readonly ProjectedRole[], role: ProjectedRole) {
	const active = roles.filter((candidate) => candidate.status !== 'removed')
	const children = groupRoleChildren(active)
	const addableParentKeys = new Set<string>()
	if (!role.isBase && role.status !== 'removed') {
		// Set iteration visits newly added descendants once, even along diamond paths.
		const excluded = new Set([role.key])
		for (const key of excluded) for (const child of children.get(key) ?? []) excluded.add(child.key)
		for (const parent of role.parents) excluded.add(roleRefKey(parent))
		for (const candidate of active) {
			if (!candidate.isBase && !excluded.has(candidate.key)) addableParentKeys.add(candidate.key)
		}
	}
	return { childRoles: children.get(role.key) ?? [], addableParentKeys }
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

function joinParts(parts: readonly string[], locale: Locale): string {
	return parts.join(locale.startsWith('zh') ? '、' : ', ')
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
	ref: PermissionRoleRef,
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
	baselineRoles?: readonly PermissionRoleOverview[],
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
			undo: (current) => stageDeleteNewRole(current, role.ref, baselineRoles),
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
			summary: m.draft_update_role({ value1: joinParts(parts, locale) }, { locale }),
			undo: (current) => undoRoleUpdate(current, roleId),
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
		const parentNames = parents.map((parent) => resolveRoleRefLabel(parent, roleNameMap, locale))
		items.push({
			id: `set-parents:${roleId}`,
			kind: 'update',
			category: 'parents',
			targetLabel: label,
			summary:
				parentNames.length > 0
					? m.draft_set_parents({ value1: joinParts(parentNames, locale) }, { locale })
					: m.draft_clear_parents({}, { locale }),
			undo: (current) => undoRoleParentsChange(current, roleId),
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
			sortPlugin: grant.definition === '*' ? '*' : grant.definition.exportName,
			sortPattern: grant.pattern,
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
		const effectivePattern = update.pattern ?? update.originalPattern
		items.push({
			id: `update-grant:${update.grantId}`,
			kind: 'update',
			category: 'grant',
			targetLabel,
			summary: m.draft_update_rule(
				{ pattern: effectivePattern, details: joinParts(parts, locale) },
				{ locale },
			),
			sortPlugin: update.definition === '*' ? '*' : update.definition.exportName,
			sortPattern: effectivePattern,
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
			sortPlugin: revoke.definition === '*' ? '*' : revoke.definition.exportName,
			sortPattern: revoke.pattern,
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
			sortPattern: roleName,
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
			summary: m.draft_change_binding({ roleName, value2: joinParts(parts, locale) }, { locale }),
			sortPattern: roleName,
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
			sortPattern: roleName,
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
		draft.addedGrants.some(
			(grant) => grant.owner.kind === 'subject' && grant.owner.subjectKey === subjectKey,
		)
	)
		return true
	if (
		Object.values(draft.updatedGrants).some(
			(grant) => grant.owner.kind === 'subject' && grant.owner.subjectKey === subjectKey,
		)
	)
		return true
	if (
		Object.values(draft.revokedGrants).some(
			(grant) => grant.owner.kind === 'subject' && grant.owner.subjectKey === subjectKey,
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

interface RoleCounters {
	addedGrants: number
	revokedGrants: number
	updatedGrants: number
	addedMembers: number
	revokedMembers: number
	updatedMembers: number
}

function getRoleCounters(map: Map<string, RoleCounters>, key: string): RoleCounters {
	let counters = map.get(key)
	if (!counters) {
		counters = {
			addedGrants: 0,
			revokedGrants: 0,
			updatedGrants: 0,
			addedMembers: 0,
			revokedMembers: 0,
			updatedMembers: 0,
		}
		map.set(key, counters)
	}
	return counters
}

export function applyDraftToRoles(
	baselineRoles: readonly PermissionRoleOverview[],
	draft: StagingDraft,
): readonly ProjectedRole[] {
	const deletedSet = new Set(draft.deletedRoleIds)
	const countersByRole = new Map<string, RoleCounters>()

	for (const grant of draft.addedGrants) {
		if (grant.owner.kind === 'subject') continue
		getRoleCounters(countersByRole, ownerRefKey(grant.owner)).addedGrants += 1
	}
	for (const revoke of Object.values(draft.revokedGrants)) {
		if (revoke.owner.kind === 'role') {
			getRoleCounters(countersByRole, `role:${revoke.owner.roleId}`).revokedGrants += 1
		}
	}
	for (const update of Object.values(draft.updatedGrants)) {
		if (update.owner.kind === 'role') {
			getRoleCounters(countersByRole, `role:${update.owner.roleId}`).updatedGrants += 1
		}
	}
	for (const membership of draft.addedMemberships) {
		getRoleCounters(countersByRole, roleRefKey(membership.role)).addedMembers += 1
	}
	for (const revoke of Object.values(draft.revokedMemberships)) {
		getRoleCounters(countersByRole, `role:${revoke.roleId}`).revokedMembers += 1
	}
	for (const update of Object.values(draft.updatedMemberships)) {
		getRoleCounters(countersByRole, `role:${update.roleId}`).updatedMembers += 1
	}

	const result: ProjectedRole[] = []

	for (const role of baselineRoles) {
		const roleKey = `role:${role.roleId}`
		const isRemoved = deletedSet.has(role.roleId)
		const update = draft.updatedRoles[role.roleId]
		const stagedParents = draft.roleParents[role.roleId]
		const parents: readonly PermissionRoleRef[] = stagedParents
			? stagedParents
			: role.parentIds
					.filter((pid) => !deletedSet.has(pid))
					.map((pid) => ({ kind: 'role' as const, roleId: pid }))

		const counters = countersByRole.get(roleKey)
		const addedGrants = counters?.addedGrants ?? 0
		const revokedGrants = counters?.revokedGrants ?? 0
		const updatedGrants = counters?.updatedGrants ?? 0
		const addedMembers = counters?.addedMembers ?? 0
		const revokedMembers = counters?.revokedMembers ?? 0
		const updatedMembers = counters?.updatedMembers ?? 0

		const status: RowStatus = isRemoved ? 'removed' : update || stagedParents ? 'modified' : 'clean'
		const dirty =
			status !== 'clean' ||
			addedGrants > 0 ||
			revokedGrants > 0 ||
			updatedGrants > 0 ||
			addedMembers > 0 ||
			revokedMembers > 0 ||
			updatedMembers > 0

		result.push({
			ref: { kind: 'role', roleId: role.roleId },
			key: roleKey,
			roleId: role.roleId,
			refId: null,
			name: update?.name ?? role.name,
			rank: update?.rank !== undefined ? update.rank : role.rank,
			description: update?.description !== undefined ? update.description : role.description,
			parents,
			isBase: role.isBase,
			grantCount: Math.max(0, role.grantCount + addedGrants - revokedGrants),
			memberCount: Math.max(0, role.memberCount + addedMembers - revokedMembers),
			status,
			dirty,
		})
	}

	for (const created of Object.values(draft.createdRoles)) {
		const roleKey = `new:${created.ref}`
		const counters = countersByRole.get(roleKey)
		result.push({
			ref: { kind: 'new-role', ref: created.ref },
			key: roleKey,
			roleId: null,
			refId: created.ref,
			name: created.name,
			rank: created.rank,
			description: created.description,
			parents: created.parents,
			isBase: false,
			grantCount: counters?.addedGrants ?? 0,
			memberCount: counters?.addedMembers ?? 0,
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
