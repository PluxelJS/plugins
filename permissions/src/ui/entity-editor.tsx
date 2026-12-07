import { m } from '#i18n'
import {
	ActionIcon,
	Alert,
	Badge,
	Box,
	Button,
	Checkbox,
	Code,
	Divider,
	Group,
	NumberInput,
	Paper,
	Popover,
	ScrollArea,
	SegmentedControl,
	Select,
	Stack,
	Table,
	Text,
	TextInput,
} from '@mantine/core'
import { useEffect, useMemo, useState } from 'react'
import type {
	PermissionAction,
	PermissionMembership,
	PermissionOwnerPolicy,
	PermissionRoleOverview,
	PermissionScope,
	PolicyRoleRef,
	SerializedScopeSelector,
} from '../contracts.ts'
import { CandidateInput } from './candidate-input.tsx'
import { ExpiryBadgePicker, ExpirySelectControl, resolveExpirySelection } from './expiry-picker.tsx'
import { ClientPaginationBar, GrantTable } from './grant-table.tsx'
import {
	usePermissionLocale,
	managerScope,
	ownerPolicyQuery,
	roleMembersQuery,
} from './manager.scope.ts'
import { QuickAddBar } from './quick-add-bar.tsx'
import { ContextChipsEditor, ScopeInput, type RecentContextPreset } from './scope-input.tsx'
import {
	applyDraftToOwnerPolicy,
	normalizeSelector,
	roleRefKey,
	stageAddGrant,
	stageAddMembership,
	stageDeleteNewRole,
	stageDeleteRole,
	stageRemoveAddedMembership,
	stageRevokeMembership,
	stageSetRoleParents,
	stageUpdateAddedMembership,
	stageUpdateMembership,
	stageUpdateNewRole,
	stageUpdateRole,
	undoDeleteRole,
	undoMembershipChange,
	wouldCreateCycle,
	type EntitySelection,
	type ProjectedMembershipRow,
	type ProjectedRole,
	type StagingDraft,
} from './staging.ts'
import {
	actionLookupKey,
	EditStatus,
	errorMessage,
	expiryText,
	formatRemaining,
	IconCopy,
	IconFlask,
	IconPlus,
	IconSearch,
	IconTrash,
	IconUndo,
	IconX,
	PageNavigation,
	PageStatus,
	scopeLabelMap,
	scopeText,
	shortDefinitionLabel,
	usePageCursor,
	usePolicyEdit,
} from './support.tsx'

const MEMBERS_PAGE_SIZE = 50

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
	readonly actions: readonly PermissionAction[]
	readonly scopes: readonly PermissionScope[]
	readonly draft: StagingDraft
	readonly writable: boolean
	readonly refresh: number
	readonly policyRevision: number
	readonly subjectLabels: Readonly<Record<string, string>>
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: SerializedScopeSelector, label: string): void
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
	readonly actions: readonly PermissionAction[]
	readonly scopes: readonly PermissionScope[]
	readonly draft: StagingDraft
	readonly writable: boolean
	readonly refresh: number
	readonly policyRevision: number
	readonly subjectLabels: Readonly<Record<string, string>>
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: SerializedScopeSelector, label: string): void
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

