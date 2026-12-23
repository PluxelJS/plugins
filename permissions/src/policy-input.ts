import {
	formatPermissionScopeId,
	type Perm,
	type PermissionEngine,
} from '@pluxel/services/permissions'
import { parsePattern, type PermissionCatalog } from './catalog.ts'
import {
	ALL_PERMISSIONS_DEFINITION,
	BASE_ROLE_ID,
	type PermissionChangeOwner,
	type PermissionGrantKey,
	type PermissionMembershipKey,
	type PermissionRole,
	type PermissionSelector,
	type PermissionPolicyChange,
	type PermissionRoleRef,
} from './contracts.ts'
import {
	effect,
	fields,
	integer,
	InvalidPolicy,
	parseGrantTarget,
	permissionOwner,
	roleId,
	textKey,
} from './input.ts'
import {
	storedOwner,
	type StoredBatch,
	type StoredChange,
	type StoredRole,
	type StoredScope,
} from './policy-store.ts'
import {
	computeRoleAncestors,
	publicRole,
	type ParentEdit,
	type PolicySnapshot,
	type RoleState,
} from './runtime.ts'
import { encodeStoredSelector } from './scope.ts'
import { sha256 } from './sha256.ts'

export function policyField<T>(field: string, normalize: () => T): T {
	try {
		return normalize()
	} catch (error) {
		if (error instanceof TypeError) throw new InvalidPolicy(field, error.message)
		throw error
	}
}

function checkedRank(value: number | null, field: string): number | null {
	if (value === null) return null
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
		throw new InvalidPolicy(field, 'Rank must be null or a nonnegative safe integer')
	return value === 0 ? 0 : value
}

function checkedDescription(value: string | null, field: string): string | null {
	if (value === null) return null
	return policyField(field, () => textKey(value, 'description'))
}

export function storeSelector(
	scopes: PermissionEngine.ScopeCatalog,
	selector: PermissionSelector | undefined,
): StoredScope {
	const native = Array.isArray(selector)
		? scopes.selectorFromDto(selector)
		: (selector as Perm.ScopeSelector | undefined)
	const terms = scopes.serialize(native)
	const selectorJson = encodeStoredSelector(terms)
	const single = terms.length === 1 && terms[0]!.values.length === 1 ? terms[0] : undefined
	return {
		selectorJson,
		selectorHash: terms.length > 0 ? sha256(selectorJson) : '',
		primaryScopeKey: single
			? formatPermissionScopeId({ definition: single.definition, key: single.key })
			: null,
		primaryScopeVal: single?.values[0] ?? null,
	}
}

function normalizeChangeOwner(input: PermissionChangeOwner, field: string): PermissionChangeOwner {
	if (input?.kind === 'new-role') {
		policyField(field, () => fields(input, ' kind ref ', 'owner'))
		return { kind: 'new-role', ref: policyField(`${field}.ref`, () => textKey(input.ref, 'ref')) }
	}
	return policyField(field, () => permissionOwner(input))
}

function normalizeRoleRef(input: PermissionRoleRef, field: string): PermissionRoleRef {
	if (input?.kind === 'role') {
		policyField(field, () => fields(input, ' kind roleId ', 'role reference'))
		return { kind: 'role', roleId: policyField(`${field}.roleId`, () => roleId(input.roleId)) }
	}
	if (input?.kind === 'new-role') {
		policyField(field, () => fields(input, ' kind ref ', 'role reference'))
		return { kind: 'new-role', ref: policyField(`${field}.ref`, () => textKey(input.ref, 'ref')) }
	}
	throw new InvalidPolicy(field, 'role reference kind must be role or new-role')
}

function normalizeRoleRefList(
	input: readonly PermissionRoleRef[],
	field: string,
): readonly PermissionRoleRef[] {
	if (!Array.isArray(input)) throw new InvalidPolicy(field, 'parents must be an array')
	return input.map((entry, idx) => normalizeRoleRef(entry, `${field}[${idx}]`))
}

