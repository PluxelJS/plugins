import { BasePlugin, Plugin, defineServiceRef, type PluginContext } from '@pluxel/core'
import { Result } from '@pluxel/core/better-result'
import { PermissionEngine, PermissionEngineError, type Perm } from '@pluxel/services/permissions'
import { Sqlite } from '@pluxel/services/sqlite'
import type { Workbench } from '@pluxel/workbench'
import { CandidateDirectory } from './candidates.ts'
import { PermissionsConfig } from './config.ts'
import {
	type PermissionAction,
	type PermissionActionQuery,
	type PermissionActionTarget,
	type PermissionAddress,
	type PermissionApplyReceipt,
	type PermissionBatchExplainInput,
	type PermissionBatchExplainResult,
	type PermissionCandidateSource,
	type PermissionCatalogPage,
	type PermissionEditError,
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
	type PermissionOwner,
	type PermissionOwnerPolicy,
	type PermissionPolicyPage,
	type PermissionPolicySubject,
	type PermissionPolicySubjectQuery,
	type PermissionRequest,
	type PermissionRole,
	type PermissionRoleCreate,
	type PermissionRoleEdit,
	type PermissionRoleOverview,
	type PermissionRoleParentsEdit,
	type PermissionScope,
	type PermissionScopeEntry,
	type PermissionScopeFilter,
	type PermissionSelector,
	type PermissionStatus,
	type PermissionSubjectRequest,
	type PermissionSubjectRoleSummary,
	type PermissionVersionedEdit,
	type PermissionWorkspaceOverview,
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
	rank as rankValue,
	requestKeys,
	resolveActionTarget,
	resolveBatchActionTarget,
	resolveScopeFilter,
	revision as expectedPolicyRevision,
	roleId,
	textKey,
} from './input.ts'
import {
	batchExplain,
	effectivePermissions,
	explain,
	ownerPolicy,
	publicAction,
	publicGrant,
	publicMembership,
	publicScope,
	subjectRoleSummary,
} from './inspection.ts'
import { cursor, fetchPageSize, MAX_ACTION_PAGE_SIZE, page, PAGE_SIZE, tuple } from './page.ts'
import {
	normalizeChange,
	policyField,
	requireExplicitRole,
	requireRole,
	resolveChanges,
	storeSelector,
} from './policy-input.ts'
import { PolicyStore, storedOwner } from './policy-store.ts'
import { invalidPolicyResult, PermissionRuntime } from './runtime.ts'
import { PermissionsWorkbench } from './workbench.ts'

export { PermissionsConfig } from './config.ts'
export { BASE_ROLE_ID } from './contracts.ts'
export type * from './contracts.ts'
export { PermissionPageError } from './page.ts'

const WorkbenchRef = defineServiceRef<Workbench>()
const MAX_BATCH_EXPLAIN = 64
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

function unwrapSingleChangeErr(error: PermissionEditError): PermissionEditError {
	if (error.code !== 'INVALID_POLICY') return error
	const stripped = error.field.replace(/^changes\[0\]\.?/, '')
	return { ...error, field: stripped || error.field }
}

function unwrapSingleChangeError<T extends PermissionEditReceipt>(
	result: PermissionEditResult<T>,
): PermissionEditResult<T> {
	return result.isErr() ? Result.err(unwrapSingleChangeErr(result.error)) : result
}

function actionPageLimit(value: unknown): number {
	const parsed = integer(value, 'limit', 1)
	if (parsed > MAX_ACTION_PAGE_SIZE) {
		throw new TypeError(`limit must be a safe integer between 1 and ${MAX_ACTION_PAGE_SIZE}`)
	}
	return parsed
}