function RoleWorkspace({
	role,
	baselineRole,
	baselinePolicy,
	policyQuery,
	roles,
	baselineRoles,
	roleNameMap,
	actions,
	scopes,
	draft,
	writable,
	refresh,
	recentContexts,
	onUseContext,
	onDraftChange,
	onSelect,
}: {
	readonly role: ProjectedRole
	readonly baselineRole: PermissionRoleOverview | undefined
	readonly baselinePolicy: PermissionOwnerPolicy | undefined
	readonly policyQuery: ReturnType<typeof ownerPolicyQuery.useQuery> | undefined
	readonly roles: readonly ProjectedRole[]
	readonly baselineRoles: readonly PermissionRoleOverview[]
	readonly roleNameMap: ReadonlyMap<string, string>
	readonly actions: readonly PermissionAction[]
	readonly scopes: readonly PermissionScope[]
	readonly draft: StagingDraft
	readonly writable: boolean
	readonly refresh: number
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: SerializedScopeSelector, label: string): void
	onDraftChange(next: StagingDraft): void
	onSelect(selection: EntitySelection): void
}) {
	const locale = usePermissionLocale()
	const [subTab, setSubTab] = useState<'grants' | 'members'>('grants')
	const [copyOpen, setCopyOpen] = useState(false)
	const [copyTargetKey, setCopyTargetKey] = useState<string | null>(null)
	const [childrenPopoverOpen, setChildrenPopoverOpen] = useState(false)

	const isRemoved = role.status === 'removed'
	const canEdit = writable && !isRemoved

	const projected = useMemo(
		() => applyDraftToOwnerPolicy(role.ref, baselinePolicy, draft),
		[role.ref, baselinePolicy, draft],
	)

	// Child roles inheriting from this role (computed from projected roles so staged edits reflect live!)
	const childRoles = useMemo(
		() =>
			roles.filter(
				(candidate) =>
					candidate.status !== 'removed' &&
					candidate.parents.some((p) => roleRefKey(p) === role.key),
			),
		[roles, role.key],
	)

	// Valid parent options: exclude self, base role, deleted roles, existing parents, and cycle-forming roles
	const existingParentKeys = useMemo(
		() => new Set(role.parents.map((p) => roleRefKey(p))),
		[role.parents],
	)

	const addableParentOptions = useMemo(() => {
		if (role.isBase) return []
		return roles
			.filter((candidate) => {
				if (candidate.isBase || candidate.status === 'removed') return false
				if (candidate.key === role.key) return false
				if (existingParentKeys.has(candidate.key)) return false
				return !wouldCreateCycle(roles, role.ref, candidate.ref)
			})
			.map((candidate) => ({
				value: candidate.key,
				label: candidate.rank !== null ? `${candidate.name} (R${candidate.rank})` : candidate.name,
			}))
	}, [roles, role, existingParentKeys])

	// Check parent rank hierarchy warning
	const rankWarning = useMemo(() => {
		if (role.isBase || isRemoved || role.parents.length === 0) return null
		let maxParentRank: number | null = null
		let blockingParentName = ''
		for (const parentRef of role.parents) {
			const pk = roleRefKey(parentRef)
			const parent = roles.find((r) => r.key === pk)
			if (!parent || parent.rank === null) continue
			if (maxParentRank === null || parent.rank > maxParentRank) {
				maxParentRank = parent.rank
				blockingParentName = parent.name
			}
		}
		if (maxParentRank === null) return null
		if (role.rank === null || maxParentRank >= role.rank) {
			return {
				parentName: blockingParentName,
				maxParentRank,
				suggestedRank: maxParentRank + 10,
			}
		}
		return null
	}, [role, roles, isRemoved])

	function updateRoleFields(patch: {
		readonly name?: string
		readonly rank?: number | null
		readonly description?: string | null
	}) {
		if (role.refId !== null) {
			onDraftChange(stageUpdateNewRole(draft, role.refId, patch))
		} else if (baselineRole) {
			onDraftChange(stageUpdateRole(draft, baselineRole, patch))
		}
	}

	function setParents(nextParents: readonly PolicyRoleRef[]) {
		onDraftChange(stageSetRoleParents(draft, role.ref, nextParents, baselineRoles))
	}

	function copyAllGrantsTo(targetKey: string) {
		const target = roles.find((r) => r.key === targetKey)
		if (!target) return
		let next = draft
		for (const g of projected.directGrants) {
			if (g.status === 'removed') continue
			next = stageAddGrant(next, {
				owner: target.ref,
				definition: g.definition,
				pattern: g.pattern,
				selector: g.selector,
				effect: g.effect,
				expiresAt: g.expiresAt,
				allowInactive: g.allowInactive,
			})
		}
		onDraftChange(next)
		setCopyOpen(false)
		setCopyTargetKey(null)
	}

	const copyTargets = roles
		.filter((r) => r.status !== 'removed' && r.key !== role.key)
		.map((r) => ({ value: r.key, label: r.rank !== null ? `${r.name} (R${r.rank})` : r.name }))

	return (
		<Stack gap="xs" style={{ flex: 1, minWidth: 0, minHeight: 0, overflowY: 'auto' }}>
			{/* Role Header */}
			<Paper withBorder p="xs" radius="sm" style={{ flexShrink: 0 }}>
				<Stack gap={6}>
					{isRemoved && role.roleId !== null && (
						<Alert color="red" py={6} px="xs">
							<Group justify="space-between" align="center">
								<Text size="xs">{m.role_pending_deletion({}, { locale })}</Text>
								<Button
									size="compact-xs"
									variant="light"
									color="blue"
									leftSection={<IconUndo size={12} />}
									onClick={() => onDraftChange(undoDeleteRole(draft, role.roleId!))}
								>
									{m.undo_delete({}, { locale })}
								</Button>
							</Group>
						</Alert>
					)}

					<Group justify="space-between" align="end" gap="xs" wrap="wrap">
						<Group align="end" gap="xs" wrap="wrap" style={{ flex: 1, minWidth: 220 }}>
							<TextInput
								size="xs"
								label={m.role_name({}, { locale })}
								value={role.name}
								readOnly={!canEdit}
								onChange={({ currentTarget }) => updateRoleFields({ name: currentTarget.value })}
								style={{ minWidth: 128, flex: '1 1 140px', maxWidth: 210 }}
							/>
							{role.isBase ? (
								<Badge size="md" variant="outline" color="gray" mb={5}>
									{m.base_role_rank({}, { locale })}
								</Badge>
							) : (
								<Group align="end" gap={6} wrap="nowrap">
									<NumberInput
										size="xs"
										label={m.role_rank({}, { locale })}
										w={78}
										min={0}
										allowDecimal={false}
										disabled={!canEdit || role.rank === null}
										value={role.rank ?? ''}
										placeholder={m.none({}, { locale })}
										onChange={(val) => {
											if (typeof val === 'number' && Number.isSafeInteger(val) && val >= 0) {
												updateRoleFields({ rank: val })
											}
										}}
									/>
									<Checkbox
										size="xs"
										mb={6}
										label={m.unranked({}, { locale })}
										disabled={!canEdit}
										checked={role.rank === null}
										onChange={({ currentTarget }) =>
											updateRoleFields({ rank: currentTarget.checked ? null : 10 })
										}
									/>
								</Group>
							)}
							<TextInput
								size="xs"
								label={m.note({}, { locale })}
								placeholder={m.role_purpose_placeholder({}, { locale })}
								value={role.description ?? ''}
								readOnly={!canEdit}
								onChange={({ currentTarget }) =>
									updateRoleFields({ description: currentTarget.value || null })
								}
								style={{ flex: '1 1 130px', minWidth: 120 }}
							/>
						</Group>

						{canEdit && (
							<Group gap={6} wrap="nowrap">
								{copyTargets.length > 0 && (
									<Popover
										opened={copyOpen}
										onChange={setCopyOpen}
										position="bottom-end"
										withArrow
										shadow="md"
										width={250}
									>
										<Popover.Target>
											<Button
												size="xs"
												variant="default"
												title={m.copy_all_direct_rules({}, { locale })}
												leftSection={<IconCopy size={12} />}
												onClick={() => setCopyOpen((v) => !v)}
											>
												{m.copy_permissions({}, { locale })}
											</Button>
										</Popover.Target>
										<Popover.Dropdown>
											<Stack gap="xs">
												<Text size="xs" fw={600}>
													{m.copy_direct_rules_to_role({}, { locale })}
												</Text>
												<Select
													size="xs"
													placeholder={m.select_target_role({}, { locale })}
													searchable
													comboboxProps={{ withinPortal: false }}
													data={copyTargets}
													value={copyTargetKey}
													onChange={setCopyTargetKey}
												/>
												<Group justify="flex-end" gap="xs">
													<Button
														size="compact-xs"
														variant="default"
														onClick={() => setCopyOpen(false)}
													>
														{m.cancel({}, { locale })}
													</Button>
													<Button
														size="compact-xs"
														disabled={!copyTargetKey}
														onClick={() => copyTargetKey && copyAllGrantsTo(copyTargetKey)}
													>
														{m.copy({}, { locale })}
													</Button>
												</Group>
											</Stack>
										</Popover.Dropdown>
									</Popover>
								)}
								{!role.isBase && (
									<Button
										size="xs"
										variant="light"
										color="red"
										leftSection={<IconTrash size={12} />}
										onClick={() => {
											if (role.refId !== null) {
												onDraftChange(stageDeleteNewRole(draft, role.refId))
												onSelect({ kind: 'role', roleId: 1 })
											} else if (role.roleId !== null) {
												onDraftChange(stageDeleteRole(draft, role.roleId))
											}
										}}
									>
										{m.delete_role({}, { locale })}
									</Button>
								)}
							</Group>
						)}
					</Group>

					{/* Inheritance Row */}
					{!role.isBase && (
						<Group gap="md" align="center" wrap="wrap">
							<Group gap={6} align="center" wrap="wrap" style={{ flex: 1, minWidth: 220 }}>
								<Text size="xs" c="dimmed" fw={500}>
									{m.inherits_from_label({}, { locale })}
								</Text>
								{role.parents.length === 0 ? (
									<Text size="xs" c="dimmed">
										{m.none({}, { locale })}
									</Text>
								) : (
									<Group
										gap={6}
										wrap="wrap"
										align="center"
										style={
											role.parents.length > 6 ? { maxHeight: 64, overflowY: 'auto' } : undefined
										}
									>
										{role.parents.map((parentRef) => {
											const pk = roleRefKey(parentRef)
											const parentRole = roles.find((r) => r.key === pk)
											const label =
												roleNameMap.get(pk) ??
												(parentRef.kind === 'role'
													? m.role_number({ roleId: parentRef.roleId }, { locale })
													: parentRef.ref)
											return (
												<Badge
													key={pk}
													size="sm"
													variant="light"
													color="indigo"
													style={{ textTransform: 'none', cursor: 'pointer' }}
													onClick={() => onSelect(parentRef)}
													rightSection={
														canEdit ? (
															<ActionIcon
																size={14}
																variant="transparent"
																color="indigo"
																aria-label={m.remove_parent_role({ label }, { locale })}
																onClick={(event) => {
																	event.stopPropagation()
																	setParents(role.parents.filter((p) => roleRefKey(p) !== pk))
																}}
															>
																<IconX size={10} />
															</ActionIcon>
														) : undefined
													}
												>
													{label}
													{parentRole?.rank !== null && parentRole?.rank !== undefined
														? ` (R${parentRole.rank})`
														: ''}
												</Badge>
											)
										})}
									</Group>
								)}
								{canEdit && addableParentOptions.length > 0 && (
									<Select
										size="xs"
										w={165}
										placeholder={m.add_parent_role({}, { locale })}
										aria-label={m.add_inherited_role({}, { locale })}
										searchable
										limit={50}
										data={addableParentOptions}
										value={null}
										onChange={(val) => {
											if (!val) return
											const picked = roles.find((r) => r.key === val)
											if (picked) setParents([...role.parents, picked.ref])
										}}
									/>
								)}
							</Group>

							{childRoles.length > 0 && (
								<Group gap={6} align="center" wrap="wrap">
									<Text size="xs" c="dimmed" fw={500}>
										{m.inherited_by_label({}, { locale })}
									</Text>
									{childRoles.length <= 4 ? (
										childRoles.map((child) => (
											<Badge
												key={child.key}
												size="sm"
												variant="outline"
												color="gray"
												style={{ textTransform: 'none', cursor: 'pointer' }}
												onClick={() => onSelect(child.ref)}
											>
												{child.name}
											</Badge>
										))
									) : (
										<Popover
											opened={childrenPopoverOpen}
											onChange={setChildrenPopoverOpen}
											position="bottom-end"
											withArrow
											shadow="md"
											width={280}
										>
											<Popover.Target>
												<Badge
													size="sm"
													variant="outline"
													color="gray"
													style={{ textTransform: 'none', cursor: 'pointer' }}
													onClick={() => setChildrenPopoverOpen((v) => !v)}
												>
													{m.inherited_by_count({ count: childRoles.length }, { locale })}
												</Badge>
											</Popover.Target>
											<Popover.Dropdown>
												<Stack gap={6}>
													<Text size="xs" fw={600}>
														{m.child_roles_heading(
															{ name: role.name, count: childRoles.length },
															{ locale },
														)}
													</Text>
													<ScrollArea.Autosize mah={220}>
														<Group gap={4} wrap="wrap">
															{childRoles.map((child) => (
																<Badge
																	key={child.key}
																	size="sm"
																	variant="light"
																	color="indigo"
																	style={{ textTransform: 'none', cursor: 'pointer' }}
																	onClick={() => {
																		setChildrenPopoverOpen(false)
																		onSelect(child.ref)
																	}}
																>
																	{child.name}
																	{child.rank !== null ? ` (R${child.rank})` : ''}
																</Badge>
															))}
														</Group>
													</ScrollArea.Autosize>
												</Stack>
											</Popover.Dropdown>
										</Popover>
									)}
								</Group>
							)}
						</Group>
					)}

					{/* Rank Hierarchy Warning */}
					{rankWarning && (
						<Alert color="yellow" py={5} px="xs">
							<Group justify="space-between" align="center" gap="xs" wrap="wrap">
								<Text size="xs">
									{m.parent_role_priority(
										{
											parent: rankWarning.parentName,
											parentRank: rankWarning.maxParentRank,
											rank: role.rank === null ? m.unranked({}, { locale }) : `R${role.rank}`,
										},
										{ locale },
									)}
								</Text>
								{canEdit && (
									<Button
										size="compact-xs"
										variant="light"
										color="yellow"
										onClick={() => updateRoleFields({ rank: rankWarning.suggestedRank })}
									>
										{m.raise_rank_to({}, { locale }) + ' '}
										{rankWarning.suggestedRank}
									</Button>
								)}
							</Group>
						</Alert>
					)}

					{!role.isBase && (
						<Group justify="space-between" align="center">
							<SegmentedControl
								size="xs"
								value={subTab}
								onChange={(v) => setSubTab(v === 'members' ? 'members' : 'grants')}
								data={[
									{
										label: m.rule_count_tab({ length: projected.directGrants.length }, { locale }),
										value: 'grants',
									},
									{
										label: m.membership_count_tab(
											{ length: projected.memberships.length },
											{ locale },
										),
										value: 'members',
									},
								]}
							/>
							{baselinePolicy?.truncated && (
								<Badge size="xs" color="yellow" variant="light">
									{m.results_truncated({}, { locale })}
								</Badge>
							)}
						</Group>
					)}
				</Stack>
			</Paper>

			{policyQuery && <PageStatus query={policyQuery} />}

			{/* Main Content Area */}
			{subTab === 'grants' || role.isBase ? (
				<>
					<ScrollArea style={{ flex: 1, minHeight: 240 }} pr="sm">
						<GrantTable
							owner={role.ref}
							directGrants={projected.directGrants}
							inheritedGrants={projected.inheritedGrants}
							actions={actions}
							scopes={scopes}
							roles={roles}
							roleNameMap={roleNameMap}
							draft={draft}
							writable={canEdit}
							refresh={refresh}
							truncated={baselinePolicy?.truncated === true}
							recentContexts={recentContexts}
							onUseContext={onUseContext}
							onDraftChange={onDraftChange}
							onJumpToRole={onSelect}
						/>
					</ScrollArea>
					{canEdit && (
						<QuickAddBar
							owner={role.ref}
							actions={actions}
							scopes={scopes}
							draft={draft}
							recentContexts={recentContexts}
							onUseContext={onUseContext}
							onDraftChange={onDraftChange}
						/>
					)}
				</>
			) : (
				<ScrollArea style={{ flex: 1, minHeight: 220 }}>
					<RoleMembersSection
						role={role}
						memberships={projected.memberships}
						scopes={scopes}
						draft={draft}
						writable={canEdit}
						refresh={refresh}
						truncated={baselinePolicy?.truncated === true}
						recentContexts={recentContexts}
						onUseContext={onUseContext}
						onDraftChange={onDraftChange}
						onSelectSubject={(subjectKey) => onSelect({ kind: 'subject', subjectKey })}
					/>
				</ScrollArea>
			)}
		</Stack>
	)
}

