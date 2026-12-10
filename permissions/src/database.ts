import { defineSqliteDatabase } from '@pluxel/services/sqlite'
import { sql } from 'drizzle-orm'
import {
	check,
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	uniqueIndex,
	type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core'
import { BASE_ROLE_ID } from './contracts.ts'

function validText(column: AnySQLiteColumn) {
	return sql`typeof(${column}) = 'text' and ${column} <> '' and instr(${column}, char(0)) = 0`
}

function safeInteger(column: AnySQLiteColumn, min: number) {
	return sql`typeof(${column}) = 'integer' and ${column} between ${sql.raw(String(min))} and 9007199254740991`
}

export const policyState = sqliteTable(
	'policy_state',
	{
		id: integer().primaryKey(),
		revision: integer().notNull(),
		writerEpoch: integer('writer_epoch').notNull(),
		nextRoleId: integer('next_role_id').notNull(),
	},
	(table) => [
		check('policy_state_singleton', sql`${table.id} = 1`),
		check('policy_revision_valid', safeInteger(table.revision, 0)),
		check('policy_writer_epoch_valid', safeInteger(table.writerEpoch, 0)),
		check('policy_next_role_id_valid', safeInteger(table.nextRoleId, 2)),
	],
)

export const permissionRoles = sqliteTable(
	'permission_roles',
	{
		roleId: integer('role_id').primaryKey(),
		name: text().notNull(),
		rank: integer(),
		description: text(),
	},
	(table) => [
		check('permission_role_id_valid', safeInteger(table.roleId, BASE_ROLE_ID)),
		check('permission_role_name_valid', validText(table.name)),
		check(
			'permission_role_rank_valid',
			sql`${table.rank} is null or (${table.roleId} > 1 and ${safeInteger(table.rank, 0)})`,
		),
		check(
			'permission_role_description_valid',
			sql`${table.description} is null or (${validText(table.description)})`,
		),
	],
)

export const permissionRoleParents = sqliteTable(
	'permission_role_parents',
	{
		childRoleId: integer('child_role_id')
			.notNull()
			.references(() => permissionRoles.roleId, { onDelete: 'cascade' }),
		parentRoleId: integer('parent_role_id')
			.notNull()
			.references(() => permissionRoles.roleId, { onDelete: 'cascade' }),
	},
	(table) => [
		primaryKey({ columns: [table.childRoleId, table.parentRoleId] }),
		check(
			'permission_role_parent_child_valid',
			sql`${table.childRoleId} > 1 and ${safeInteger(table.childRoleId, 2)}`,
		),
		check(
			'permission_role_parent_parent_valid',
			sql`${table.parentRoleId} > 1 and ${safeInteger(table.parentRoleId, 2)}`,
		),
		check('permission_role_parent_distinct', sql`${table.childRoleId} <> ${table.parentRoleId}`),
		index('idx_role_parents_by_parent').on(table.parentRoleId, table.childRoleId),
	],
)

const selectorColumns = () => ({
	selectorJson: text('selector_json').notNull(),
	selectorHash: text('selector_hash').notNull(),
	primaryScopeKey: text('primary_scope_key'),
	primaryScopeVal: text('primary_scope_val'),
	expiresAt: integer('expires_at'),
})

function selectorChecks(
	name: string,
	table: {
		selectorJson: AnySQLiteColumn
		selectorHash: AnySQLiteColumn
		primaryScopeKey: AnySQLiteColumn
		primaryScopeVal: AnySQLiteColumn
		expiresAt: AnySQLiteColumn
	},
) {
	const { selectorJson, selectorHash, primaryScopeKey, primaryScopeVal, expiresAt } = table
	return [
		check(
			`${name}_json_valid`,
			sql`json_valid(${selectorJson}) and json_type(${selectorJson}) = 'array'`,
		),
		check(
			`${name}_hash_valid`,
			sql`(${selectorJson} = '[]' and ${selectorHash} = '') or
			(${selectorJson} <> '[]' and length(${selectorHash}) = 64 and ${selectorHash} not glob '*[^0-9a-f]*')`,
		),
		check(
			`${name}_scope_valid`,
			sql`
			case when json_array_length(${selectorJson}) = 1 and json_array_length(${selectorJson}, '$[0].values') = 1
				then ${primaryScopeKey} is not null and ${primaryScopeVal} is not null
					and ${validText(primaryScopeKey)} and ${validText(primaryScopeVal)}
					and ${primaryScopeKey} = case
						when json_extract(${selectorJson}, '$[0].definition') is not null
						then json_extract(${selectorJson}, '$[0].definition') || '#' || json_extract(${selectorJson}, '$[0].key')
						else json_extract(${selectorJson}, '$[0].key')
					end
					and ${primaryScopeVal} = json_extract(${selectorJson}, '$[0].values[0]')
				else ${primaryScopeKey} is null and ${primaryScopeVal} is null
			end
		`,
		),
		check(`${name}_expiry_valid`, sql`${expiresAt} is null or (${safeInteger(expiresAt, 0)})`),
	]
}

export const permissionGrants = sqliteTable(
	'permission_grants',
	{
		grantId: integer('grant_id').primaryKey({ autoIncrement: true }),
		ownerKind: text('owner_kind', { enum: ['subject', 'role'] }).notNull(),
		ownerId: text('owner_id').notNull(),
		definitionKey: text('definition_key').notNull(),
		pattern: text().notNull(),
		effect: text({ enum: ['allow', 'deny'] }).notNull(),
		...selectorColumns(),
	},
	(table) => [
		check('permission_grant_id_valid', safeInteger(table.grantId, 1)),
		check('permission_grant_owner_kind_valid', sql`${table.ownerKind} in ('subject', 'role')`),
		check('permission_grant_owner_id_valid', validText(table.ownerId)),
		check('permission_grant_definition_valid', validText(table.definitionKey)),
		check('permission_grant_pattern_valid', validText(table.pattern)),
		check('permission_grant_effect_valid', sql`${table.effect} in ('allow', 'deny')`),
		...selectorChecks('permission_grant', table),
		uniqueIndex('uq_grants_logical').on(
			table.ownerKind,
			table.ownerId,
			table.definitionKey,
			table.pattern,
			table.selectorHash,
		),
		index('idx_grants_by_owner_scope').on(
			table.ownerKind,
			table.ownerId,
			table.primaryScopeKey,
			table.primaryScopeVal,
			table.grantId,
		),
		index('idx_grants_by_primary_scope')
			.on(table.primaryScopeKey, table.primaryScopeVal, table.grantId)
			.where(sql`${table.primaryScopeKey} is not null`),
		index('idx_grants_by_expiry')
			.on(table.expiresAt)
			.where(sql`${table.expiresAt} is not null`),
	],
)

export const permissionMemberships = sqliteTable(
	'permission_memberships',
	{
		membershipId: integer('membership_id').primaryKey({ autoIncrement: true }),
		subjectKey: text('subject_key').notNull(),
		roleId: integer('role_id')
			.notNull()
			.references(() => permissionRoles.roleId, { onDelete: 'cascade' }),
		...selectorColumns(),
	},
	(table) => [
		check('permission_membership_id_valid', safeInteger(table.membershipId, 1)),
		check('permission_membership_subject_valid', validText(table.subjectKey)),
		check(
			'permission_membership_role_valid',
			sql`${table.roleId} > 1 and ${safeInteger(table.roleId, 2)}`,
		),
		...selectorChecks('permission_membership', table),
		uniqueIndex('uq_memberships_logical').on(table.subjectKey, table.roleId, table.selectorHash),
		index('idx_memberships_by_subject_scope').on(
			table.subjectKey,
			table.primaryScopeKey,
			table.primaryScopeVal,
			table.membershipId,
		),
		index('idx_memberships_by_role').on(table.roleId, table.subjectKey, table.membershipId),
		index('idx_memberships_by_primary_scope')
			.on(table.primaryScopeKey, table.primaryScopeVal, table.membershipId)
			.where(sql`${table.primaryScopeKey} is not null`),
		index('idx_memberships_by_expiry')
			.on(table.expiresAt)
			.where(sql`${table.expiresAt} is not null`),
	],
)

export const PermissionsDatabase = defineSqliteDatabase({
	schema: {
		policyState,
		permissionRoles,
		permissionRoleParents,
		permissionGrants,
		permissionMemberships,
	},
})
