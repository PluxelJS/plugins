import { BasePlugin, Plugin, defineServiceRef, type PluginContext } from '@pluxel/core'
import { PermissionEngine, PermissionEngineError, type Perm } from '@pluxel/services/permissions'
import { Sqlite } from '@pluxel/services/sqlite'
import type { Workbench } from '@pluxel/workbench'
import { parseAction } from './catalog.ts'
import { PermissionsConfig } from './config.ts'
import {
	BASE_ROLE_ID,
	type PermissionAction,
	type PermissionActionQuery,
	type PermissionAddress,
	type PermissionCatalogPage,
	type PermissionEditReceipt,
	type PermissionEditResult,
	type PermissionExplanation,
	type PermissionGrant,
	type PermissionGrantInput,
	type PermissionGrantKey,
	type PermissionGrantQuery,
	type PermissionMembership,
	type PermissionMembershipInput,
	type PermissionMembershipKey,
	type PermissionPolicyPage,
	type PermissionRequest,
	type PermissionRole,
	type PermissionRoleCreate,
	type PermissionRoleEdit,
	type PermissionScope,
	type PermissionScopeEntry,
	type PermissionScopeResource,
	type PermissionSelector,
	type PermissionStatus,
	type PermissionSubjectRoleSummary,
	type PermissionSubjectRequest,
	type PermissionVersionedEdit,
	type PolicyChange,
} from './contracts.ts'
import { PermissionsDatabase } from './database.ts'
import {
	compareText,
	decisionContextDto,
	definitionKey,
	effect,
	fields,
	integer,
	InvalidPolicy,
	isNativeContext,
	permissionOwner,
	requestKeys,
	rank as rankValue,
	revision as expectedPolicyRevision,
	roleId,
	textKey,
} from './input.ts'
import {
	effectivePermissions,
	explain,
	publicAction,
	publicGrant,
	publicMembership,
	subjectRoleSummary,
} from './inspection.ts'
import { cursor, fetchPageSize, page, tuple } from './page.ts'
import {
	normalizeChange,
	policyField,
	requireExplicitRole,
	requireRole,
	storeSelector,
	validateChanges,
} from './policy-input.ts'
import { PolicyStore, storedOwner } from './policy-store.ts'
import { invalidPolicyResult, PermissionRuntime, publicRole } from './runtime.ts'
import { PermissionsWorkbench } from './workbench.ts'

export { PermissionsConfig } from './config.ts'
export { BASE_ROLE_ID } from './contracts.ts'
export type * from './contracts.ts'
export { PermissionPageError } from './page.ts'

const WorkbenchRef = defineServiceRef<Workbench>()
type Paged = { readonly cursor?: string }
type RoleTarget = { readonly roleId: number }
type SubjectTarget = { readonly subjectKey: string }
type GrantTarget = { readonly grantId: number } | PermissionGrantKey
type MembershipTarget = { readonly membershipId: number } | PermissionMembershipKey

type NodeInfo = PluginContext['pluginInfo']
const generations = new WeakMap<
	NodeInfo,
	{
		runtime: PermissionRuntime
		decisions: PermissionEngine.Decisions
		cursorNamespace: string
	}
>()

function generation(info: NodeInfo) {
	const state = generations.get(info)
	if (!state) throw new PermissionEngineError('NOT_READY', 'Permissions policy is unavailable')
	return state
}

@Plugin({ displayName: 'Permissions' })
export class Permissions extends BasePlugin {
	private readonly config = this.configs.use(PermissionsConfig)

