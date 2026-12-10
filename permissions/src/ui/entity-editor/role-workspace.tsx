import { m } from '#i18n/messages'
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Checkbox,
	Group,
	NumberInput,
	Paper,
	Popover,
	ScrollArea,
	SegmentedControl,
	Select,
	Stack,
	Text,
	TextInput,
} from '@mantine/core'
import { useMemo, useState } from 'react'
import {
	BASE_ROLE_ID,
	type PermissionCatalogAction,
	type PermissionOwnerPolicy,
	type PermissionRoleOverview,
	type PermissionScope,
	type PermissionRoleRef,
	type PermissionScopeSelectorDto,
} from '../../contracts.ts'
import { GrantTable } from '../grant-table.tsx'
import { type ownerPolicyQuery, usePermissionLocale } from '../manager.scope.ts'
import { QuickAddBar } from '../quick-add-bar.tsx'
import type { RecentContextPreset } from '../scope-input.tsx'
import {
	applyDraftToOwnerPolicy,
	roleRefKey,
	stageAddGrant,
	stageDeleteNewRole,
	stageDeleteRole,
	stageSetRoleParents,
	stageUpdateNewRole,
	stageUpdateRole,
	undoDeleteRole,
	wouldCreateCycle,
	type EntitySelection,
	type ProjectedRole,
	type StagingDraft,
} from '../staging.ts'
import { compareNatural, IconCopy, IconTrash, IconUndo, IconX, PageStatus } from '../support.tsx'
import { RoleMembersSection } from './role-members-section.tsx'

export function RoleWorkspace({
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
	readonly actions: readonly PermissionCatalogAction[]
	readonly scopes: readonly PermissionScope[]
	readonly draft: StagingDraft
	readonly writable: boolean
	readonly refresh: number
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: PermissionScopeSelectorDto, label: string): void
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
					candidate.parents.some((parent) => roleRefKey(parent) === role.key),
			),
		[roles, role.key],
	)

	// Valid parent options: exclude self, base role, deleted roles, existing parents, and cycle-forming roles
	const existingParentKeys = useMemo(
		() => new Set(role.parents.map((parent) => roleRefKey(parent))),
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
			.sort((a, b) => (b.rank ?? -1) - (a.rank ?? -1) || compareNatural(a.name, b.name))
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

	function setParents(nextParents: readonly PermissionRoleRef[]) {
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
		.sort((a, b) => (b.rank ?? -1) - (a.rank ?? -1) || compareNatural(a.name, b.name))
		.map((r) => ({ value: r.key, label: r.rank !== null ? `${r.name} (R${r.rank})` : r.name }))

	return (
		<Stack gap="xs" style={{ flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden' }}>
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
										w={96}
										styles={{ label: { whiteSpace: 'nowrap' } }}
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
												onDraftChange(stageDeleteNewRole(draft, role.refId, baselineRoles))
												onSelect({ kind: 'role', roleId: BASE_ROLE_ID })
											} else if (role.roleId !== null) {
												onDraftChange(stageDeleteRole(draft, role.roleId, baselineRoles))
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
			)}
		</Stack>
	)
}