function grantKey(input: PermissionGrantKey, scopes: PermissionEngine.ScopeCatalog, field: string) {
	return {
		...storedOwner(policyField(`${field}.owner`, () => permissionOwner(input.owner))),
		...policyField(`${field}.target`, () => parseGrantTarget(input.target)),
		...policyField(`${field}.selector`, () => storeSelector(scopes, input.selector)),
	}
}

function membershipKey(
	input: PermissionMembershipKey,
	scopes: PermissionEngine.ScopeCatalog,
	field: string,
) {
	return {
		subjectKey: policyField(`${field}.subjectKey`, () => textKey(input.subjectKey, 'subjectKey')),
		roleId: policyField(`${field}.roleId`, () => roleId(input.roleId)),
		...policyField(`${field}.selector`, () => storeSelector(scopes, input.selector)),
	}
}

type NormalizedChange =
	| Exclude<StoredChange, { kind: 'set-grant' | 'set-membership' }>
	| {
			readonly kind: 'set-grant'
			readonly owner: PermissionChangeOwner
			readonly definitionKey: string
			readonly pattern: string
			readonly scope: StoredScope
			readonly effect: Perm.ActionEffect
			readonly expiresAt: number | null
			readonly allowInactive: boolean
	  }
	| {
			readonly kind: 'set-membership'
			readonly subjectKey: string
			readonly role: PermissionRoleRef
			readonly scope: StoredScope
			readonly expiresAt: number | null
	  }
	| {
			readonly kind: 'create-role'
			readonly ref?: string
			readonly name: string
			readonly rank: number | null
			readonly description: string | null
			readonly parents?: readonly PermissionRoleRef[]
	  }
	| {
			readonly kind: 'update-role'
			readonly roleId: number
			readonly name?: string
			readonly rank?: number | null
			readonly description?: string | null
	  }
	| { readonly kind: 'delete-role'; readonly roleId: number }
	| {
			readonly kind: 'set-role-parents'
			readonly role: PermissionRoleRef
			readonly parents: readonly PermissionRoleRef[]
	  }