	protected override async init(): Promise<void> {
		const slot = this.ctx.service(PermissionEngine)
		const db = await this.ctx.service(Sqlite).use(PermissionsDatabase)
		const runtime = new PermissionRuntime(new PolicyStore(db), slot, {
			enforce: this.config.enforce,
			...(this.config.cache ? { cache: this.config.cache } : {}),
			...(this.config.superSubjects ? { superSubjects: this.config.superSubjects } : {}),
			warn: (message, cause) => this.ctx.logger.warn('{message}', { message, cause }),
		})
		this.ctx.effects.defer(() => runtime.stop(), { tag: 'permissions-runtime', phase: 'shutdown' })
		const decisions = slot.provide(runtime)
		await runtime.start()
		generations.set(this.ctx.pluginInfo, {
			runtime,
			decisions,
			cursorNamespace: crypto.randomUUID(),
		})
		const workbenchConfig = this.config.workbench
		this.ctx.service(WorkbenchRef)?.publish(PermissionsWorkbench, {
			manager: async ({ principal, signal }) => {
				const { PermissionsWorkbenchTarget, workbenchAccess } =
					await import('./workbench-target.ts')
				return new PermissionsWorkbenchTarget(
					this,
					workbenchAccess(principal, workbenchConfig),
					signal,
				)
			},
		})
	}

	/** Current adopted policy and catalog revisions. */
	status(): PermissionStatus {
		const runtime = generation(this.ctx.pluginInfo).runtime
		return {
			enforce: runtime.enforce,
			policyRevision: runtime.current().revision,
			catalogRevision: runtime.catalog.refresh().catalogRevision,
		}
	}

	/** Check the actual decision for a catalog address. An inactive action is denied. */
	can(
		address: PermissionAddress,
		context: Perm.Context | PermissionSubjectRequest,
	): Promise<boolean> {
		try {
			const { decisions, runtime } = generation(this.ctx.pluginInfo)
			const event = isNativeContext(context)
				? context
				: decisionContextDto(runtime.catalog.scopes, context)
			const pending = decisions.can(address, event)
			if (runtime.isReady) return pending
			return pending.then((allowed) => {
				runtime.current()
				return allowed
			})
		} catch (error) {
			return Promise.reject(error)
		}
	}

	/** Bind address checks to one subject, scope set and policy revision in this process. */
	access(
		context: Perm.Context | PermissionSubjectRequest,
	): Promise<Perm.Access<PermissionAddress>> {
		try {
			const { decisions, runtime } = generation(this.ctx.pluginInfo)
			const event = isNativeContext(context)
				? context
				: decisionContextDto(runtime.catalog.scopes, context)
			return decisions.access(event)
		} catch (error) {
			return Promise.reject(error)
		}
	}

	explain(input: PermissionAddress & PermissionRequest): Promise<PermissionExplanation> {
		fields(input, ' definition action subjectKey scopes context signal ')
		const { definition, action, ...request } = input
		const runtime = generation(this.ctx.pluginInfo).runtime
		return explain(
			runtime,
			definitionKey(definition),
			parseAction(action),
			requestKeys(runtime.catalog.scopes, request),
		)
	}

	async effectivePermissions(
		input: PermissionRequest & {
			readonly definition?: PermissionAddress['definition']
			readonly locale?: string
		},
	): Promise<readonly PermissionAction[]> {
		fields(input, ' subjectKey scopes context definition signal locale ')
		const { definition, locale, ...request } = input
		const runtime = generation(this.ctx.pluginInfo).runtime
		return effectivePermissions(
			runtime,
			requestKeys(runtime.catalog.scopes, request),
			definition === undefined ? undefined : definitionKey(definition),
			locale === undefined ? undefined : textKey(locale, 'locale'),
		)
	}

	subjectRoleSummary(
		input: PermissionRequest & {
			readonly outranks?: PermissionRequest | { readonly rank: number | null }
		},
	): Promise<PermissionSubjectRoleSummary> {
		fields(input, ' subjectKey scopes context signal outranks ')
		const { outranks, ...request } = input
		const runtime = generation(this.ctx.pluginInfo).runtime
		const scopes = runtime.catalog.scopes
		let comparison
		if (outranks !== undefined) {
			if (typeof outranks === 'object' && outranks !== null && 'rank' in outranks) {
				fields(outranks, ' rank ', 'rank target')
				comparison = { rank: rankValue(outranks.rank) }
			} else comparison = requestKeys(scopes, outranks)
		}
		return subjectRoleSummary(runtime, requestKeys(scopes, request), comparison)
	}

