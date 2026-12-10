import { m } from '#i18n/messages'
import { Paper, Text } from '@mantine/core'
import type {
	PermissionCatalogAction,
	PermissionRoleOverview,
	PermissionScope,
	PermissionScopeSelectorDto,
} from '../contracts.ts'
import { RoleWorkspace } from './entity-editor/role-workspace.tsx'
import { SubjectWorkspace } from './entity-editor/subject-workspace.tsx'
import { ownerPolicyQuery, usePermissionLocale } from './manager.scope.ts'
import type { RecentContextPreset } from './scope-input.tsx'
import type { EntitySelection, ProjectedRole, StagingDraft } from './staging.ts'

export function EntityEditor({
	selection,
	roles,
	baselineRoles,
	roleNameMap,
	actions,
	scopes,
	draft,
	writable,
	refresh,
	policyRevision,
	subjectLabels,
	recentContexts,
	onUseContext,
	onDraftChange,
	onSelect,
	onRefresh,
	onOpenExplain,
}: {
	readonly selection: EntitySelection
	readonly roles: readonly ProjectedRole[]
	readonly baselineRoles: readonly PermissionRoleOverview[]
	readonly roleNameMap: ReadonlyMap<string, string>
	readonly actions: readonly PermissionCatalogAction[]
	readonly scopes: readonly PermissionScope[]
	readonly draft: StagingDraft
	readonly writable: boolean
	readonly refresh: number
	readonly policyRevision: number
	readonly subjectLabels: Readonly<Record<string, string>>
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: PermissionScopeSelectorDto, label: string): void
	onDraftChange(next: StagingDraft): void
	onSelect(selection: EntitySelection): void
	onRefresh(): void
	onOpenExplain(subjectKey: string): void
}) {
	const locale = usePermissionLocale()
	if (selection.kind === 'new-role') {
		const role = roles.find((r) => r.refId === selection.ref)
		if (!role) {
			return (
				<Paper withBorder p="lg" style={{ flex: 1 }}>
					<Text size="sm" c="dimmed">
						{m.draft_role_missing({}, { locale })}
					</Text>
				</Paper>
			)
		}
		return (
			<RoleWorkspace
				role={role}
				baselineRole={undefined}
				baselinePolicy={undefined}
				policyQuery={undefined}
				roles={roles}
				baselineRoles={baselineRoles}
				roleNameMap={roleNameMap}
				actions={actions}
				scopes={scopes}
				draft={draft}
				writable={writable}
				refresh={refresh}
				recentContexts={recentContexts}
				onUseContext={onUseContext}
				onDraftChange={onDraftChange}
				onSelect={onSelect}
			/>
		)
	}

	return (
		<ExistingEntityEditor
			selection={selection}
			roles={roles}
			baselineRoles={baselineRoles}
			roleNameMap={roleNameMap}
			actions={actions}
			scopes={scopes}
			draft={draft}
			writable={writable}
			refresh={refresh}
			policyRevision={policyRevision}
			subjectLabels={subjectLabels}
			recentContexts={recentContexts}
			onUseContext={onUseContext}
			onDraftChange={onDraftChange}
			onSelect={onSelect}
			onRefresh={onRefresh}
			onOpenExplain={onOpenExplain}
		/>
	)
}

function ExistingEntityEditor({
	selection,
	roles,
	baselineRoles,
	roleNameMap,
	actions,
	scopes,
	draft,
	writable,
	refresh,
	policyRevision,
	subjectLabels,
	recentContexts,
	onUseContext,
	onDraftChange,
	onSelect,
	onRefresh,
	onOpenExplain,
}: {
	readonly selection: Extract<EntitySelection, { kind: 'role' | 'subject' }>
	readonly roles: readonly ProjectedRole[]
	readonly baselineRoles: readonly PermissionRoleOverview[]
	readonly roleNameMap: ReadonlyMap<string, string>
	readonly actions: readonly PermissionCatalogAction[]
	readonly scopes: readonly PermissionScope[]
	readonly draft: StagingDraft
	readonly writable: boolean
	readonly refresh: number
	readonly policyRevision: number
	readonly subjectLabels: Readonly<Record<string, string>>
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: PermissionScopeSelectorDto, label: string): void
	onDraftChange(next: StagingDraft): void
	onSelect(selection: EntitySelection): void
	onRefresh(): void
	onOpenExplain(subjectKey: string): void
}) {
	const locale = usePermissionLocale()
	const policyQuery = ownerPolicyQuery.useQuery({ refresh, owner: selection })

	if (selection.kind === 'role') {
		const role = roles.find((r) => r.roleId === selection.roleId)
		const baselineRole = baselineRoles.find((r) => r.roleId === selection.roleId)
		if (!role) {
			return (
				<Paper withBorder p="lg" style={{ flex: 1 }}>
					<Text size="sm" c="dimmed">
						{m.role_not_found({ roleId: selection.roleId }, { locale })}
					</Text>
				</Paper>
			)
		}
		return (
			<RoleWorkspace
				role={role}
				baselineRole={baselineRole}
				baselinePolicy={policyQuery.data}
				policyQuery={policyQuery}
				roles={roles}
				baselineRoles={baselineRoles}
				roleNameMap={roleNameMap}
				actions={actions}
				scopes={scopes}
				draft={draft}
				writable={writable}
				refresh={refresh}
				recentContexts={recentContexts}
				onUseContext={onUseContext}
				onDraftChange={onDraftChange}
				onSelect={onSelect}
			/>
		)
	}

	return (
		<SubjectWorkspace
			subjectKey={selection.subjectKey}
			subjectLabel={subjectLabels[selection.subjectKey]}
			baselinePolicy={policyQuery.data}
			policyQuery={policyQuery}
			roles={roles}
			roleNameMap={roleNameMap}
			actions={actions}
			scopes={scopes}
			draft={draft}
			writable={writable}
			refresh={refresh}
			policyRevision={policyQuery.data?.policyRevision ?? policyRevision}
			recentContexts={recentContexts}
			onUseContext={onUseContext}
			onDraftChange={onDraftChange}
			onSelect={onSelect}
			onRefresh={onRefresh}
			onOpenExplain={onOpenExplain}
		/>
	)
}