export function normalizeChange(
	change: PermissionPolicyChange,
	catalog: PermissionCatalog,
	index: number,
): NormalizedChange {
	const field = `changes[${index}]`
	const assertFields = (names: string) =>
		policyField(field, () => fields(change, names, 'policy change'))
	switch (change?.kind) {
		case 'set-grant': {
			assertFields(' kind owner target selector effect expiresAt allowInactive ')
			if (change.allowInactive !== undefined && typeof change.allowInactive !== 'boolean')
				throw new InvalidPolicy(`${field}.allowInactive`, 'allowInactive must be a boolean')
			const resolved = policyField(`${field}.target`, () => parseGrantTarget(change.target))
			return {
				kind: change.kind,
				allowInactive: change.allowInactive === true,
				owner: normalizeChangeOwner(change.owner, `${field}.owner`),
				...resolved,
				scope: policyField(`${field}.selector`, () =>
					storeSelector(catalog.scopes, change.selector),
				),
				effect: policyField(`${field}.effect`, () => effect(change.effect)),
				expiresAt: change.expiresAt ?? null,
			}
		}
		case 'update-grant': {
			assertFields(' kind grantId pattern target selector effect expiresAt allowInactive ')
			if (change.allowInactive !== undefined && typeof change.allowInactive !== 'boolean')
				throw new InvalidPolicy(`${field}.allowInactive`, 'allowInactive must be a boolean')
			const hasPattern = change.pattern !== undefined
			const hasTarget = change.target !== undefined
			if (hasPattern && hasTarget) {
				throw new InvalidPolicy(`${field}.target`, 'Cannot combine pattern and target')
			}
			let pattern: string | undefined
			let definitionKey: string | undefined
			if (hasTarget) {
				const resolved = policyField(`${field}.target`, () => parseGrantTarget(change.target!))
				definitionKey = resolved.definitionKey
				pattern = resolved.pattern
			} else if (hasPattern) {
				pattern = policyField(`${field}.pattern`, () => parsePattern(change.pattern))
			}
			return {
				kind: change.kind,
				grantId: policyField(`${field}.grantId`, () => integer(change.grantId, 'grantId', 1)),
				allowInactive: change.allowInactive === true,
				...(definitionKey !== undefined ? { definitionKey } : {}),
				...(pattern !== undefined ? { pattern } : {}),
				...(change.selector !== undefined
					? {
							scope: policyField(`${field}.selector`, () =>
								storeSelector(catalog.scopes, change.selector),
							),
						}
					: {}),
				...(change.effect !== undefined
					? { effect: policyField(`${field}.effect`, () => effect(change.effect)) }
					: {}),
				...(change.expiresAt !== undefined ? { expiresAt: change.expiresAt } : {}),
			}
		}
		case 'revoke-grant':
			assertFields(' kind grantId ')
			return {
				kind: change.kind,
				grantId: policyField(`${field}.grantId`, () => integer(change.grantId, 'grantId', 1)),
			}
		case 'revoke-grant-by-key':
			assertFields(' kind owner target selector ')
			return { kind: change.kind, row: grantKey(change, catalog.scopes, field) }
		case 'set-membership': {
			assertFields(' kind subjectKey role selector expiresAt ')
			return {
				kind: change.kind,
				subjectKey: policyField(`${field}.subjectKey`, () =>
					textKey(change.subjectKey, 'subjectKey'),
				),
				role: normalizeRoleRef(change.role, `${field}.role`),
				scope: policyField(`${field}.selector`, () =>
					storeSelector(catalog.scopes, change.selector),
				),
				expiresAt: change.expiresAt ?? null,
			}
		}
		case 'update-membership':
			assertFields(' kind membershipId selector expiresAt ')
			return {
				kind: change.kind,
				membershipId: policyField(`${field}.membershipId`, () =>
					integer(change.membershipId, 'membershipId', 1),
				),
				...(change.selector !== undefined
					? {
							scope: policyField(`${field}.selector`, () =>
								storeSelector(catalog.scopes, change.selector),
							),
						}
					: {}),
				...(change.expiresAt !== undefined ? { expiresAt: change.expiresAt } : {}),
			}
		case 'revoke-membership':
			assertFields(' kind membershipId ')
			return {
				kind: change.kind,
				membershipId: policyField(`${field}.membershipId`, () =>
					integer(change.membershipId, 'membershipId', 1),
				),
			}
		case 'revoke-membership-by-key':
			assertFields(' kind subjectKey roleId selector ')
			return { kind: change.kind, row: membershipKey(change, catalog.scopes, field) }
		case 'create-role':
			assertFields(' kind ref name rank description parents ')
			return {
				kind: change.kind,
				...(change.ref !== undefined
					? { ref: policyField(`${field}.ref`, () => textKey(change.ref, 'ref')) }
					: {}),
				name: policyField(`${field}.name`, () => textKey(change.name, 'name')),
				rank: checkedRank(change.rank ?? null, `${field}.rank`),
				description: checkedDescription(change.description ?? null, `${field}.description`),
				...(change.parents !== undefined
					? { parents: normalizeRoleRefList(change.parents, `${field}.parents`) }
					: {}),
			}
		case 'update-role':
			assertFields(' kind roleId name rank description ')
			return {
				kind: change.kind,
				roleId: policyField(`${field}.roleId`, () => roleId(change.roleId)),
				...(change.name !== undefined
					? { name: policyField(`${field}.name`, () => textKey(change.name, 'name')) }
					: {}),
				...(change.rank !== undefined ? { rank: checkedRank(change.rank, `${field}.rank`) } : {}),
				...(change.description !== undefined
					? { description: checkedDescription(change.description, `${field}.description`) }
					: {}),
			}
		case 'delete-role': {
			assertFields(' kind roleId ')
			const id = policyField(`${field}.roleId`, () => roleId(change.roleId))
			if (id === BASE_ROLE_ID)
				throw new InvalidPolicy(`${field}.roleId`, 'Base role cannot be deleted')
			return { kind: change.kind, roleId: id }
		}
		case 'set-role-parents':
			assertFields(' kind role parents ')
			return {
				kind: change.kind,
				role: normalizeRoleRef(change.role, `${field}.role`),
				parents: normalizeRoleRefList(change.parents, `${field}.parents`),
			}
		default:
			throw new InvalidPolicy(`${field}.kind`, 'Unknown policy change kind')
	}
}