	async listActions(
		input: PermissionActionQuery = {},
	): Promise<PermissionCatalogPage<PermissionAction>> {
		fields(input, ' definition query cursor locale ')
		const definition = input.definition === undefined ? undefined : definitionKey(input.definition)
		const search =
			input.query === undefined || input.query === ''
				? ''
				: textKey(input.query, 'query').toLowerCase()
		const locale = input.locale === undefined ? undefined : textKey(input.locale, 'locale')
		const catalog = generation(this.ctx.pluginInfo).runtime.catalog
		catalog.refresh()
		const actions = [...catalog.entries(definition)]
			.filter(
				(row) =>
					!search ||
					row.action.includes(search) ||
					row.definitionKey.toLowerCase().includes(search),
			)
			.sort(
				(a, b) => compareText(a.definitionKey, b.definitionKey) || compareText(a.action, b.action),
			)
		return this.catalogPage(
			'actions',
			[definition, search, locale],
			input.cursor,
			actions,
			(action) => publicAction(action, locale),
		)
	}

	async listScopes(input: Paged = {}): Promise<PermissionCatalogPage<PermissionScope>> {
		fields(input, ' cursor ')
		const scopes = generation(this.ctx.pluginInfo)
			.runtime.catalog.scopes.list()
			.toSorted((a, b) => compareText(a.key, b.key))
		return this.catalogPage('scopes', [], input.cursor, scopes, (item) => item)
	}

	async listRoles(input: Paged = {}): Promise<PermissionPolicyPage<PermissionRole>> {
		fields(input, ' cursor ')
		const query = this.query('roles')
		const start = cursor(input.cursor, query, roleId)
		const view = generation(this.ctx.pluginInfo).runtime.current()
		const items = [...view.roles.values()]
			.filter((role) => role.roleId > (start?.after ?? 0))
			.sort((a, b) => a.roleId - b.roleId)
			.slice(0, fetchPageSize)
		return {
			policyRevision: view.revision,
			...page(
				query,
				start?.revision,
				view.revision,
				items,
				(role) => role.roleId,
				(role) => role,
			),
		}
	}

	listGrants(input: PermissionGrantQuery = {}): Promise<PermissionPolicyPage<PermissionGrant>> {
		fields(input, ' owner definition effect patternPrefix cursor ')
		const owner = input.owner === undefined ? undefined : storedOwner(permissionOwner(input.owner))
		const definition = input.definition === undefined ? undefined : definitionKey(input.definition)
		const grantEffect = input.effect === undefined ? undefined : effect(input.effect)
		const patternPrefix =
			input.patternPrefix === undefined || input.patternPrefix === ''
				? undefined
				: textKey(input.patternPrefix, 'patternPrefix')
		const query = this.query('grants', owner, definition, grantEffect, patternPrefix)
		const start = cursor(input.cursor, query, (value) => integer(value, 'cursor grantId', 1))
		const runtime = generation(this.ctx.pluginInfo).runtime
		return runtime.stable(async (stamp) => {
			const { revision, rows } = await runtime.read(stamp, () =>
				runtime.store.listGrants({
					owner,
					definitionKey: definition,
					effect: grantEffect,
					patternPrefix,
					after: start?.after ?? 0,
					limit: fetchPageSize,
				}),
			)
			return {
				policyRevision: revision,
				...page(query, start?.revision, revision, rows, (row) => row.grantId, publicGrant),
			}
		})
	}

	listRoleMembers(input: RoleTarget & Paged): Promise<PermissionPolicyPage<PermissionMembership>> {
		fields(input, ' roleId cursor ')
		return this.listMemberships({ roleId: roleId(input.roleId) }, input.cursor)
	}

	listSubjectRoles(
		input: SubjectTarget & Paged,
	): Promise<PermissionPolicyPage<PermissionMembership>> {
		fields(input, ' subjectKey cursor ')
		return this.listMemberships(
			{ subjectKey: textKey(input.subjectKey, 'subjectKey') },
			input.cursor,
		)
	}