function RoleMembersSection({
	role,
	memberships,
	scopes,
	draft,
	writable,
	refresh,
	truncated,
	recentContexts,
	onUseContext,
	onDraftChange,
	onSelectSubject,
}: {
	readonly role: ProjectedRole
	readonly memberships: readonly ProjectedMembershipRow[]
	readonly scopes: readonly PermissionScope[]
	readonly draft: StagingDraft
	readonly writable: boolean
	readonly refresh: number
	readonly truncated: boolean
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: SerializedScopeSelector, label: string): void
	onDraftChange(next: StagingDraft): void
	onSelectSubject(subjectKey: string): void
}) {
	const locale = usePermissionLocale()
	const [subjectKey, setSubjectKey] = useState('')
	const [selector, setSelector] = useState<SerializedScopeSelector>([])
	const [expiryPreset, setExpiryPreset] = useState('permanent')
	const [customMinutes, setCustomMinutes] = useState<number | string>(60)
	const [error, setError] = useState<string>()
	const [now, setNow] = useState(Date.now)
	const [search, setSearch] = useState('')
	const [page, setPage] = useState(1)
	const [showAll, setShowAll] = useState(false)
	const [serverMembersOpen, setServerMembersOpen] = useState(false)

	const scopeMap = useMemo(() => scopeLabelMap(scopes), [scopes])

	const hasTemporary = memberships.some((membership) => membership.expiresAt !== null)
	useEffect(() => {
		if (!hasTemporary) return
		const timer = setInterval(() => setNow(Date.now()), 5_000)
		return () => clearInterval(timer)
	}, [hasTemporary])

	const needle = search.trim().toLowerCase()
	useEffect(() => {
		setPage(1)
	}, [needle, role.key])

	const filteredMemberships = useMemo(() => {
		if (!needle) return memberships
		return memberships.filter((row) => {
			if (row.subjectKey.toLowerCase().includes(needle)) return true
			return row.selector.some(
				(t) =>
					t.key.toLowerCase().includes(needle) ||
					scopeText([t], scopeMap, locale).toLowerCase().includes(needle) ||
					t.values.some((v) => v.toLowerCase().includes(needle)),
			)
		})
	}, [memberships, needle, scopeMap])

	const totalPages = Math.max(1, Math.ceil(filteredMemberships.length / MEMBERS_PAGE_SIZE))
	const safePage = Math.min(page, totalPages)
	const visibleMemberships = useMemo(() => {
		if (showAll || filteredMemberships.length <= MEMBERS_PAGE_SIZE) return filteredMemberships
		const start = (safePage - 1) * MEMBERS_PAGE_SIZE
		return filteredMemberships.slice(start, start + MEMBERS_PAGE_SIZE)
	}, [filteredMemberships, showAll, safePage])

	function addMember() {
		setError(undefined)
		const trimmed = subjectKey.trim()
		if (!trimmed) return
		try {
			const expiresAt = resolveExpirySelection(expiryPreset, customMinutes, locale)
			onDraftChange(
				stageAddMembership(draft, {
					subjectKey: trimmed,
					role: role.ref,
					selector,
					expiresAt,
				}),
			)
			setSubjectKey('')
			setSelector([])
		} catch (caught) {
			setError(errorMessage(caught, locale))
		}
	}

	function updateMember(
		row: ProjectedMembershipRow,
		patch: { readonly selector?: SerializedScopeSelector; readonly expiresAt?: number | null },
	) {
		if (row.localId) {
			onDraftChange(stageUpdateAddedMembership(draft, row.localId, patch))
		} else if (row.baseline) {
			onDraftChange(stageUpdateMembership(draft, row.baseline, patch))
		}
	}

	function revokeOrUndo(row: ProjectedMembershipRow) {
		if (row.localId) {
			onDraftChange(stageRemoveAddedMembership(draft, row.localId))
		} else if (row.baseline) {
			if (row.status === 'removed') {
				onDraftChange(undoMembershipChange(draft, row.baseline.membershipId))
			} else {
				onDraftChange(stageRevokeMembership(draft, row.baseline))
			}
		}
	}

	return (
		<Stack gap="sm">
			{truncated && role.roleId !== null && (
				<Alert color="yellow" py={6} px="xs">
					<Stack gap={6}>
						<Group justify="space-between" align="center" gap="xs" wrap="wrap">
							<Text size="xs">{m.members_snapshot_truncated({}, { locale })}</Text>
							<Button
								size="compact-xs"
								variant={serverMembersOpen ? 'filled' : 'light'}
								color="yellow"
								onClick={() => setServerMembersOpen((v) => !v)}
							>
								{serverMembersOpen
									? m.close_server_pagination({}, { locale })
									: m.server_pagination({}, { locale })}
							</Button>
						</Group>
						{serverMembersOpen && (
							<TruncatedRoleMembersBrowser
								roleId={role.roleId}
								scopes={scopes}
								draft={draft}
								writable={writable}
								refresh={refresh}
								onDraftChange={onDraftChange}
								onSelectSubject={onSelectSubject}
							/>
						)}
					</Stack>
				</Alert>
			)}

			{writable && (
				<Paper withBorder p="xs" radius="sm">
					<Stack gap="xs">
						<Text size="xs" fw={600}>
							{m.add_members_to_role({}, { locale })}
						</Text>
						<Group align="start" gap="xs" wrap="wrap">
							<Box style={{ flex: 1, minWidth: 220 }}>
								<CandidateInput
									size="xs"
									placeholder={m.search_subject_key({}, { locale })}
									required={false}
									value={subjectKey}
									filter={{ kind: 'subject' }}
									onChange={setSubjectKey}
									onPick={({ candidate: c }) => {
										if (c.kind === 'subject') setSubjectKey(c.subjectKey)
									}}
								/>
							</Box>
							<ExpirySelectControl
								preset={expiryPreset}
								customMinutes={customMinutes}
								onPresetChange={setExpiryPreset}
								onCustomMinutesChange={setCustomMinutes}
							/>
							<Button
								size="xs"
								leftSection={<IconPlus size={12} />}
								disabled={!subjectKey.trim()}
								onClick={addMember}
							>
								{m.bind_member({}, { locale })}
							</Button>
						</Group>
						<Group gap="xs" align="center">
							<Text size="xs" c="dimmed">
								{m.restrict_context({}, { locale })}
							</Text>
							<ContextChipsEditor
								value={selector}
								scopes={scopes}
								recentContexts={recentContexts}
								onUseContext={onUseContext}
								onChange={setSelector}
							/>
						</Group>
						{error && (
							<Alert color="red" py={4} px="xs">
								<Text size="xs">{error}</Text>
							</Alert>
						)}
					</Stack>
				</Paper>
			)}

			{/* Members Search Bar */}
			<Group justify="space-between" align="center" gap="xs" wrap="wrap">
				<TextInput
					size="xs"
					type="search"
					placeholder={m.filter_subject_or_context({}, { locale })}
					leftSection={<IconSearch size={13} />}
					value={search}
					onChange={({ currentTarget }) => setSearch(currentTarget.value)}
					style={{ flex: 1, minWidth: 200, maxWidth: 320 }}
				/>
				<Text size="xs" c="dimmed">
					{m.membership_result_count({ count: filteredMemberships.length }, { locale })}
					{needle ? m.total_unfiltered_bindings({ length: memberships.length }, { locale }) : ''}
				</Text>
			</Group>

			<Table.ScrollContainer minWidth={560}>
				<Table verticalSpacing={6} horizontalSpacing="xs" highlightOnHover>
					<Table.Thead>
						<Table.Tr>
							<Table.Th>{m.subject({}, { locale })}</Table.Th>
							<Table.Th>{m.context({}, { locale })}</Table.Th>
							<Table.Th w={130}>{m.expiration({}, { locale })}</Table.Th>
							<Table.Th w={90} ta="right">
								{m.actions({}, { locale })}
							</Table.Th>
						</Table.Tr>
					</Table.Thead>
					<Table.Tbody>
						{visibleMemberships.length === 0 ? (
							<Table.Tr>
								<Table.Td colSpan={4}>
									<Text size="sm" c="dimmed" ta="center" py="md">
										{memberships.length === 0
											? m.no_explicit_memberships({}, { locale })
											: m.no_matching_memberships({}, { locale })}
									</Text>
								</Table.Td>
							</Table.Tr>
						) : (
							visibleMemberships.map((row) => {
								const isRemoved = row.status === 'removed'
								const rowBg =
									row.status === 'added'
										? 'var(--mantine-color-green-light)'
										: row.status === 'modified'
											? 'var(--mantine-color-orange-light)'
											: row.status === 'removed'
												? 'var(--mantine-color-red-light)'
												: undefined
								return (
									<Table.Tr
										key={row.rowKey}
										style={{ background: rowBg, opacity: isRemoved ? 0.6 : 1 }}
									>
										<Table.Td>
											<Group gap={6} wrap="nowrap">
												<Button
													size="compact-xs"
													variant="subtle"
													px={4}
													onClick={() => onSelectSubject(row.subjectKey)}
												>
													{row.subjectKey}
												</Button>
												{row.status === 'added' && (
													<Badge size="xs" color="green" variant="filled">
														{m.added({}, { locale })}
													</Badge>
												)}
												{row.status === 'modified' && (
													<Badge size="xs" color="orange" variant="filled">
														{m.modified({}, { locale })}
													</Badge>
												)}
												{row.status === 'removed' && (
													<Badge size="xs" color="red" variant="filled">
														{m.pending_revocation({}, { locale })}
													</Badge>
												)}
											</Group>
										</Table.Td>
										<Table.Td>
											<ContextChipsEditor
												value={row.selector}
												scopes={scopes}
												maxVisibleChips={2}
												recentContexts={recentContexts}
												onUseContext={onUseContext}
												writable={writable && !isRemoved}
												onChange={(nextSelector) => updateMember(row, { selector: nextSelector })}
											/>
										</Table.Td>
										<Table.Td>
											<ExpiryBadgePicker
												expiresAt={row.expiresAt}
												now={now}
												writable={writable && !isRemoved}
												onChange={(expiresAt) => updateMember(row, { expiresAt })}
											/>
										</Table.Td>
										<Table.Td ta="right">
											{writable && (
												<Group gap={4} justify="flex-end" wrap="nowrap">
													{row.status === 'modified' && row.membershipId !== null && (
														<ActionIcon
															size="xs"
															variant="subtle"
															color="orange"
															title={m.undo_membership_edit({}, { locale })}
															aria-label={m.undo_membership_edit({}, { locale })}
															onClick={() =>
																onDraftChange(undoMembershipChange(draft, row.membershipId!))
															}
														>
															<IconUndo size={12} />
														</ActionIcon>
													)}
													<ActionIcon
														size="xs"
														variant="subtle"
														color={isRemoved ? 'blue' : 'red'}
														title={
															isRemoved
																? m.restore_membership({}, { locale })
																: m.revoke_membership({}, { locale })
														}
														aria-label={
															isRemoved
																? m.restore_membership({}, { locale })
																: m.revoke_membership({}, { locale })
														}
														onClick={() => revokeOrUndo(row)}
													>
														{isRemoved ? <IconUndo size={12} /> : <IconTrash size={12} />}
													</ActionIcon>
												</Group>
											)}
										</Table.Td>
									</Table.Tr>
								)
							})
						)}
						{filteredMemberships.length > MEMBERS_PAGE_SIZE && (
							<Table.Tr bg="var(--mantine-color-default-hover)">
								<Table.Td colSpan={4}>
									<ClientPaginationBar
										label={m.memberships({}, { locale })}
										page={safePage}
										totalPages={totalPages}
										totalItems={filteredMemberships.length}
										showAll={showAll}
										onPrev={() => setPage((p) => Math.max(1, p - 1))}
										onNext={() => setPage((p) => Math.min(totalPages, p + 1))}
										onToggleShowAll={() => setShowAll((v) => !v)}
									/>
								</Table.Td>
							</Table.Tr>
						)}
					</Table.Tbody>
				</Table>
			</Table.ScrollContainer>
		</Stack>
	)
}