@Plugin({ displayName: 'Permissions' })
export class Permissions extends BasePlugin {
	private readonly config = this.configs.use(PermissionsConfig)
	private readonly candidates = new CandidateDirectory()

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
		this.ctx.effects.defer(() => this.candidates.stop(), { tag: 'permission-candidates' })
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
					{
						available: () => this.candidates.available,
						search: (query) =>
							this.candidates.search(query, { principal, signal }, runtime.catalog.scopes),
					},
				)
			},
		})
	}

	/** Make a source available to authorized Workbench readers until disposed or the caller stops. */
	registerCandidates(source: PermissionCandidateSource): () => void {
		return this.candidates.register(source, this.ctx.caller ?? this.ctx)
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

	explain(input: PermissionActionTarget & PermissionRequest): Promise<PermissionExplanation> {
		fields(input, ' definition action subjectKey scopes context signal ')
		const { definition, action, ...request } = input
		const target = resolveActionTarget({ definition, action })
		const runtime = generation(this.ctx.pluginInfo).runtime
		return explain(
			runtime,
			target.definitionKey,
			target.name,
			requestKeys(runtime.catalog.scopes, request as PermissionRequest),
		)
	}

	batchExplain(input: PermissionBatchExplainInput): Promise<PermissionBatchExplainResult> {
		fields(input, ' subjectKey scopes context signal actions ')
		const { actions, ...request } = input
		if (!Array.isArray(actions)) throw new TypeError('actions must be an array')
		if (actions.length > MAX_BATCH_EXPLAIN) {
			throw new TypeError(`batchExplain supports at most ${MAX_BATCH_EXPLAIN} actions`)
		}
		const targets = actions.map(resolveBatchActionTarget)
		const runtime = generation(this.ctx.pluginInfo).runtime
		return batchExplain(
			runtime,
			targets,
			requestKeys(runtime.catalog.scopes, request as PermissionRequest),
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
		fields(input, ' definition query cursor locale limit ')
		const definition = input.definition === undefined ? undefined : definitionKey(input.definition)
		const search =
			input.query === undefined || input.query === ''
				? ''
				: textKey(input.query, 'query').toLowerCase()
		const locale = input.locale === undefined ? undefined : textKey(input.locale, 'locale')
		const limit = input.limit === undefined ? PAGE_SIZE : actionPageLimit(input.limit)
		const catalog = generation(this.ctx.pluginInfo).runtime.catalog
		return this.catalogPage(
			'actions',
			limit === PAGE_SIZE ? [definition, search, locale] : [definition, search, locale, limit],
			input.cursor,
			catalog.listActions(definition, search),
			(action) => publicAction(action, locale),
			limit,
		)
	}

	async listScopes(
		input: Paged & { readonly locale?: string } = {},
	): Promise<PermissionCatalogPage<PermissionScope>> {
		fields(input, ' cursor locale ')
		const locale = input.locale === undefined ? undefined : textKey(input.locale, 'locale')
		const scopes = generation(this.ctx.pluginInfo)
			.runtime.catalog.scopes.list()
			.toSorted((a, b) => compareText(a.scopeId, b.scopeId))
		return this.catalogPage('scopes', [locale], input.cursor, scopes, (item) =>
			publicScope(item, locale),
		)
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

	listPolicySubjects(
		input: PermissionPolicySubjectQuery = {},
	): Promise<PermissionPolicyPage<PermissionPolicySubject>> {
		fields(input, ' query roleId cursor ')
		const search =
			input.query === undefined || input.query === '' ? undefined : textKey(input.query, 'query')
		const filterRoleId = input.roleId === undefined ? undefined : roleId(input.roleId)
		const query = this.query('policy-subjects', search, filterRoleId)
		const start = cursor(input.cursor, query, (value) => textKey(value, 'cursor subjectKey'))
		const runtime = generation(this.ctx.pluginInfo).runtime
		return runtime.stable(async (stamp) => {
			const { revision, subjectKeys } = await runtime.read(stamp, () =>
				runtime.store.listPolicySubjectKeys({
					...(search !== undefined ? { query: search } : {}),
					...(filterRoleId !== undefined ? { roleId: filterRoleId } : {}),
					...(start?.after !== undefined ? { after: start.after } : {}),
					limit: fetchPageSize,
				}),
			)
			let items: readonly PermissionPolicySubject[] = []
			if (subjectKeys.length > 0) {
				const summaries = await runtime.read(stamp, () =>
					runtime.store.readPolicySubjectSummaries(subjectKeys),
				)
				items = summaries.items
			}
			return {
				policyRevision: revision,
				...page(
					query,
					start?.revision,
					revision,
					items,
					(item) => item.subjectKey,
					(item) => item,
				),
			}
		})
	}

	getWorkspaceOverview(
		input: { readonly locale?: string } = {},
	): Promise<PermissionWorkspaceOverview> {
		fields(input, ' locale ')
		const locale = input.locale === undefined ? undefined : textKey(input.locale, 'locale')
		const runtime = generation(this.ctx.pluginInfo).runtime
		return runtime.stable(async (stamp) => {
			const { grantCounts, memberCounts } = await runtime.read(stamp, () =>
				runtime.store.readRoleCounts(),
			)
			const sortedRoles = [...stamp.snapshot.roles.values()].sort((a, b) => a.roleId - b.roleId)
			const roles: PermissionRoleOverview[] = []
			for (const role of sortedRoles) {
				roles.push({
					roleId: role.roleId,
					name: role.name,
					rank: role.rank,
					description: role.description,
					isBase: role.isBase,
					parentIds: role.parentIds,
					grantCount: grantCounts.get(role.roleId) ?? 0,
					memberCount: memberCounts.get(role.roleId) ?? 0,
				})
			}
			const scopes = runtime.catalog.scopes
				.list()
				.toSorted((a, b) => compareText(a.scopeId, b.scopeId))
				.map((item) => publicScope(item, locale))
			return {
				status: {
					enforce: runtime.enforce,
					policyRevision: stamp.policyRevision,
					catalogRevision: stamp.catalogRevision,
				},
				roles,
				scopes,
			}
		})
	}

	getOwnerPolicy(input: { readonly owner: PermissionOwner }): Promise<PermissionOwnerPolicy> {
		fields(input, ' owner ')
		const owner = permissionOwner(input.owner)
		const runtime = generation(this.ctx.pluginInfo).runtime
		return ownerPolicy(runtime, owner)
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
		input: PermissionScopeFilter & Paged,
	): Promise<PermissionPolicyPage<PermissionScopeEntry>> {
		fields(input, ' scope scopeId definition key value cursor ')
		const { cursor: token, ...filter } = input
		const runtime = generation(this.ctx.pluginInfo).runtime
		const resource = resolveScopeFilter(runtime.catalog.scopes, filter as PermissionScopeFilter)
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
	): Promise<PermissionEditResult<PermissionApplyReceipt>> {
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
			const resolved = resolveChanges(changes, runtime.catalog, snapshot, runtime.clock())
			const result = await runtime.store.applyChanges(resolved.batch, snapshot.revision)
			const receipt: PermissionApplyReceipt = resolved.createdRoles
				? { policyRevision: result.revision, createdRoles: resolved.createdRoles }
				: { policyRevision: result.revision }
			return {
				receipt,
				nextRoleId: resolved.nextRoleId,
				roles: resolved.nextRoles,
				affected: result.affected,
				deletedRoles: resolved.deletedRoles,
				changedParentRoles: resolved.changedParentRoles,
			}
		})
	}

	setGrant(input: PermissionVersionedEdit & PermissionGrantInput): Promise<PermissionEditResult> {
		fields(
			input,
			' owner target definition pattern selector effect expiresAt expectedRevision allowInactive ',
		)
		const { expectedRevision, ...grant } = input
		return this.applyChanges({ expectedRevision, changes: [{ kind: 'set-grant', ...grant }] })
	}

	revokeGrant(input: PermissionVersionedEdit & GrantTarget): Promise<PermissionEditResult> {
		fields(input, ' grantId owner target definition pattern selector expectedRevision ')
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

	async createRole(
		input: PermissionRoleCreate,
	): Promise<PermissionEditResult<PermissionEditReceipt & RoleTarget>> {
		fields(input, ' name rank description parentIds expectedRevision ')
		const name = textKey(input.name, 'name')
		const expectedRevision = expectedPolicyRevision(input.expectedRevision)
		let parents: readonly { readonly kind: 'role'; readonly roleId: number }[] | undefined
		if (input.parentIds !== undefined) {
			if (!Array.isArray(input.parentIds)) throw new TypeError('parentIds must be an array')
			parents = input.parentIds.map((id) => ({ kind: 'role', roleId: roleId(id) }))
		}
		const result = await this.applyChanges({
			expectedRevision,
			changes: [
				{
					kind: 'create-role',
					ref: 'created',
					name,
					...(input.rank !== undefined ? { rank: input.rank } : {}),
					...(input.description !== undefined ? { description: input.description } : {}),
					...(parents !== undefined ? { parents } : {}),
				},
			],
		})
		if (result.isErr()) return Result.err(unwrapSingleChangeErr(result.error))
		return Result.ok({
			policyRevision: result.value.policyRevision,
			roleId: result.value.createdRoles!.created!,
		})
	}

	async updateRole(input: PermissionRoleEdit): Promise<PermissionEditResult> {
		fields(input, ' roleId name rank description expectedRevision ')
		const id = roleId(input.roleId)
		const name = input.name === undefined ? undefined : textKey(input.name, 'name')
		const expectedRevision = expectedPolicyRevision(input.expectedRevision)
		const result = await this.applyChanges({
			expectedRevision,
			changes: [
				{
					kind: 'update-role',
					roleId: id,
					...(name !== undefined ? { name } : {}),
					...(input.rank !== undefined ? { rank: input.rank } : {}),
					...(input.description !== undefined ? { description: input.description } : {}),
				},
			],
		})
		return unwrapSingleChangeError(result)
	}

	async deleteRole(input: PermissionVersionedEdit & RoleTarget): Promise<PermissionEditResult> {
		fields(input, ' roleId expectedRevision ')
		const id = roleId(input.roleId)
		const expectedRevision = expectedPolicyRevision(input.expectedRevision)
		const result = await this.applyChanges({
			expectedRevision,
			changes: [{ kind: 'delete-role', roleId: id }],
		})
		return unwrapSingleChangeError(result)
	}

	async setRoleParents(input: PermissionRoleParentsEdit): Promise<PermissionEditResult> {
		fields(input, ' roleId parentIds expectedRevision ')
		const id = roleId(input.roleId)
		const expectedRevision = expectedPolicyRevision(input.expectedRevision)
		if (!Array.isArray(input.parentIds)) throw new TypeError('parentIds must be an array')
		const parents = input.parentIds.map((parentId) => ({
			kind: 'role' as const,
			roleId: roleId(parentId),
		}))
		const result = await this.applyChanges({
			expectedRevision,
			changes: [{ kind: 'set-role-parents', role: { kind: 'role', roleId: id }, parents }],
		})
		return unwrapSingleChangeError(result)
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
		input: PermissionVersionedEdit & PermissionScopeFilter,
	): Promise<PermissionEditResult> {
		fields(input, ' scope scopeId definition key value expectedRevision ')
		const { expectedRevision, ...filter } = input
		const runtime = generation(this.ctx.pluginInfo).runtime
		const resource = resolveScopeFilter(runtime.catalog.scopes, filter as PermissionScopeFilter)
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
		pageSize: number = PAGE_SIZE,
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
				rows.slice(offset, offset + pageSize + 1),
				(_item, index) => offset + index + 1,
				project,
				pageSize,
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
