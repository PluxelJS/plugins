import { defineDatabase } from '@pluxel/services/sqlite'
import { sql } from 'drizzle-orm'
import {
	check,
	foreignKey,
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core'

export const DEFAULT_GROUP_ID = 1

// libSQL's native text read truncates at NUL. Keep stored keys round-trippable.
function validText(column: AnySQLiteColumn) {
	return sql`typeof(${column}) = 'text' and instr(${column}, char(0)) = 0`
}

export const policyState = sqliteTable(
	'policy_state',
	{
		id: integer().primaryKey(),
		revision: integer().notNull(),
		writerEpoch: integer('writer_epoch').notNull(),
	},
	(table) => [
		check('policy_state_singleton', sql`${table.id} = 1`),
		check(
			'policy_revision_valid',
			sql`typeof(${table.revision}) = 'integer' and ${table.revision} between 0 and 9007199254740991`,
		),
		check(
			'policy_writer_epoch_valid',
			sql`typeof(${table.writerEpoch}) = 'integer' and ${table.writerEpoch} between 0 and 9007199254740991`,
		),
	],
)

export const permissionGroups = sqliteTable(
	'permission_groups',
	{
		groupId: integer('group_id').primaryKey({ autoIncrement: true }),
		name: text().notNull(),
		parentGroupId: integer('parent_group_id'),
		rank: integer().notNull().default(0),
	},
	(table) => [
		foreignKey({ columns: [table.parentGroupId], foreignColumns: [table.groupId] }),
		index('permission_groups_by_parent').on(table.parentGroupId),
		check('permission_group_id_valid', sql`${table.groupId} between 1 and 9007199254740991`),
		check('permission_group_parent_not_self', sql`${table.parentGroupId} <> ${table.groupId}`),
		check('permission_group_name_valid', sql`${validText(table.name)} and ${table.name} <> ''`),
		check(
			'permission_group_rank_valid',
			sql`typeof(${table.rank}) = 'integer' and ${table.rank} between -9007199254740991 and 9007199254740991`,
		),
	],
)

export const permissionMembers = sqliteTable(
	'permission_members',
	{
		subjectKey: text('subject_key').notNull(),
		scopeKey: text('scope_key').notNull(),
		groupId: integer('group_id')
			.notNull()
			.references(() => permissionGroups.groupId, { onDelete: 'cascade' }),
	},
	(table) => [
		primaryKey({ columns: [table.subjectKey, table.scopeKey, table.groupId] }),
		index('permission_members_by_group').on(table.groupId, table.subjectKey, table.scopeKey),
		check(
			'permission_member_subject_valid',
			sql`${validText(table.subjectKey)} and ${table.subjectKey} <> ''`,
		),
		check('permission_member_scope_valid', validText(table.scopeKey)),
	],
)

const ruleColumns = () => ({
	definitionKey: text('definition_key').notNull(),
	scopeKey: text('scope_key').notNull(),
	pattern: text().notNull(),
	effect: text({ enum: ['allow', 'deny'] }).notNull(),
})

export const subjectRules = sqliteTable(
	'subject_rules',
	{ subjectKey: text('subject_key').notNull(), ...ruleColumns() },
	(table) => [
		primaryKey({ columns: [table.subjectKey, table.definitionKey, table.scopeKey, table.pattern] }),
		check(
			'subject_rule_subject_valid',
			sql`${validText(table.subjectKey)} and ${table.subjectKey} <> ''`,
		),
		check('subject_rule_scope_valid', validText(table.scopeKey)),
		check(
			'subject_rule_definition_valid',
			sql`${validText(table.definitionKey)} and ${table.definitionKey} <> ''`,
		),
		check(
			'subject_rule_pattern_valid',
			sql`${validText(table.pattern)} and ${table.pattern} <> ''`,
		),
		check('subject_rule_effect_valid', sql`${table.effect} in ('allow','deny')`),
	],
)

export const groupRules = sqliteTable(
	'group_rules',
	{
		groupId: integer('group_id')
			.notNull()
			.references(() => permissionGroups.groupId, { onDelete: 'cascade' }),
		...ruleColumns(),
	},
	(table) => [
		primaryKey({ columns: [table.groupId, table.definitionKey, table.scopeKey, table.pattern] }),
		check('group_rule_scope_valid', validText(table.scopeKey)),
		check(
			'group_rule_definition_valid',
			sql`${validText(table.definitionKey)} and ${table.definitionKey} <> ''`,
		),
		check('group_rule_pattern_valid', sql`${validText(table.pattern)} and ${table.pattern} <> ''`),
		check('group_rule_effect_valid', sql`${table.effect} in ('allow','deny')`),
	],
)

export const PermissionsDatabase = defineDatabase({
	schema: { policyState, permissionGroups, permissionMembers, subjectRules, groupRules },
})