function TruncatedRoleMembersBrowser({
	roleId,
	scopes,
	draft,
	writable,
	refresh,
	onDraftChange,
	onSelectSubject,
}: {
	readonly roleId: number
	readonly scopes: readonly PermissionScope[]
	readonly draft: StagingDraft
	readonly writable: boolean
	readonly refresh: number
	onDraftChange(next: StagingDraft): void
	onSelectSubject(subjectKey: string): void
}) {
	const locale = usePermissionLocale()
	const page = usePageCursor(`role-members:${roleId}:${refresh}`)
	const query = roleMembersQuery.useQuery({
		refresh,
		roleId,
		...(page.cursor ? { cursor: page.cursor } : {}),
	})
	const scopeMap = useMemo(() => scopeLabelMap(scopes), [scopes])

	function toggleRevoke(membership: PermissionMembership) {
		if (membership.membershipId in draft.revokedMemberships) {
			onDraftChange(undoMembershipChange(draft, membership.membershipId))
		} else {
			onDraftChange(stageRevokeMembership(draft, membership))
		}
	}

	return (
		<Paper withBorder p="xs" radius="xs">
			<Stack gap="xs">
				<PageStatus query={query} page={page} />
				{query.data && (
					<Stack gap={4}>
						{query.data.items.length === 0 ? (
							<Text size="xs" c="dimmed">
								{m.no_server_memberships({}, { locale })}
							</Text>
						) : (
							query.data.items.map((membership) => {
								const revoked = membership.membershipId in draft.revokedMemberships
								return (
									<Group
										key={membership.membershipId}
										justify="space-between"
										align="center"
										gap="xs"
										wrap="nowrap"
									>
										<Group gap={6} wrap="wrap" style={{ minWidth: 0, flex: 1 }}>
											<Button
												size="compact-xs"
												variant="subtle"
												px={4}
												td={revoked ? 'line-through' : undefined}
												onClick={() => onSelectSubject(membership.subjectKey)}
											>
												{membership.subjectKey}
											</Button>
											<Text size="xs" c="dimmed" truncate>
												{scopeText(membership.selector, scopeMap, locale)} ·{' '}
												{expiryText(membership.expiresAt, locale)}
											</Text>
										</Group>
										{writable && (
											<Button
												size="compact-xs"
												variant="subtle"
												color={revoked ? 'blue' : 'red'}
												onClick={() => toggleRevoke(membership)}
											>
												{revoked
													? m.restore_membership({}, { locale })
													: m.mark_for_revocation({}, { locale })}
											</Button>
										)}
									</Group>
								)
							})
						)}
						<PageNavigation page={page} next={query.data.nextCursor} busy={query.isFetching} />
					</Stack>
				)}
			</Stack>
		</Paper>
	)
}

