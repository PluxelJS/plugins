import { m } from '#i18n/messages'
import {
	Badge,
	Box,
	Button,
	Divider,
	Group,
	Paper,
	ScrollArea,
	SegmentedControl,
	Select,
	Stack,
	Text,
	TextInput,
	UnstyledButton,
} from '@mantine/core'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import type { PermissionRoleOverview } from '../contracts.ts'
import { CandidateInput, type PickedCandidate } from './candidate-input.tsx'
import { usePermissionLocale } from './manager.scope.ts'
import { BaseRolePinnedRow, CreateRolePopover, RoleRow } from './sidebar/role-rows.tsx'
import { SubjectsTabList } from './sidebar/subjects-tab.tsx'
import {
	buildRoleTreeRows,
	reorderRankedRoles,
	selectionKey,
	stageCreateRole,
	type EntitySelection,
	type ProjectedRole,
	type StagingDraft,
} from './staging.ts'
import { compareNatural, IconChevronDown, IconChevronRight, IconSearch } from './support.tsx'

function collectDirtySubjectKeys(draft: StagingDraft): readonly string[] {
	const set = new Set<string>()
	for (const g of draft.addedGrants) {
		if (g.owner.kind === 'subject') set.add(g.owner.subjectKey)
	}
	for (const g of Object.values(draft.updatedGrants)) {
		if (g.owner.kind === 'subject') set.add(g.owner.subjectKey)
	}
	for (const g of Object.values(draft.revokedGrants)) {
		if (g.owner.kind === 'subject') set.add(g.owner.subjectKey)
	}
	for (const membership of draft.addedMemberships) set.add(membership.subjectKey)
	for (const membership of Object.values(draft.updatedMemberships)) set.add(membership.subjectKey)
	for (const membership of Object.values(draft.revokedMemberships)) set.add(membership.subjectKey)
	return [...set].sort(compareNatural)
}

const EMPTY_RECENT_ENTITIES: readonly EntitySelection[] = []