export function requireRole(snapshot: PolicySnapshot, id: number, field: string) {
	const role = snapshot.roles.get(id)
	if (!role) throw new InvalidPolicy(field, 'Permission role does not exist')
	return role
}

export function requireExplicitRole(id: number, field: string) {
	if (id === BASE_ROLE_ID) throw new InvalidPolicy(field, 'Base role has no explicit memberships')
}

function assertFutureExpiry(expiresAt: number | null, now: number, field: string) {
	if (
		expiresAt !== null &&
		(typeof expiresAt !== 'number' ||
			!Number.isSafeInteger(expiresAt) ||
			expiresAt <= now ||
			expiresAt < 0)
	) {
		throw new InvalidPolicy(field, 'Expiry must be Unix milliseconds after the current time')
	}
}

function assertPatternActive(
	catalog: PermissionCatalog,
	definition: string,
	pattern: string,
	field: string,
) {
	if (definition === ALL_PERMISSIONS_DEFINITION) {
		if (pattern !== '*') {
			throw new InvalidPolicy(field, 'Global wildcard target only supports pattern "*"')
		}
		return
	}
	if (catalog.expand(definition, pattern).next().done) {
		throw new InvalidPolicy(
			field,
			catalog.entries(definition).next().done
				? 'Plugin definition has no active actions'
				: 'Pattern matches no active action of this definition',
		)
	}
}

interface ResolvedBatch {
	readonly batch: StoredBatch
	readonly roleState: RoleState
	readonly createdRoles: Readonly<Record<string, number>> | undefined
	readonly changedRoles: ReadonlySet<number>
}