function SubjectWorkspace({
	subjectKey,
	subjectLabel,
	baselinePolicy,
	policyQuery,
	roles,
	roleNameMap,
	actions,
	scopes,
	draft,
	writable,
	refresh,
	policyRevision,
	recentContexts,
	onUseContext,
	onDraftChange,
	onSelect,
	onRefresh,
	onOpenExplain,
}: {
	readonly subjectKey: string
	readonly subjectLabel?: string
	readonly baselinePolicy: PermissionOwnerPolicy | undefined
	readonly policyQuery: ReturnType<typeof ownerPolicyQuery.useQuery>
	readonly roles: readonly ProjectedRole[]
	readonly roleNameMap: ReadonlyMap<string, string>
	readonly actions: readonly PermissionAction[]
	readonly scopes: readonly PermissionScope[]
	readonly draft: StagingDraft
	readonly writable: boolean
	readonly refresh: number
	readonly policyRevision: number
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: SerializedScopeSelector, label: string): void
	onDraftChange(next: StagingDraft): void
	onSelect(selection: EntitySelection): void
	onRefresh(): void
	onOpenExplain(subjectKey: string): void
}) {
	const locale = usePermissionLocale()
	const { api, host } = managerScope.useWorkbench()
	const edit = usePolicyEdit(onRefresh)
	const [clearError, setClearError] = useState<string>()
	const [now, setNow] = useState(Date.now)

	// Bind Role popover
	const [bindOpen, setBindOpen] = useState(false)
	const [bindRoleKey, setBindRoleKey] = useState<string | null>(null)
	const [bindSelector, setBindSelector] = useState<SerializedScopeSelector>([])
	const [bindExpiryPreset, setBindExpiryPreset] = useState('permanent')
	const [bindCustomMinutes, setBindCustomMinutes] = useState<number | string>(60)

	// Temporary Mute preset popover
	const [muteOpen, setMuteOpen] = useState(false)
	const [muteActionKey, setMuteActionKey] = useState<string | null>(null)
	const [muteSelector, setMuteSelector] = useState<SerializedScopeSelector>([])
	const [muteMinutes, setMuteMinutes] = useState<number | string>(15)

	const selection: EntitySelection = { kind: 'subject', subjectKey }
	const projected = useMemo(
		() => applyDraftToOwnerPolicy(selection, baselinePolicy, draft),
		[subjectKey, baselinePolicy, draft],
	)

	const hasTemporary = projected.memberships.some((membership) => membership.expiresAt !== null)
	useEffect(() => {
		if (!hasTemporary) return
		const timer = setInterval(() => setNow(Date.now()), 5_000)
		return () => clearInterval(timer)
	}, [hasTemporary])

	const scopeMap = useMemo(() => scopeLabelMap(scopes), [scopes])

	const bindableRoles = useMemo(
		() =>
			roles
				.filter((r) => !r.isBase && r.status !== 'removed')
				.sort((a, b) => (b.rank ?? -1) - (a.rank ?? -1) || a.name.localeCompare(b.name))
				.map((r) => ({
					value: r.key,
					label: r.rank !== null ? `${r.name} (R${r.rank})` : r.name,
				})),
		[roles],
	)

	const muteActionOptions = useMemo(
		() =>
			actions.map((a) => ({
				value: actionLookupKey(a.definition, a.action),
				label: `${a.label ?? a.action} · ${a.description} (${shortDefinitionLabel(a.definition)})`,
			})),
		[actions],
	)

	function submitBindRole() {
		if (!bindRoleKey) return
		const target = roles.find((r) => r.key === bindRoleKey)
		if (!target) return
		const expiresAt = resolveExpirySelection(bindExpiryPreset, bindCustomMinutes, locale)
		onDraftChange(
			stageAddMembership(draft, {
				subjectKey,
				role: target.ref,
				selector: normalizeSelector(bindSelector),
				expiresAt,
			}),
		)
		setBindOpen(false)
		setBindRoleKey(null)
		setBindSelector([])
		setBindExpiryPreset('permanent')
	}

	function submitTempMute() {
		if (!muteActionKey) return
		const meta = actions.find((a) => actionLookupKey(a.definition, a.action) === muteActionKey)
		if (!meta) return
		const mins = typeof muteMinutes === 'number' && muteMinutes > 0 ? muteMinutes : 15
		onDraftChange(
			stageAddGrant(draft, {
				owner: { kind: 'subject', subjectKey },
				definition: meta.definition,
				pattern: meta.action,
				selector: normalizeSelector(muteSelector),
				effect: 'deny',
				expiresAt: Date.now() + mins * 60_000,
			}),
		)
		setMuteOpen(false)
		setMuteActionKey(null)
		setMuteSelector([])
	}

	async function clearSubject() {
		setClearError(undefined)
		if (
			await host.confirm({
				title: m.clear_subject_confirm({ subjectKey }, { locale }),
				message: m.clear_subject_explanation({}, { locale }),
				confirmLabel: m.clear_subject_policy({}, { locale }),
				tone: 'danger',
			})
		) {
			await edit.run(() =>
				api.clearSubjectPolicyDto({ subjectKey, expectedRevision: policyRevision }),
			)
		}
	}

	return (
		<Stack gap="xs" style={{ flex: 1, minWidth: 0, minHeight: 0, overflowY: 'auto' }}>
			{/* Subject Header */}
			<Paper withBorder p="xs" radius="sm" style={{ flexShrink: 0 }}>
				<Stack gap={6}>
					<Group justify="space-between" align="center" wrap="wrap" gap="xs">
						<Group gap="xs" align="center" wrap="wrap">
							<Text fw={700} size="sm">
								{subjectLabel ?? subjectKey}
							</Text>
							<Code fz="xs">{subjectKey}</Code>
							{baselinePolicy?.isSuperSubject && (
								<Badge size="sm" color="violet" variant="filled">
									{m.super_subject({}, { locale })}
								</Badge>
							)}
						</Group>

						<Group gap="xs" wrap="wrap">
							<Button
								size="xs"
								variant="light"
								leftSection={<IconFlask size={13} />}
								onClick={() => onOpenExplain(subjectKey)}
							>
								{m.simulate({}, { locale })}
							</Button>

							{writable && (
								<>
									<Popover
										opened={muteOpen}
										onChange={setMuteOpen}
										position="bottom-end"
										withArrow
										shadow="md"
										width={380}
									>
										<Popover.Target>
											<Button
												size="xs"
												variant="light"
												color="orange"
												onClick={() => setMuteOpen((v) => !v)}
											>
												{m.temporary_mute({}, { locale })}
											</Button>
										</Popover.Target>
										<Popover.Dropdown>
											<Stack gap="xs">
												<Text size="xs" fw={600}>
													{m.temporary_deny_description({}, { locale })}
												</Text>
												<Select
													size="xs"
													label={m.target_action({}, { locale })}
													placeholder={m.search_action_to_deny({}, { locale })}
													searchable
													comboboxProps={{ withinPortal: false }}
													data={muteActionOptions}
													value={muteActionKey}
													onChange={setMuteActionKey}
												/>
												<NumberInput
													size="xs"
													label={m.duration_minutes({}, { locale })}
													min={1}
													allowDecimal={false}
													value={muteMinutes}
													onChange={setMuteMinutes}
												/>
												<ScopeInput
													value={muteSelector}
													onChange={setMuteSelector}
													scopes={scopes}
													recentContexts={recentContexts}
													onUseContext={onUseContext}
													multiple
													withinPortal={false}
												/>
												<Group justify="flex-end" gap="xs">
													<Button
														size="compact-xs"
														variant="default"
														onClick={() => setMuteOpen(false)}
													>
														{m.cancel({}, { locale })}
													</Button>
													<Button
														size="compact-xs"
														color="orange"
														disabled={!muteActionKey}
														onClick={submitTempMute}
													>
														{m.add_deny_rule({}, { locale })}
													</Button>
												</Group>
											</Stack>
										</Popover.Dropdown>
									</Popover>

									<Button
										size="xs"
										variant="subtle"
										color="red"
										loading={edit.pending}
										onClick={() =>
											void clearSubject().catch((caught: unknown) =>
												setClearError(errorMessage(caught, locale)),
											)
										}
									>
										{m.clear_subject_policy({}, { locale })}
									</Button>
								</>
							)}
						</Group>
					</Group>

					<Divider />

					{/* Role Memberships Chips */}
					<Group gap={6} align="center" wrap="wrap">
						<Text size="xs" c="dimmed" fw={500}>
							{m.role_membership_label({}, { locale })}
						</Text>
						{projected.memberships.length === 0 ? (
							<Text size="xs" c="dimmed">
								{m.only_everyone({}, { locale })}
							</Text>
						) : (
							projected.memberships.map((membership) => (
								<SubjectMembershipChip
									key={membership.rowKey}
									membership={membership}
									roleNameMap={roleNameMap}
									scopes={scopes}
									scopeMap={scopeMap}
									now={now}
									writable={writable}
									draft={draft}
									recentContexts={recentContexts}
									onUseContext={onUseContext}
									onDraftChange={onDraftChange}
									onJumpToRole={() => onSelect(membership.role)}
								/>
							))
						)}

						{writable && bindableRoles.length > 0 && (
							<Popover
								opened={bindOpen}
								onChange={setBindOpen}
								position="bottom-start"
								withArrow
								shadow="md"
								width={380}
							>
								<Popover.Target>
									<Button
										size="compact-xs"
										variant="light"
										leftSection={<IconPlus size={11} />}
										onClick={() => setBindOpen((v) => !v)}
									>
										{m.bind_role({}, { locale })}
									</Button>
								</Popover.Target>
								<Popover.Dropdown>
									<Stack gap="xs">
										<Text size="xs" fw={600}>
											{m.assign_role_to_subject({}, { locale })}
										</Text>
										<Select
											size="xs"
											label={m.role({}, { locale })}
											placeholder={m.select_role_by_name({}, { locale })}
											searchable
											comboboxProps={{ withinPortal: false }}
											data={bindableRoles}
											value={bindRoleKey}
											onChange={setBindRoleKey}
										/>
										<ScopeInput
											value={bindSelector}
											onChange={setBindSelector}
											scopes={scopes}
											recentContexts={recentContexts}
											onUseContext={onUseContext}
											multiple
											withinPortal={false}
										/>
										<Group gap="xs" align="center">
											<Text size="xs" c="dimmed">
												{m.expiration_label({}, { locale })}
											</Text>
											<ExpirySelectControl
												preset={bindExpiryPreset}
												customMinutes={bindCustomMinutes}
												onPresetChange={setBindExpiryPreset}
												onCustomMinutesChange={setBindCustomMinutes}
												withinPortal={false}
											/>
										</Group>
										<Group justify="flex-end" gap="xs">
											<Button
												size="compact-xs"
												variant="default"
												onClick={() => setBindOpen(false)}
											>
												{m.cancel({}, { locale })}
											</Button>
											<Button size="compact-xs" disabled={!bindRoleKey} onClick={submitBindRole}>
												{m.add_membership({}, { locale })}
											</Button>
										</Group>
									</Stack>
								</Popover.Dropdown>
							</Popover>
						)}
					</Group>

					{clearError && (
						<Alert color="red" py={4} px="xs" role="alert">
							<Text size="xs">{clearError}</Text>
						</Alert>
					)}
					<EditStatus edit={edit} />
				</Stack>
			</Paper>

			<PageStatus query={policyQuery} />

			<ScrollArea style={{ flex: 1, minHeight: 240 }} pr="sm">
				<GrantTable
					owner={{ kind: 'subject', subjectKey }}
					directGrants={projected.directGrants}
					inheritedGrants={projected.inheritedGrants}
					actions={actions}
					scopes={scopes}
					roles={roles}
					roleNameMap={roleNameMap}
					draft={draft}
					writable={writable}
					refresh={refresh}
					truncated={baselinePolicy?.truncated === true}
					recentContexts={recentContexts}
					onUseContext={onUseContext}
					onDraftChange={onDraftChange}
					onJumpToRole={onSelect}
				/>
			</ScrollArea>

			{writable && (
				<QuickAddBar
					owner={{ kind: 'subject', subjectKey }}
					actions={actions}
					scopes={scopes}
					draft={draft}
					recentContexts={recentContexts}
					onUseContext={onUseContext}
					onDraftChange={onDraftChange}
				/>
			)}
		</Stack>
	)
}