	listByScope(
		input: PermissionScopeResource & Paged,
	): Promise<PermissionPolicyPage<PermissionScopeEntry>> {
		fields(input, ' key value cursor ')
		const { cursor: token, ...filter } = input
		const runtime = generation(this.ctx.pluginInfo).runtime
		const resource = runtime.catalog.scopes.resource(filter)
		const query = this.query('by-scope', resource)
		const start = cursor(token, query, (value) => {
			const [kind, id] = tuple(value, 2)
			if (kind !== 'grant' && kind !== 'membership')
				throw new TypeError('Invalid scope cursor kind')
			return { kind, id: integer(id, 'cursor entry ID', 1) } as const
		})
		return runtime.stable(async (stamp) => {
			const { revision, grants, memberships } = await runtime.read(stamp, () =>
				runtime.store.listByScope(
					resource,
					start?.after ?? { kind: 'grant', id: 0 },
					fetchPageSize,
				),
			)
			const entries = [
				...grants.map((grant) => ({ kind: 'grant', id: grant.grantId, grant }) as const),
				...memberships.map(
					(membership) =>
						({ kind: 'membership', id: membership.membershipId, membership }) as const,
				),
			].slice(0, fetchPageSize)
			return {
				policyRevision: revision,
				...page(
					query,
					start?.revision,
					revision,
					entries,
					(entry) => [entry.kind, entry.id],
					(entry): PermissionScopeEntry =>
						entry.kind === 'grant'
							? { kind: 'grant', grant: publicGrant(entry.grant) }
							: { kind: 'membership', membership: publicMembership(entry.membership) },
				),
			}
		})
	}

	async applyChanges(
		input: PermissionVersionedEdit & { readonly changes: readonly PolicyChange[] },
	): Promise<PermissionEditResult> {
		fields(input, ' changes expectedRevision ')
		const expected = expectedPolicyRevision(input.expectedRevision)
		if (!Array.isArray(input.changes)) throw new TypeError('changes must be an array')
		const runtime = generation(this.ctx.pluginInfo).runtime
		let changes
		try {
			changes = Array.from(input.changes, (change, index) =>
				normalizeChange(change, runtime.catalog, index),
			)
		} catch (error) {
			if (error instanceof InvalidPolicy) return invalidPolicyResult(error)
			throw error
		}
		return runtime.mutate(expected, async (snapshot) => {
			validateChanges(changes, runtime.catalog, snapshot, runtime.clock())
			const result = await runtime.store.applyChanges(changes, snapshot.revision)
			return { receipt: { policyRevision: result.revision }, affected: result.affected }
		})
	}

	setGrant(input: PermissionVersionedEdit & PermissionGrantInput): Promise<PermissionEditResult> {
		fields(
			input,
			' owner definition pattern selector effect expiresAt expectedRevision allowInactive ',
		)
		const { expectedRevision, ...grant } = input
		return this.applyChanges({ expectedRevision, changes: [{ kind: 'set-grant', ...grant }] })
	}

	revokeGrant(input: PermissionVersionedEdit & GrantTarget): Promise<PermissionEditResult> {
		fields(input, ' grantId owner definition pattern selector expectedRevision ')
		const { expectedRevision, ...target } = input
		const change: PolicyChange =
			'grantId' in target
				? { kind: 'revoke-grant', ...target }
				: { kind: 'revoke-grant-by-key', ...target }
		return this.applyChanges({ expectedRevision, changes: [change] })
	}

	assignRole(
		input: PermissionVersionedEdit & PermissionMembershipInput,
	): Promise<PermissionEditResult> {
		fields(input, ' subjectKey roleId selector expiresAt expectedRevision ')
		const { expectedRevision, ...membership } = input
		return this.applyChanges({
			expectedRevision,
			changes: [{ kind: 'assign-role', ...membership }],
		})
	}

