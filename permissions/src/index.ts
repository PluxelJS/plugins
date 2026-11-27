import { BasePlugin, Plugin, defineServiceRef, type PluginContext } from '@pluxel/core'
import { Sqlite } from '@pluxel/services/sqlite'
import type { Workbench } from '@pluxel/workbench'
import { parseAction } from './catalog.ts'
import { PermissionsConfig } from './config.ts'
import {
	BASE_ROLE_ID,
	PermissionEngineError,
	type PermissionAccess,
	type PermissionAction,
	type PermissionActionQuery,
	type PermissionAddress,
	type PermissionCatalogPage,
	type PermissionEditReceipt,
	type PermissionEditResult,
	type PermissionEffect,
	type PermissionExplanation,
	type PermissionGrant,
	type PermissionGrantInput,
	type PermissionGrantKey,
	type PermissionGrantQuery,
	type PermissionHandle,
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
	type PermissionVersionedEdit,
	type PolicyChange,
} from './contracts.ts'
import { PermissionsDatabase } from './database.ts'
import {
	compareText,
	definitionKey,
	effect,
	fields,
	integer,
	InvalidPolicy,
	permissionOwner,
	requestSignal,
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
} from './inspection.ts'
import { cursor, fetchPageSize, page, tuple } from './page.ts'
import {
	normalizeChange,
	requireExplicitRole,
	requireRole,
	storeSelector,
	validateChanges,
} from './policy-input.ts'
import { PolicyStore, storedOwner } from './policy-store.ts'
import { PermissionRuntime, publicRole, type RequestKeys } from './runtime.ts'
import type {
	PermissionContext,
	ScopeKey,
	ScopeKeyDefinition,
	ScopeSelector,
	ScopeValue,
	ScopeValueToken,
} from './scope.ts'
import { PermissionsWorkbench } from './workbench.ts'

export { PermissionsConfig } from './config.ts'
export { BASE_ROLE_ID, PermissionEngineError } from './contracts.ts'
export type * from './contracts.ts'
export { PermissionPageError } from './page.ts'
export { allOf, codecs, DEFAULT_SCOPE, defineScopeKey } from './scope.ts'
export type {
	PermissionContext,
	ScopeCodec,
	ScopeKey,
	ScopeKeyDefinition,
	ScopeSelector,
	ScopeValue,
	ScopeValueToken,
} from './scope.ts'

const WorkbenchRef = defineServiceRef<Workbench>()
type Paged = { readonly cursor?: string }
type RoleTarget = { readonly roleId: number }
type SubjectTarget = { readonly subjectKey: string }
type GrantTarget = { readonly grantId: number } | PermissionGrantKey
type MembershipTarget = { readonly membershipId: number } | PermissionMembershipKey

type NodeInfo = PluginContext['pluginInfo']
const generations = new WeakMap<NodeInfo, { runtime: PermissionRuntime; cursorNamespace: string }>()

function generation(info: NodeInfo) {
	const state = generations.get(info)
	if (!state) throw new PermissionEngineError('NOT_READY', 'Permissions policy is unavailable')
	return state
}

@Plugin({ displayName: 'Permissions', forkable: true })
export class Permissions extends BasePlugin {
	private readonly config = this.configs.use(PermissionsConfig)

	protected override async init(): Promise<void> {
		const db = await this.ctx.service(Sqlite).use(PermissionsDatabase)
		const runtime = new PermissionRuntime(new PolicyStore(db), {
			...(this.config.cache ? { cache: this.config.cache } : {}),
			...(this.config.superSubjects ? { superSubjects: this.config.superSubjects } : {}),
			warn: (message, cause) => this.ctx.logger.warn('{message}', { message, cause }),
		})
		this.ctx.effects.defer(() => runtime.stop(), { tag: 'permissions-runtime', phase: 'shutdown' })
		await runtime.start()
		generations.set(this.ctx.pluginInfo, { runtime, cursorNamespace: crypto.randomUUID() })
		const workbenchConfig = this.config.workbench
		this.ctx.service(WorkbenchRef)?.publish(PermissionsWorkbench, {
			manager: async ({ principal, signal }) => {
				const { PermissionsWorkbenchTarget, workbenchAccess } =
					await import('./workbench-target.ts')
				return new PermissionsWorkbenchTarget(
					this,
					runtime.catalog.scopes,
					workbenchAccess(principal, workbenchConfig),
					signal,
				)
			},
		})
	}

	get defaultScope(): ScopeKey<string> {
		return generation(this.ctx.pluginInfo).runtime.catalog.scopes.defaultScope
	}

	registerScope<T extends ScopeValue>(definition: ScopeKeyDefinition<T>): ScopeKey<T> {
		return generation(this.ctx.pluginInfo).runtime.catalog.scopes.register(definition)
	}

	context(...values: readonly ScopeValueToken[]): PermissionContext {
		return generation(this.ctx.pluginInfo).runtime.catalog.scopes.context(values)
	}