function SubjectMembershipChip({
	membership,
	roleNameMap,
	scopes,
	scopeMap,
	now,
	writable,
	draft,
	recentContexts,
	onUseContext,
	onDraftChange,
	onJumpToRole,
}: {
	readonly membership: ProjectedMembershipRow
	readonly roleNameMap: ReadonlyMap<string, string>
	readonly scopes: readonly PermissionScope[]
	readonly scopeMap: ReadonlyMap<string, PermissionScope>
	readonly now: number
	readonly writable: boolean
	readonly draft: StagingDraft
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: SerializedScopeSelector, label: string): void
	onDraftChange(next: StagingDraft): void
	onJumpToRole(): void
}) {
	const locale = usePermissionLocale()
	const [opened, setOpened] = useState(false)
	const rk = roleRefKey(membership.role)
	const roleName =
		roleNameMap.get(rk) ??
		(membership.role.kind === 'role'
			? m.role_number({ roleId: membership.role.roleId }, { locale })
			: membership.role.ref)
	const isRemoved = membership.status === 'removed'
	const scopeSummary =
		membership.selector.length > 0 ? ` · ${scopeText(membership.selector, scopeMap, locale)}` : ''
	const expirySummary =
		membership.expiresAt !== null ? ` · ${formatRemaining(membership.expiresAt, now, locale)}` : ''

	const color =
		membership.status === 'added'
			? 'green'
			: membership.status === 'modified'
				? 'orange'
				: membership.status === 'removed'
					? 'red'
					: 'indigo'

	function update(patch: {
		readonly selector?: SerializedScopeSelector
		readonly expiresAt?: number | null
	}) {
		if (membership.localId) {
			onDraftChange(stageUpdateAddedMembership(draft, membership.localId, patch))
		} else if (membership.baseline) {
			onDraftChange(stageUpdateMembership(draft, membership.baseline, patch))
		}
	}

	function removeOrUndo() {
		if (membership.localId) {
			onDraftChange(stageRemoveAddedMembership(draft, membership.localId))
		} else if (membership.baseline) {
			if (isRemoved) {
				onDraftChange(undoMembershipChange(draft, membership.baseline.membershipId))
			} else {
				onDraftChange(stageRevokeMembership(draft, membership.baseline))
			}
		}
	}

	const badge = (
		<Badge
			size="md"
			variant={isRemoved ? 'outline' : 'light'}
			color={color}
			style={{
				textTransform: 'none',
				cursor: 'pointer',
				textDecoration: isRemoved ? 'line-through' : undefined,
			}}
			title={`${roleName}${scopeSummary} · ${expiryText(membership.expiresAt, locale)}`}
			onClick={() => setOpened((v) => !v)}
			rightSection={
				writable ? (
					<ActionIcon
						size={14}
						variant="transparent"
						color={color}
						title={
							isRemoved ? m.restore_membership({}, { locale }) : m.revoke_membership({}, { locale })
						}
						aria-label={
							isRemoved
								? m.restore_role_membership({ roleName }, { locale })
								: m.revoke_role_membership({ roleName }, { locale })
						}
						onClick={(e) => {
							e.stopPropagation()
							removeOrUndo()
						}}
					>
						{isRemoved ? <IconUndo size={10} /> : <IconX size={10} />}
					</ActionIcon>
				) : undefined
			}
		>
			{roleName}
			{scopeSummary}
			{expirySummary}
		</Badge>
	)

	if (!opened) return badge

	return (
		<Popover opened onChange={setOpened} position="bottom-start" withArrow shadow="md" width={380}>
			<Popover.Target>{badge}</Popover.Target>
			<Popover.Dropdown>
				<SubjectMembershipPopoverBody
					roleName={roleName}
					membership={membership}
					scopes={scopes}
					recentContexts={recentContexts}
					onUseContext={onUseContext}
					writable={writable && !isRemoved}
					onUpdate={update}
					onClose={() => setOpened(false)}
					onJumpToRole={() => {
						setOpened(false)
						onJumpToRole()
					}}
				/>
			</Popover.Dropdown>
		</Popover>
	)
}