export function resolveChanges(
	changes: readonly NormalizedChange[],
	catalog: PermissionCatalog,
	snapshot: PolicySnapshot,
	now: number,
): ResolvedBatch {
	catalog.refresh()

	// Share all untouched roles with the published snapshot. Grant-only writes never copy the map.
	let draft: Map<number, PermissionRole> | undefined
	const editRoles = () => (draft ??= new Map(snapshot.roles))

	// Allocate every ID before resolving references, including forward references.
	const roleInserts: StoredRole[] = []
	let nextRoleId = snapshot.nextRoleId
	const createdRefs = new Map<string, number>()
	const createdByIndex = new Map<number, number>()
	for (const [index, change] of changes.entries()) {
		if (change.kind !== 'create-role') continue
		const field = `changes[${index}]`
		if (change.ref !== undefined && createdRefs.has(change.ref)) {
			throw new InvalidPolicy(`${field}.ref`, `Duplicate new-role ref: ${change.ref}`)
		}
		if (!Number.isSafeInteger(nextRoleId)) {
			throw new InvalidPolicy(field, 'Role ID space exhausted')
		}
		const id = nextRoleId++
		if (change.ref !== undefined) createdRefs.set(change.ref, id)
		createdByIndex.set(index, id)
		const row = {
			roleId: id,
			name: change.name,
			rank: change.rank,
			description: change.description,
		}
		roleInserts.push(row)
		editRoles().set(id, publicRole(row))
	}

	const resolveRef = (ref: PermissionRoleRef, field: string): number => {
		if (ref.kind === 'role') return ref.roleId
		const allocated = createdRefs.get(ref.ref)
		if (allocated === undefined) {
			throw new InvalidPolicy(field, `Unknown new-role ref: ${ref.ref}`)
		}
		return allocated
	}

	const updatedRoles = new Set<number>()
	const deletedRolesSeen = new Set<number>()
	const roleDeletes: number[] = []
	const roleUpdates: StoredRole[] = []

	for (const [index, change] of changes.entries()) {
		const field = `changes[${index}]`
		if (change.kind === 'update-role') {
			const id = change.roleId
			if (deletedRolesSeen.has(id)) {
				throw new InvalidPolicy(
					`${field}.roleId`,
					'Role cannot be updated and deleted in the same batch',
				)
			}
			if (updatedRoles.has(id)) {
				throw new InvalidPolicy(field, 'The same role is updated more than once')
			}
			updatedRoles.add(id)
			const existing = requireRole(snapshot, id, `${field}.roleId`)
			const nextRank = change.rank === undefined ? existing.rank : change.rank
			if (existing.isBase && nextRank !== null) {
				throw new InvalidPolicy(`${field}.rank`, 'Base role rank must be null')
			}
			const nextName = change.name ?? existing.name
			const nextDescription =
				change.description === undefined ? existing.description : change.description
			if (
				nextName !== existing.name ||
				nextRank !== existing.rank ||
				nextDescription !== existing.description
			) {
				const row = { roleId: id, name: nextName, rank: nextRank, description: nextDescription }
				roleUpdates.push(row)
				editRoles().set(id, publicRole(row, existing.parentIds))
			}
		} else if (change.kind === 'delete-role') {
			const id = change.roleId
			if (updatedRoles.has(id)) {
				throw new InvalidPolicy(
					`${field}.roleId`,
					'Role cannot be updated and deleted in the same batch',
				)
			}
			if (deletedRolesSeen.has(id)) {
				throw new InvalidPolicy(field, 'The same role is deleted more than once')
			}
			deletedRolesSeen.add(id)
			if (snapshot.roles.has(id)) {
				roleDeletes.push(id)
				editRoles().delete(id)
			}
		}
	}

	// Mirror SQLite ON DELETE CASCADE before comparing explicit edits to remaining edges.
	const changedRoles = new Set(roleDeletes)
	if (roleDeletes.length > 0) {
		const surviving = editRoles()
		for (const [id, role] of surviving) {
			if (!role.parentIds.some((parent) => deletedRolesSeen.has(parent))) continue
			const remaining = role.parentIds.filter((parent) => !deletedRolesSeen.has(parent))
			surviving.set(id, publicRole(role, remaining))
			changedRoles.add(id)
		}
	}

	const parentDeletes: number[] = []
	const parentInserts: { childRoleId: number; parentRoleId: number }[] = []
	const parentEdits = new Map<number, ParentEdit>()
	for (const [index, change] of changes.entries()) {
		if (change.kind !== 'create-role' && change.kind !== 'set-role-parents') continue
		if (change.parents === undefined) continue
		const field = `changes[${index}]`
		const roleField = change.kind === 'create-role' ? field : `${field}.role`
		const targetId =
			change.kind === 'create-role'
				? createdByIndex.get(index)!
				: resolveRef(change.role, roleField)
		if (targetId === BASE_ROLE_ID) {
			throw new InvalidPolicy(roleField, 'Base role cannot inherit from other roles')
		}
		const target = (draft ?? snapshot.roles).get(targetId)
		if (!target) {
			throw new InvalidPolicy(
				roleField,
				deletedRolesSeen.has(targetId)
					? 'Role is deleted in this batch'
					: 'Permission role does not exist',
			)
		}
		if (parentEdits.has(targetId)) {
			throw new InvalidPolicy(field, 'Parents for the same role are specified more than once')
		}
		parentEdits.set(targetId, { index, previous: target.parentIds })
		const resolved = new Set<number>()
		for (const [pIndex, ref] of change.parents.entries()) {
			const pField = `${field}.parents[${pIndex}]`
			const parentId = resolveRef(ref, pField)
			if (parentId === BASE_ROLE_ID) {
				throw new InvalidPolicy(pField, 'Base role cannot be a parent role')
			}
			if (parentId === targetId) {
				throw new InvalidPolicy(pField, 'A role cannot inherit from itself')
			}
			if (!(draft ?? snapshot.roles).has(parentId)) {
				throw new InvalidPolicy(
					pField,
					deletedRolesSeen.has(parentId)
						? 'Parent role is deleted in this batch'
						: 'Parent role does not exist',
				)
			}
			resolved.add(parentId)
		}
		if (
			target.parentIds.length === resolved.size &&
			target.parentIds.every((id) => resolved.has(id))
		)
			continue
		const next = publicRole(target, [...resolved])
		editRoles().set(targetId, next)
		if (snapshot.roles.has(targetId)) changedRoles.add(targetId)
		if (target.parentIds.length > 0) parentDeletes.push(targetId)
		for (const parentRoleId of next.parentIds) {
			parentInserts.push({ childRoleId: targetId, parentRoleId })
		}
	}

	// Validate the graph and prepare its ancestor index before committing any changes.
	const roles = draft ?? snapshot.roles
	const roleAncestors =
		roleDeletes.length > 0 || parentDeletes.length > 0 || parentInserts.length > 0
			? computeRoleAncestors(roles, parentEdits)
			: snapshot.roleAncestors

	const storedChanges: StoredChange[] = []
	for (const [index, change] of changes.entries()) {
		const field = `changes[${index}]`
		switch (change.kind) {
			case 'set-grant': {
				const owner =
					change.owner.kind === 'new-role'
						? ({
								kind: 'role',
								roleId: resolveRef(change.owner, `${field}.owner.ref`),
							} as const)
						: change.owner
				if (owner.kind === 'role' && !roles.has(owner.roleId)) {
					throw new InvalidPolicy(
						`${field}.owner.roleId`,
						deletedRolesSeen.has(owner.roleId)
							? 'Role is deleted in this batch'
							: 'Permission role does not exist',
					)
				}
				if (!change.allowInactive) {
					assertPatternActive(catalog, change.definitionKey, change.pattern, `${field}.target`)
				}
				assertFutureExpiry(change.expiresAt, now, `${field}.expiresAt`)
				storedChanges.push({
					kind: 'set-grant',
					index,
					row: {
						...storedOwner(owner),
						definitionKey: change.definitionKey,
						pattern: change.pattern,
						...change.scope,
						effect: change.effect,
						expiresAt: change.expiresAt,
					},
				})
				break
			}
			case 'set-membership': {
				const roleField = change.role.kind === 'role' ? `${field}.role.roleId` : `${field}.role.ref`
				const resolvedRoleId = resolveRef(change.role, roleField)
				requireExplicitRole(resolvedRoleId, roleField)
				if (!roles.has(resolvedRoleId)) {
					throw new InvalidPolicy(
						roleField,
						deletedRolesSeen.has(resolvedRoleId)
							? 'Role is deleted in this batch'
							: 'Permission role does not exist',
					)
				}
				assertFutureExpiry(change.expiresAt, now, `${field}.expiresAt`)
				storedChanges.push({
					kind: 'set-membership',
					index,
					row: {
						subjectKey: change.subjectKey,
						roleId: resolvedRoleId,
						...change.scope,
						expiresAt: change.expiresAt,
					},
				})
				break
			}
			case 'update-grant':
			case 'update-membership':
				if (change.expiresAt !== undefined)
					assertFutureExpiry(change.expiresAt, now, `${field}.expiresAt`)
				storedChanges.push({ ...change, index })
				break
			case 'revoke-grant':
			case 'revoke-grant-by-key':
			case 'revoke-membership':
			case 'revoke-membership-by-key':
				if (change.kind === 'revoke-membership-by-key')
					requireExplicitRole(change.row.roleId, `${field}.roleId`)
				storedChanges.push({ ...change, index })
				break
			case 'create-role':
			case 'update-role':
			case 'delete-role':
			case 'set-role-parents':
				break
		}
	}

	const createdRoles =
		createdRefs.size > 0 ? Object.freeze(Object.fromEntries(createdRefs)) : undefined

	return {
		batch: {
			roleInserts,
			roleUpdates,
			roleDeletes,
			parentDeletes,
			parentInserts,
			changes: storedChanges,
			validatePattern: (definition, pattern, field) =>
				assertPatternActive(catalog, definition, pattern, field),
		},
		roleState: { roles, roleAncestors, nextRoleId },
		createdRoles,
		changedRoles,
	}
}