	/** Register an exact action for the lifetime of its declaring plugin. */
	declare(input: {
		readonly action: string
		readonly defaultEffect?: PermissionEffect
	}): PermissionHandle {
		fields(input, ' action defaultEffect ')
		const caller = this.ctx.caller
		if (!caller)
			throw new TypeError('Permission declarations require an injected Permissions dependency')
		return generation(this.ctx.pluginInfo).runtime.catalog.declare(
			caller,
			parseAction(input.action),
			input.defaultEffect === undefined ? 'deny' : effect(input.defaultEffect),
		)
	}

	/** Evaluate one action. Policy denial resolves to false. */
	async can(handle: PermissionHandle, request: PermissionRequest): Promise<boolean> {
		const runtime = generation(this.ctx.pluginInfo).runtime
		const registration = runtime.catalog.registration(handle, this.ctx.caller)
		return runtime.can(registration, requestKeys(runtime, request))
	}

	/** Bind a synchronous view for the current event. Reacquire it after it becomes stale. */
	async access(request: PermissionRequest): Promise<PermissionAccess> {
		const runtime = generation(this.ctx.pluginInfo).runtime
		return runtime.access(requestKeys(runtime, request), this.ctx.caller)
	}

	explain(input: PermissionAddress & PermissionRequest): Promise<PermissionExplanation> {
		fields(input, ' definition action subjectKey context signal ')
		const { definition, action, ...request } = input
		const runtime = generation(this.ctx.pluginInfo).runtime
		return explain(
			runtime,
			definitionKey(definition),
			parseAction(action),
			requestKeys(runtime, request),
		)
	}

	async effectivePermissions(
		input: PermissionRequest & { readonly definition?: PermissionAddress['definition'] },
	): Promise<readonly PermissionAction[]> {
		fields(input, ' subjectKey context definition signal ')
		const { definition, ...request } = input
		const runtime = generation(this.ctx.pluginInfo).runtime
		return effectivePermissions(
			runtime,
			requestKeys(runtime, request),
			definition === undefined ? undefined : definitionKey(definition),
		)
	}

	async listActions(
		input: PermissionActionQuery = {},
	): Promise<PermissionCatalogPage<PermissionAction>> {
		fields(input, ' definition query cursor ')
		const definition = input.definition === undefined ? undefined : definitionKey(input.definition)
		const search =
			input.query === undefined || input.query === ''
				? ''
				: textKey(input.query, 'query').toLowerCase()
		const catalog = generation(this.ctx.pluginInfo).runtime.catalog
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
		return this.catalogPage('actions', [definition, search], input.cursor, actions, publicAction)
	}

	async listScopes(input: Paged = {}): Promise<PermissionCatalogPage<PermissionScope>> {
		fields(input, ' cursor ')
		const scopes = generation(this.ctx.pluginInfo)
			.runtime.catalog.scopes.list()
			.sort((a, b) => compareText(a.key, b.key))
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

	applyChanges(
		input: PermissionVersionedEdit & { readonly changes: readonly PolicyChange[] },
	): Promise<PermissionEditResult> {
		fields(input, ' changes expectedRevision ')
		const expected = expectedPolicyRevision(input.expectedRevision)
		if (!Array.isArray(input.changes)) throw new TypeError('changes must be an array')
		const runtime = generation(this.ctx.pluginInfo).runtime
		const changes = Array.from(input.changes, (change) => normalizeChange(change, runtime.catalog))
		return runtime.mutate(expected, async (snapshot) => {
			validateChanges(changes, runtime.catalog, snapshot, runtime.clock())
			const result = await runtime.store.applyChanges(changes, snapshot.revision)
			return { receipt: { policyRevision: result.revision }, affected: result.affected }
		})
	}

	setGrant(input: PermissionVersionedEdit & PermissionGrantInput): Promise<PermissionEditResult> {
		fields(input, ' owner definition pattern selector effect expiresAt expectedRevision ')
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

	replaceSubjectRoles(
		input: PermissionVersionedEdit &
			SubjectTarget & {
				readonly selector?: ScopeSelector
				readonly roleIds: readonly number[]
			},
	): Promise<PermissionEditResult> {
		fields(input, ' subjectKey selector roleIds expectedRevision ')
		const subjectKey = textKey(input.subjectKey, 'subjectKey')
		const expected = expectedPolicyRevision(input.expectedRevision)
		const runtime = generation(this.ctx.pluginInfo).runtime
		const selector = storeSelector(runtime.catalog.scopes, input.selector)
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

	pruneExpired(input: PermissionVersionedEdit): Promise<PermissionEditResult> {
		fields(input, ' expectedRevision ')
		const runtime = generation(this.ctx.pluginInfo).runtime
		return runtime.mutate(expectedPolicyRevision(input.expectedRevision), async (snapshot) => {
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

function requestKeys(runtime: PermissionRuntime, input: PermissionRequest): RequestKeys {
	fields(input, ' subjectKey context signal ')
	return {
		subjectKey: textKey(input.subjectKey, 'subjectKey'),
		context: runtime.catalog.scopes.contextValues(input.context),
		signal: requestSignal(input.signal),
	}
}

function checkedRank(value: number | null): number | null {
	if (value === null) return null
	if (!Number.isSafeInteger(value) || value < 0)
		throw new InvalidPolicy('rank', 'Rank must be null or a nonnegative safe integer')
	return value === 0 ? 0 : value
}