function SubjectMembershipPopoverBody({
	roleName,
	membership,
	scopes,
	recentContexts,
	onUseContext,
	writable,
	onUpdate,
	onClose,
	onJumpToRole,
}: {
	readonly roleName: string
	readonly membership: ProjectedMembershipRow
	readonly scopes: readonly PermissionScope[]
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: SerializedScopeSelector, label: string): void
	readonly writable: boolean
	onUpdate(patch: {
		readonly selector?: SerializedScopeSelector
		readonly expiresAt?: number | null
	}): void
	onClose(): void
	onJumpToRole(): void
}) {
	const locale = usePermissionLocale()
	const [selectorDraft, setSelectorDraft] = useState<SerializedScopeSelector>(membership.selector)
	const [expiryPreset, setExpiryPreset] = useState(
		membership.expiresAt === null ? 'permanent' : 'keep',
	)
	const [customMinutes, setCustomMinutes] = useState<number | string>(60)
	const scopeMap = useMemo(() => scopeLabelMap(scopes), [scopes])

	function apply() {
		const nextSelector = normalizeSelector(selectorDraft)
		if (nextSelector.length > 0) {
			onUseContext?.(nextSelector, scopeText(nextSelector, scopeMap, locale))
		}
		const nextExpiry =
			expiryPreset === 'keep'
				? membership.expiresAt
				: resolveExpirySelection(expiryPreset, customMinutes, locale)
		onUpdate({ selector: nextSelector, expiresAt: nextExpiry })
		onClose()
	}

	return (
		<Stack gap="xs">
			<Group justify="space-between" align="center">
				<Text size="xs" fw={600}>
					{m.role_membership_heading({}, { locale })}
					{roleName}
				</Text>
				<Button size="compact-xs" variant="subtle" onClick={onJumpToRole}>
					{m.open_role_editor({}, { locale })}
				</Button>
			</Group>
			{writable ? (
				<>
					<ScopeInput
						value={selectorDraft}
						onChange={setSelectorDraft}
						scopes={scopes}
						recentContexts={recentContexts}
						onUseContext={onUseContext}
						multiple
						withinPortal={false}
					/>
					<Group gap="xs" align="center">
						<Text size="xs" c="dimmed">
							{m.expiration_label({}, { locale })}
						</Text>
						{expiryPreset === 'keep' ? (
							<Group gap={4}>
								<Text size="xs">{expiryText(membership.expiresAt, locale)}</Text>
								<Button
									size="compact-xs"
									variant="subtle"
									onClick={() => setExpiryPreset('permanent')}
								>
									{m.edit({}, { locale })}
								</Button>
							</Group>
						) : (
							<ExpirySelectControl
								preset={expiryPreset}
								customMinutes={customMinutes}
								onPresetChange={setExpiryPreset}
								onCustomMinutesChange={setCustomMinutes}
								withinPortal={false}
							/>
						)}
					</Group>
					<Group justify="flex-end" gap="xs">
						<Button size="compact-xs" variant="default" onClick={onClose}>
							{m.cancel({}, { locale })}
						</Button>
						<Button size="compact-xs" onClick={apply}>
							{m.apply({}, { locale })}
						</Button>
					</Group>
				</>
			) : (
				<Text size="xs" c="dimmed">
					{m.expires_label({}, { locale })}
					{expiryText(membership.expiresAt, locale)}
				</Text>
			)}
		</Stack>
	)
}