export function EntitySidebar({
	roles,
	baselineRoles,
	roleNameMap,
	draft,
	pendingCount = 0,
	recentEntities = EMPTY_RECENT_ENTITIES,
	selection,
	writable,
	refresh,
	initialTab = 'roles',
	onSelect,
	onDraftChange,
	onSubjectPick,
}: {
	readonly roles: readonly ProjectedRole[]
	readonly baselineRoles: readonly PermissionRoleOverview[]
	readonly roleNameMap: ReadonlyMap<string, string>
	readonly draft: StagingDraft
	readonly pendingCount?: number
	readonly recentEntities?: readonly EntitySelection[]
	readonly selection: EntitySelection | undefined
	readonly writable: boolean
	readonly refresh: number
	readonly initialTab?: 'roles' | 'subjects'
	onSelect(selection: EntitySelection): void
	onDraftChange(next: StagingDraft): void
	onSubjectPick(selection: PickedCandidate): void
}) {
	const locale = usePermissionLocale()
	const [sidebarTab, setSidebarTab] = useState<'roles' | 'subjects'>(initialTab)
	const [roleFilter, setRoleFilter] = useState('')
	const [roleView, setRoleView] = useState<'rank' | 'tree'>('rank')
	const [onlyModified, setOnlyModified] = useState(false)
	const [rankedCollapsed, setRankedCollapsed] = useState(false)
	const [functionalCollapsed, setFunctionalCollapsed] = useState(false)
	const [draggedKey, setDraggedKey] = useState<string | null>(null)
	const [dropTargetKey, setDropTargetKey] = useState<string | null>(null)
	const [createOpened, setCreateOpened] = useState(false)

	// Subjects tab state
	const [subjectDraft, setSubjectDraft] = useState('')
	const [subjectSearchInput, setSubjectSearchInput] = useState('')
	const [debouncedSubjectSearch, setDebouncedSubjectSearch] = useState('')
	const [subjectRoleFilter, setSubjectRoleFilter] = useState<string | null>(null)

	useEffect(() => {
		const trimmed = subjectSearchInput.trim()
		if (trimmed === '') {
			setDebouncedSubjectSearch('')
			return
		}
		const timer = setTimeout(() => setDebouncedSubjectSearch(trimmed), 200)
		return () => clearTimeout(timer)
	}, [subjectSearchInput])

	// Reset onlyModified if all staged changes are cleared
	useEffect(() => {
		if (pendingCount === 0 && onlyModified) setOnlyModified(false)
	}, [pendingCount, onlyModified])

	const roleNeedle = roleFilter.trim().toLowerCase()
	const activeSelectionKey = selection ? selectionKey(selection) : undefined

	const activeRoleCount = useMemo(() => roles.filter((r) => r.status !== 'removed').length, [roles])

	const dirtySubjectKeys = useMemo(() => collectDirtySubjectKeys(draft), [draft])
	const dirtyEntityCount = useMemo(
		() => roles.filter((r) => r.dirty).length + dirtySubjectKeys.length,
		[roles, dirtySubjectKeys],
	)

	const rankedRoles = useMemo(
		() =>
			roles
				.filter((r) => !r.isBase && r.rank !== null)
				.sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0) || compareNatural(a.name, b.name)),
		[roles],
	)
	const functionalRoles = useMemo(
		() =>
			roles
				.filter((r) => !r.isBase && r.rank === null)
				.sort((a, b) => compareNatural(a.name, b.name)),
		[roles],
	)
	const baseRole = useMemo(() => roles.find((r) => r.isBase), [roles])

	const matchesRoleFilter = (role: ProjectedRole) => {
		if (onlyModified && !role.dirty) return false
		if (!roleNeedle) return true
		return (
			role.name.toLowerCase().includes(roleNeedle) ||
			(role.description?.toLowerCase().includes(roleNeedle) ?? false)
		)
	}

	const treeRows = useMemo(() => {
		if (sidebarTab !== 'roles' || roleView !== 'tree') return []
		const sorted = rankedRoles.concat(functionalRoles)
		return buildRoleTreeRows(onlyModified ? sorted.filter((role) => role.dirty) : sorted)
	}, [sidebarTab, roleView, rankedRoles, functionalRoles, onlyModified])

	const visibleTree = roleNeedle ? treeRows.filter(({ role }) => matchesRoleFilter(role)) : treeRows
	const visibleRanked = rankedRoles.filter(matchesRoleFilter)
	const visibleFunctional = functionalRoles.filter(matchesRoleFilter)
	const visibleBase = baseRole && matchesRoleFilter(baseRole) ? baseRole : undefined

	const activeRankedForReorder = rankedRoles.filter((r) => r.status !== 'removed')

	function moveRankedRole(fromKey: string, toKey: string) {
		if (fromKey === toKey) return
		const list = activeRankedForReorder.map((r) => r.ref)
		const fromIndex = activeRankedForReorder.findIndex((r) => r.key === fromKey)
		const toIndex = activeRankedForReorder.findIndex((r) => r.key === toKey)
		if (fromIndex < 0 || toIndex < 0) return
		const reordered = list.slice()
		const [moved] = reordered.splice(fromIndex, 1)
		reordered.splice(toIndex, 0, moved!)
		onDraftChange(reorderRankedRoles(draft, baselineRoles, reordered))
	}

	function stepRankedRole(roleKey: string, delta: -1 | 1) {
		const index = activeRankedForReorder.findIndex((r) => r.key === roleKey)
		if (index < 0) return
		const nextIndex = index + delta
		if (nextIndex < 0 || nextIndex >= activeRankedForReorder.length) return
		moveRankedRole(roleKey, activeRankedForReorder[nextIndex]!.key)
	}

	function openSubject(event?: FormEvent) {
		event?.preventDefault()
		const key = subjectDraft.trim()
		if (!key) return
		onSelect({ kind: 'subject', subjectKey: key })
	}

	function handleCandidatePick(picked: PickedCandidate) {
		const { candidate } = picked
		if (candidate.kind !== 'subject') return
		onSubjectPick(picked)
		setSubjectDraft(candidate.subjectKey)
		onSelect({ kind: 'subject', subjectKey: candidate.subjectKey })
	}

	const roleFilterOptions = useMemo(
		() =>
			baselineRoles
				.filter((r) => !r.isBase)
				.sort((a, b) => (b.rank ?? -1) - (a.rank ?? -1) || compareNatural(a.name, b.name))
				.map((r) => ({
					value: String(r.roleId),
					label: r.rank !== null ? `${r.name} (R${r.rank})` : r.name,
				})),
		[baselineRoles],
	)

	function recentEntityLabel(entry: EntitySelection): string {
		if (entry.kind === 'subject') return entry.subjectKey
		return (
			roleNameMap.get(selectionKey(entry)) ??
			(entry.kind === 'role' ? m.role_number({ roleId: entry.roleId }, { locale }) : entry.ref)
		)
	}

	return (
		<Paper
			withBorder
			radius="sm"
			style={{
				width: 'clamp(228px, 22vw, 284px)',
				minWidth: 224,
				flexShrink: 0,
				display: 'flex',
				flexDirection: 'column',
				minHeight: 0,
				overflow: 'hidden',
			}}
		>
			{/* Sticky Top Controls */}
			<Stack
				gap={6}
				p="xs"
				style={{
					borderBottom: '1px solid var(--mantine-color-default-border)',
					flexShrink: 0,
				}}
			>
				<SegmentedControl
					fullWidth
					size="xs"
					value={sidebarTab}
					onChange={(val) => setSidebarTab(val === 'subjects' ? 'subjects' : 'roles')}
					data={[
						{ label: m.roles_tab({ activeRoleCount }, { locale }), value: 'roles' },
						{ label: m.subject({}, { locale }), value: 'subjects' },
					]}
				/>

				{sidebarTab === 'roles' ? (
					<>
						<TextInput
							size="xs"
							type="search"
							placeholder={m.search_roles({}, { locale })}
							leftSection={<IconSearch size={13} />}
							value={roleFilter}
							onChange={({ currentTarget }) => setRoleFilter(currentTarget.value)}
						/>
						<Group justify="space-between" align="center" wrap="nowrap" gap={4}>
							<SegmentedControl
								size="xs"
								value={roleView}
								onChange={(val) => setRoleView(val === 'tree' ? 'tree' : 'rank')}
								data={[
									{ label: m.sort_by_rank({}, { locale }), value: 'rank' },
									{ label: m.inheritance_tree({}, { locale }), value: 'tree' },
								]}
							/>
							{writable && (
								<CreateRolePopover
									opened={createOpened}
									onChange={setCreateOpened}
									roles={roles}
									onCreate={(input) => {
										const result = stageCreateRole(draft, input)
										onDraftChange(result.draft)
										onSelect({ kind: 'new-role', ref: result.ref })
										setCreateOpened(false)
									}}
								/>
							)}
						</Group>
					</>
				) : (
					<>
						<form onSubmit={openSubject}>
							<Group align="start" gap={4} wrap="nowrap">
								<CandidateInput
									size="xs"
									placeholder={m.search_or_find_subject({}, { locale })}
									required={false}
									value={subjectDraft}
									filter={{ kind: 'subject' }}
									onChange={setSubjectDraft}
									onPick={handleCandidatePick}
								/>
								<Button type="submit" size="xs" variant="light" disabled={!subjectDraft.trim()}>
									{m.open({}, { locale })}
								</Button>
							</Group>
						</form>
						<Group gap={4} wrap="nowrap">
							<TextInput
								size="xs"
								type="search"
								placeholder={m.filter_subjects({}, { locale })}
								leftSection={<IconSearch size={13} />}
								value={subjectSearchInput}
								onChange={({ currentTarget }) => setSubjectSearchInput(currentTarget.value)}
								style={{ flex: 1, minWidth: 0 }}
							/>
							<Select
								size="xs"
								placeholder={m.filter_by_role({}, { locale })}
								aria-label={m.filter_by_role({}, { locale })}
								clearable
								searchable
								w={118}
								data={roleFilterOptions}
								value={subjectRoleFilter}
								onChange={setSubjectRoleFilter}
							/>
						</Group>
					</>
				)}

				{/* Recent Entities Strip */}
				{recentEntities.length > 0 && (
					<Group
						gap={4}
						wrap="nowrap"
						align="center"
						style={{ overflowX: 'auto', scrollbarWidth: 'none' }}
					>
						<Text size="10px" c="dimmed" fw={600} style={{ flexShrink: 0 }}>
							{m.recent({}, { locale })}
						</Text>
						{recentEntities.slice(0, 5).map((entry) => {
							const key = selectionKey(entry)
							const isCurrent = activeSelectionKey === key
							const label = recentEntityLabel(entry)
							return (
								<Badge
									key={key}
									size="xs"
									variant={isCurrent ? 'filled' : 'light'}
									color={entry.kind === 'subject' ? 'cyan' : 'indigo'}
									style={{ textTransform: 'none', cursor: 'pointer', flexShrink: 0, maxWidth: 110 }}
									title={label}
									onClick={() => onSelect(entry)}
								>
									{label}
								</Badge>
							)
						})}
					</Group>
				)}

				{/* Modified Only Filter Pill */}
				{pendingCount > 0 && (
					<Group gap={6} align="center">
						<Badge
							size="xs"
							variant={onlyModified ? 'filled' : 'outline'}
							color="orange"
							style={{ textTransform: 'none', cursor: 'pointer' }}
							onClick={() => setOnlyModified((v) => !v)}
						>
							{m.modified_only({ count: dirtyEntityCount }, { locale })}
						</Badge>
						{onlyModified && (
							<Text size="10px" c="dimmed">
								{m.showing_staged_entities({}, { locale })}
							</Text>
						)}
					</Group>
				)}
			</Stack>

			{/* Scrollable Tab Body */}
			<ScrollArea style={{ flex: 1, minHeight: 0 }} p="xs">
				{sidebarTab === 'roles' ? (
					<Stack gap={6}>
						{visibleBase && (
							<>
								<BaseRolePinnedRow
									role={visibleBase}
									selected={activeSelectionKey === visibleBase.key}
									onSelect={() => onSelect(visibleBase.ref)}
								/>
								{(roleView === 'rank'
									? visibleRanked.length > 0 || visibleFunctional.length > 0
									: visibleTree.length > 0) && <Divider />}
							</>
						)}

						{roleView === 'rank' ? (
							<>
								{visibleRanked.length > 0 && (
									<Stack gap={3}>
										<Group justify="space-between" align="center" px={4} gap={4} wrap="nowrap">
											<UnstyledButton
												type="button"
												onClick={() => setRankedCollapsed((v) => !v)}
												style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
											>
												{rankedCollapsed ? (
													<IconChevronRight size={11} />
												) : (
													<IconChevronDown size={11} />
												)}
												<Text size="11px" c="dimmed" fw={600}>
													{m.ranked_role_count({ count: visibleRanked.length }, { locale })}
												</Text>
											</UnstyledButton>
											{!rankedCollapsed &&
												writable &&
												activeRankedForReorder.length > 1 &&
												!roleNeedle &&
												!onlyModified && (
													<Text size="10px" c="dimmed">
														{m.reorder_roles_help({}, { locale })}
													</Text>
												)}
										</Group>
										{!rankedCollapsed &&
											visibleRanked.map((role) => {
												const activeIdx = activeRankedForReorder.findIndex(
													(r) => r.key === role.key,
												)
												const canReorder =
													writable &&
													!roleNeedle &&
													!onlyModified &&
													role.status !== 'removed' &&
													activeRankedForReorder.length > 1
												return (
													<RoleRow
														key={role.key}
														role={role}
														selected={activeSelectionKey === role.key}
														canReorder={canReorder}
														canMoveUp={canReorder && activeIdx > 0}
														canMoveDown={
															canReorder &&
															activeIdx >= 0 &&
															activeIdx < activeRankedForReorder.length - 1
														}
														isDropTarget={dropTargetKey === role.key && draggedKey !== role.key}
														onSelect={() => onSelect(role.ref)}
														onMoveUp={() => stepRankedRole(role.key, -1)}
														onMoveDown={() => stepRankedRole(role.key, 1)}
														onDragStart={(e) => {
															if (!canReorder) return
															setDraggedKey(role.key)
															e.dataTransfer.effectAllowed = 'move'
															e.dataTransfer.setData('text/plain', role.key)
														}}
														onDragOver={(e) => {
															if (!canReorder || !draggedKey || draggedKey === role.key) return
															e.preventDefault()
															e.dataTransfer.dropEffect = 'move'
															setDropTargetKey(role.key)
														}}
														onDragLeave={() => {
															if (dropTargetKey === role.key) setDropTargetKey(null)
														}}
														onDrop={(e) => {
															e.preventDefault()
															const sourceKey = draggedKey ?? e.dataTransfer.getData('text/plain')
															setDraggedKey(null)
															setDropTargetKey(null)
															if (sourceKey) moveRankedRole(sourceKey, role.key)
														}}
														onDragEnd={() => {
															setDraggedKey(null)
															setDropTargetKey(null)
														}}
													/>
												)
											})}
									</Stack>
								)}

								{visibleFunctional.length > 0 && (
									<Stack gap={3}>
										<UnstyledButton
											type="button"
											px={4}
											onClick={() => setFunctionalCollapsed((v) => !v)}
											style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
										>
											{functionalCollapsed ? (
												<IconChevronRight size={11} />
											) : (
												<IconChevronDown size={11} />
											)}
											<Text size="11px" c="dimmed" fw={600}>
												{m.functional_role_count({ count: visibleFunctional.length }, { locale })}
											</Text>
										</UnstyledButton>
										{!functionalCollapsed &&
											visibleFunctional.map((role) => (
												<RoleRow
													key={role.key}
													role={role}
													selected={activeSelectionKey === role.key}
													onSelect={() => onSelect(role.ref)}
												/>
											))}
									</Stack>
								)}

								{visibleRanked.length === 0 && visibleFunctional.length === 0 && !visibleBase && (
									<Text size="xs" c="dimmed" px={4}>
										{onlyModified
											? m.no_modified_roles({}, { locale })
											: m.no_matching_roles({}, { locale })}
									</Text>
								)}
							</>
						) : (
							<Stack gap={3}>
								{visibleTree.length === 0 && !visibleBase && (
									<Text size="xs" c="dimmed" px={4}>
										{onlyModified
											? m.no_modified_roles({}, { locale })
											: m.no_matching_roles({}, { locale })}
									</Text>
								)}
								{visibleTree.map(({ role, depth, key }) => (
									<Box key={key} pl={depth * 14}>
										<RoleRow
											role={role}
											selected={activeSelectionKey === role.key}
											prefix={depth > 0 ? '└ ' : undefined}
											onSelect={() => onSelect(role.ref)}
										/>
									</Box>
								))}
							</Stack>
						)}
					</Stack>
				) : (
					<SubjectsTabList
						refresh={refresh}
						query={debouncedSubjectSearch}
						roleId={subjectRoleFilter ? Number(subjectRoleFilter) : undefined}
						onlyModified={onlyModified}
						dirtySubjectKeys={dirtySubjectKeys}
						roleNameMap={roleNameMap}
						draft={draft}
						selection={selection}
						onSelect={onSelect}
					/>
				)}
			</ScrollArea>
		</Paper>
	)
}