	revokeMembership(
		input: PermissionVersionedEdit & MembershipTarget,
	): Promise<PermissionEditResult> {
		fields(input, ' membershipId subjectKey roleId selector expectedRevision ')
		const { expectedRevision, ...target } = input
		const change: PolicyChange =
			'membershipId' in target
				? { kind: 'revoke-membership', ...target }
				: { kind: 'revoke-membership-by-key', ...target }
		return this.applyChanges({ expectedRevision, changes: [change] })
	}

	async replaceSubjectRoles(
		input: PermissionVersionedEdit &
			SubjectTarget & {
				readonly selector?: PermissionSelector
				readonly roleIds: readonly number[]
			},
	): Promise<PermissionEditResult> {
		fields(input, ' subjectKey selector roleIds expectedRevision ')
		const subjectKey = textKey(input.subjectKey, 'subjectKey')
		const expected = expectedPolicyRevision(input.expectedRevision)
		const runtime = generation(this.ctx.pluginInfo).runtime
		let selector
		try {
			selector = policyField('selector', () =>
				storeSelector(runtime.catalog.scopes, input.selector),
			)
		} catch (error) {
			if (error instanceof InvalidPolicy) return invalidPolicyResult(error)
			throw error
		}
		if (!Array.isArray(input.roleIds)) throw new TypeError('roleIds must be an array')
		const ids = new Set(Array.from(input.roleIds, roleId))
		return runtime.mutate(expected, async (snapshot) => {
			for (const id of ids) {
				requireExplicitRole(id, 'roleIds')
				requireRole(snapshot, id, 'roleIds')
			}
			const result = await runtime.store.replaceSubjectRoles(subjectKey, selector, ids, expected)
			return { receipt: { policyRevision: result.revision }, affected: result.affected }
		})
	}

	createRole(
		input: PermissionRoleCreate,
	): Promise<PermissionEditResult<PermissionEditReceipt & RoleTarget>> {
		fields(input, ' name rank expectedRevision ')
		const name = textKey(input.name, 'name')
		const { rank = null } = input
		const runtime = generation(this.ctx.pluginInfo).runtime
		return runtime.mutate(expectedPolicyRevision(input.expectedRevision), async (snapshot) => {
			const data = { name, rank: checkedRank(rank) }
			const created = await runtime.store.createRole(data, snapshot.revision)
			const role = { ...data, roleId: created.roleId }
			const roles = new Map(snapshot.roles).set(role.roleId, publicRole(role))
			return { roles, receipt: { policyRevision: created.revision, roleId: created.roleId } }
		})
	}

	updateRole(input: PermissionRoleEdit): Promise<PermissionEditResult> {
		fields(input, ' roleId name rank expectedRevision ')
		const id = roleId(input.roleId)
		const name = input.name === undefined ? undefined : textKey(input.name, 'name')
		const { rank } = input
		const runtime = generation(this.ctx.pluginInfo).runtime
		return runtime.mutate(expectedPolicyRevision(input.expectedRevision), async (snapshot) => {
			const previous = requireRole(snapshot, id, 'roleId')
			const updated = {
				roleId: id,
				name: name ?? previous.name,
				rank: rank === undefined ? previous.rank : checkedRank(rank),
			}
			if (previous.isBase && updated.rank !== null)
				throw new InvalidPolicy('rank', 'Base role rank must be null')
			if (updated.name === previous.name && updated.rank === previous.rank)
				return { receipt: { policyRevision: snapshot.revision } }
			const revision = await runtime.store.updateRole(updated, snapshot.revision)
			return {
				roles: new Map(snapshot.roles).set(id, publicRole(updated)),
				receipt: { policyRevision: revision },
			}
		})
	}

	deleteRole(input: PermissionVersionedEdit & RoleTarget): Promise<PermissionEditResult> {
		fields(input, ' roleId expectedRevision ')
		const id = roleId(input.roleId)
		const runtime = generation(this.ctx.pluginInfo).runtime
		return runtime.mutate(expectedPolicyRevision(input.expectedRevision), async (snapshot) => {
			if (id === BASE_ROLE_ID) throw new InvalidPolicy('roleId', 'Base role cannot be deleted')
			if (!snapshot.roles.has(id)) return { receipt: { policyRevision: snapshot.revision } }
			const revision = await runtime.store.deleteRole(id, snapshot.revision)
			const roles = new Map(snapshot.roles)
			roles.delete(id)
			return { roles, deletedRole: id, receipt: { policyRevision: revision } }
		})
	}

