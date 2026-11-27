import { parsePattern, type PermissionCatalog } from './catalog.ts'
import {
	BASE_ROLE_ID,
	type PermissionGrantKey,
	type PermissionMembershipKey,
	type PolicyChange,
} from './contracts.ts'
import {
	definitionKey,
	effect,
	fields,
	integer,
	InvalidPolicy,
	permissionOwner,
	roleId,
	textKey,
} from './input.ts'
import { storedOwner, type StoredChange, type StoredScope } from './policy-store.ts'
import type { PolicySnapshot } from './runtime.ts'
import type { ScopeRegistry, ScopeSelector } from './scope.ts'
import { sha256 } from './sha256.ts'

export function storeSelector(
	scopes: ScopeRegistry,
	selector: ScopeSelector | undefined,
): StoredScope {
	const terms = scopes.serialize(selector)
	const selectorJson = JSON.stringify(terms)
	const single = terms.length === 1 && terms[0]!.values.length === 1 ? terms[0] : undefined
	return {
		selectorJson,
		selectorHash: terms.length > 0 ? sha256(selectorJson) : '',
		primaryScopeKey: single?.key ?? null,
		primaryScopeVal: single?.values[0] ?? null,
	}
}

function grantKey(input: PermissionGrantKey, scopes: ScopeRegistry) {
	return {
		...storedOwner(permissionOwner(input.owner)),
		definitionKey: definitionKey(input.definition),
		pattern: parsePattern(input.pattern),
		...storeSelector(scopes, input.selector),
	}
}

function membershipKey(input: PermissionMembershipKey, scopes: ScopeRegistry) {
	return {
		subjectKey: textKey(input.subjectKey, 'subjectKey'),
		roleId: roleId(input.roleId),
		...storeSelector(scopes, input.selector),
	}
}

export function normalizeChange(change: PolicyChange, catalog: PermissionCatalog): StoredChange {
	switch (change?.kind) {
		case 'set-grant':
			fields(change, ' kind owner definition pattern selector effect expiresAt ', 'policy change')
			return {
				kind: change.kind,
				row: {
					...grantKey(change, catalog.scopes),
					effect: effect(change.effect),
					expiresAt: change.expiresAt ?? null,
				},
			}
		case 'revoke-grant':
			fields(change, ' kind grantId ', 'policy change')
			return { kind: change.kind, grantId: integer(change.grantId, 'grantId', 1) }
		case 'revoke-grant-by-key':
			fields(change, ' kind owner definition pattern selector ', 'policy change')
			return { kind: change.kind, row: grantKey(change, catalog.scopes) }
		case 'assign-role':
			fields(change, ' kind subjectKey roleId selector expiresAt ', 'policy change')
			return {
				kind: change.kind,
				row: {
					...membershipKey(change, catalog.scopes),
					expiresAt: change.expiresAt ?? null,
				},
			}
		case 'revoke-membership':
			fields(change, ' kind membershipId ', 'policy change')
			return { kind: change.kind, membershipId: integer(change.membershipId, 'membershipId', 1) }
		case 'revoke-membership-by-key':
			fields(change, ' kind subjectKey roleId selector ', 'policy change')
			return { kind: change.kind, row: membershipKey(change, catalog.scopes) }
		default:
			throw new TypeError('Unknown policy change kind')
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

export function validateChanges(
	changes: readonly StoredChange[],
	catalog: PermissionCatalog,
	snapshot: PolicySnapshot,
	now: number,
): void {
	for (const [index, change] of changes.entries()) {
		const field = `changes[${index}]`
		if (change.kind === 'set-grant') {
			const { ownerKind, ownerId, definitionKey: definition, pattern } = change.row
			if (ownerKind === 'role') requireRole(snapshot, Number(ownerId), `${field}.owner.roleId`)
			if (catalog.expand(definition, pattern).next().done)
				throw new InvalidPolicy(
					`${field}.pattern`,
					'Pattern must match at least one active action of this definition',
				)
		}
		if (change.kind === 'assign-role' || change.kind === 'revoke-membership-by-key') {
			requireExplicitRole(change.row.roleId, `${field}.roleId`)
			if (change.kind === 'assign-role') requireRole(snapshot, change.row.roleId, `${field}.roleId`)
		}
		if (change.kind === 'set-grant' || change.kind === 'assign-role') {
			const { expiresAt } = change.row
			if (
				expiresAt !== null &&
				(!Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt < 0)
			)
				throw new InvalidPolicy(
					`${field}.expiresAt`,
					'Expiry must be Unix milliseconds after the current time',
				)
		}
	}
}