	clearSubjectPolicy(
		input: PermissionVersionedEdit & SubjectTarget,
	): Promise<PermissionEditResult> {
		fields(input, ' subjectKey expectedRevision ')
		const subjectKey = textKey(input.subjectKey, 'subjectKey')
		const runtime = generation(this.ctx.pluginInfo).runtime
		return runtime.mutate(expectedPolicyRevision(input.expectedRevision), async (snapshot) => {
			const result = await runtime.store.clearSubjectPolicy(subjectKey, snapshot.revision)
			return { receipt: { policyRevision: result.revision }, affected: result.affected }
		})
	}

	clearScopePolicy(
		input: PermissionVersionedEdit & PermissionScopeResource,
	): Promise<PermissionEditResult> {
		fields(input, ' key value expectedRevision ')
		const { expectedRevision, ...filter } = input
		const runtime = generation(this.ctx.pluginInfo).runtime
		const resource = runtime.catalog.scopes.resource(filter)
		return runtime.mutate(expectedPolicyRevision(expectedRevision), async (snapshot) => {
			const result = await runtime.store.clearScopePolicy(resource, snapshot.revision)
			return { receipt: { policyRevision: result.revision }, affected: result.affected }
		})
	}

	pruneExpired(input: { readonly expectedRevision?: number } = {}): Promise<PermissionEditResult> {
		fields(input, ' expectedRevision ')
		const expected =
			input.expectedRevision === undefined
				? undefined
				: expectedPolicyRevision(input.expectedRevision)
		const runtime = generation(this.ctx.pluginInfo).runtime
		return runtime.mutate(expected, async (snapshot) => {
			const result = await runtime.store.pruneExpired(runtime.clock(), snapshot.revision)
			return { receipt: { policyRevision: result.revision }, affected: result.affected }
		})
	}

	private query(kind: string, ...args: unknown[]): string {
		return JSON.stringify([generation(this.ctx.pluginInfo).cursorNamespace, kind, ...args])
	}

	private catalogPage<T, Out>(
		kind: string,
		args: readonly unknown[],
		token: string | undefined,
		rows: readonly T[],
		project: (item: T) => Out,
	): PermissionCatalogPage<Out> {
		const query = this.query(kind, ...args)
		const start = cursor(token, query, (value) => integer(value, 'cursor offset', 0))
		const offset = start?.after ?? 0
		const catalogRevision = generation(this.ctx.pluginInfo).runtime.catalog.revision
		return {
			catalogRevision,
			...page(
				query,
				start?.revision,
				catalogRevision,
				rows.slice(offset, offset + fetchPageSize),
				(_item, index) => offset + index + 1,
				project,
			),
		}
	}

	private listMemberships(
		filter: RoleTarget | SubjectTarget,
		token: string | undefined,
	): Promise<PermissionPolicyPage<PermissionMembership>> {
		const query = this.query('memberships', filter)
		const start = cursor(token, query, (value) => integer(value, 'cursor membershipId', 1))
		const runtime = generation(this.ctx.pluginInfo).runtime
		return runtime.stable(async (stamp) => {
			const { revision, rows } = await runtime.read(stamp, () =>
				runtime.store.listMemberships({
					...filter,
					after: start?.after ?? 0,
					limit: fetchPageSize,
				}),
			)
			return {
				policyRevision: revision,
				...page(
					query,
					start?.revision,
					revision,
					rows,
					(row) => row.membershipId,
					publicMembership,
				),
			}
		})
	}
}

function checkedRank(value: number | null): number | null {
	if (value === null) return null
	if (!Number.isSafeInteger(value) || value < 0)
		throw new InvalidPolicy('rank', 'Rank must be null or a nonnegative safe integer')
	return value === 0 ? 0 : value
}
