import { m } from '#i18n'
import {
	ActionIcon,
	Badge,
	Box,
	Button,
	Checkbox,
	Divider,
	Group,
	MultiSelect,
	NumberInput,
	Paper,
	Popover,
	ScrollArea,
	SegmentedControl,
	Select,
	Stack,
	Text,
	TextInput,
	UnstyledButton,
} from '@mantine/core'
import { useEffect, useMemo, useState, type DragEvent, type FormEvent } from 'react'
import type { PermissionRoleOverview, PolicyRoleRef } from '../contracts.ts'
import { CandidateInput, type PickedCandidate } from './candidate-input.tsx'
import { usePermissionLocale, policySubjectsQuery } from './manager.scope.ts'
import {
	hasSubjectStagedChanges,
	reorderRankedRoles,
	roleRefKey,
	selectionKey,
	stageCreateRole,
	type EntitySelection,
	type ProjectedRole,
	type StagingDraft,
} from './staging.ts'
import {
	IconArrowDown,
	IconArrowUp,
	IconChevronDown,
	IconChevronRight,
	IconGrip,
	IconPlus,
	IconSearch,
	PageNavigation,
	PageStatus,
	usePageCursor,
} from './support.tsx'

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
	return [...set].sort()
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
				.sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0) || a.name.localeCompare(b.name)),
		[roles],
	)
	const functionalRoles = useMemo(
		() =>
			roles
				.filter((r) => !r.isBase && r.rank === null)
				.sort((a, b) => a.name.localeCompare(b.name)),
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
				.sort((a, b) => (b.rank ?? -1) - (a.rank ?? -1) || a.name.localeCompare(b.name))
				.map((r) => ({
					value: String(r.roleId),
					label: r.rank !== null ? `${r.name} (R${r.rank})` : r.name,
				})),
		[baselineRoles],
	)

	const treeRows = useMemo(
		() =>
			buildRoleTreeRows(
				roles.filter((r) => !r.isBase && (!onlyModified || r.dirty)),
				roleNeedle,
			),
		[roles, onlyModified, roleNeedle],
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
									: treeRows.length > 0) && <Divider />}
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
								{treeRows.length === 0 && !visibleBase && (
									<Text size="xs" c="dimmed" px={4}>
										{onlyModified
											? m.no_modified_roles({}, { locale })
											: m.no_matching_roles({}, { locale })}
									</Text>
								)}
								{treeRows.map(({ role, depth, key }) => (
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

function SubjectsTabList({
	refresh,
	query,
	roleId,
	onlyModified,
	dirtySubjectKeys,
	roleNameMap,
	draft,
	selection,
	onSelect,
}: {
	readonly refresh: number
	readonly query: string
	readonly roleId?: number
	readonly onlyModified: boolean
	readonly dirtySubjectKeys: readonly string[]
	readonly roleNameMap: ReadonlyMap<string, string>
	readonly draft: StagingDraft
	readonly selection: EntitySelection | undefined
	onSelect(selection: EntitySelection): void
}) {
	const locale = usePermissionLocale()
	const subjectPage = usePageCursor(`${query}:${roleId ?? ''}:${refresh}`)
	const subjectsQuery = policySubjectsQuery.useQuery({
		refresh,
		...(query ? { query } : {}),
		...(roleId !== undefined ? { roleId } : {}),
		...(subjectPage.cursor ? { cursor: subjectPage.cursor } : {}),
	})

	const items = useMemo(() => {
		const pageItems = subjectsQuery.data?.items ?? []
		if (!onlyModified) return pageItems
		const lower = query.toLowerCase()
		const byKey = new Map(pageItems.map((s) => [s.subjectKey, s]))
		const merged = pageItems.filter((s) => hasSubjectStagedChanges(draft, s.subjectKey))
		for (const dirtyKey of dirtySubjectKeys) {
			if (byKey.has(dirtyKey)) continue
			if (lower && !dirtyKey.toLowerCase().includes(lower)) continue
			merged.push({ subjectKey: dirtyKey, grantCount: 0, roleIds: [] })
		}
		return merged
	}, [subjectsQuery.data?.items, onlyModified, draft, dirtySubjectKeys, query])

	return (
		<Stack gap={4}>
			<PageStatus query={subjectsQuery} page={subjectPage} />
			{subjectsQuery.data && (
				<Stack gap={3}>
					{items.length === 0 ? (
						<Text size="xs" c="dimmed" px={4}>
							{onlyModified
								? m.no_modified_subjects({}, { locale })
								: query || roleId !== undefined
									? m.no_matching_subject_policies({}, { locale })
									: m.no_subject_policies({}, { locale })}
						</Text>
					) : (
						items.map((subject) => {
							const isSelected =
								selection?.kind === 'subject' && selection.subjectKey === subject.subjectKey
							const isDirty = hasSubjectStagedChanges(draft, subject.subjectKey)
							return (
								<UnstyledButton
									key={subject.subjectKey}
									type="button"
									onClick={() => onSelect({ kind: 'subject', subjectKey: subject.subjectKey })}
									style={{
										padding: '6px 8px',
										borderRadius: 'var(--mantine-radius-sm)',
										background: isSelected ? 'var(--mantine-color-blue-light)' : 'transparent',
										border: isSelected
											? '1px solid var(--mantine-color-blue-outline)'
											: '1px solid transparent',
									}}
								>
									<Stack gap={3}>
										<Group justify="space-between" gap={4} wrap="nowrap">
											<Group gap={5} wrap="nowrap" style={{ minWidth: 0 }}>
												{isDirty && (
													<Box
														w={6}
														h={6}
														style={{
															borderRadius: '50%',
															background: 'var(--mantine-color-orange-6)',
															flexShrink: 0,
														}}
														title={m.has_unsaved_changes({}, { locale })}
													/>
												)}
												<Text size="xs" fw={isSelected ? 600 : 500} truncate>
													{subject.subjectKey}
												</Text>
											</Group>
											{subject.grantCount > 0 && (
												<Badge size="xs" variant="light" color="gray">
													{subject.grantCount}
													{' ' + m.rule_count_suffix({}, { locale })}
												</Badge>
											)}
										</Group>
										{subject.roleIds.length > 0 && (
											<Group gap={4} wrap="wrap">
												{subject.roleIds.slice(0, 4).map((rid) => (
													<Badge
														key={rid}
														size="xs"
														variant="outline"
														color="indigo"
														style={{ textTransform: 'none' }}
													>
														{roleNameMap.get(`role:${rid}`) ??
															m.referenced_role_number({ rid }, { locale })}
													</Badge>
												))}
												{subject.roleIds.length > 4 && (
													<Text size="10px" c="dimmed">
														+{subject.roleIds.length - 4}
													</Text>
												)}
											</Group>
										)}
									</Stack>
								</UnstyledButton>
							)
						})
					)}
					{!onlyModified && (
						<PageNavigation
							page={subjectPage}
							next={subjectsQuery.data.nextCursor}
							busy={subjectsQuery.isFetching}
						/>
					)}
				</Stack>
			)}
		</Stack>
	)
}

function BaseRolePinnedRow({
	role,
	selected,
	onSelect,
}: {
	readonly role: ProjectedRole
	readonly selected: boolean
	onSelect(): void
}) {
	const locale = usePermissionLocale()
	return (
		<UnstyledButton
			type="button"
			onClick={onSelect}
			style={{
				width: '100%',
				padding: '6px 8px',
				borderRadius: 'var(--mantine-radius-sm)',
				background: selected
					? 'var(--mantine-color-blue-light)'
					: 'var(--mantine-color-default-hover)',
				border: selected
					? '1px solid var(--mantine-color-blue-outline)'
					: '1px solid var(--mantine-color-default-border)',
				textAlign: 'left',
			}}
		>
			<Group justify="space-between" gap={6} wrap="nowrap">
				<Group gap={5} wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
					{role.dirty && (
						<Box
							w={6}
							h={6}
							style={{
								borderRadius: '50%',
								background: 'var(--mantine-color-orange-6)',
								flexShrink: 0,
							}}
							title={m.has_unsaved_changes({}, { locale })}
						/>
					)}
					<Text size="xs" fw={selected ? 700 : 600} truncate>
						{role.name}
					</Text>
					<Badge
						size="xs"
						variant="outline"
						color="gray"
						style={{ textTransform: 'none', flexShrink: 0 }}
					>
						{m.default_baseline({}, { locale })}
					</Badge>
				</Group>
				<Text size="11px" c="dimmed" style={{ flexShrink: 0 }}>
					{role.grantCount}
					{' ' + m.rule_count_suffix({}, { locale })}
				</Text>
			</Group>
		</UnstyledButton>
	)
}

function RoleRow({
	role,
	selected,
	prefix,
	canReorder,
	canMoveUp,
	canMoveDown,
	isDropTarget,
	onSelect,
	onMoveUp,
	onMoveDown,
	onDragStart,
	onDragOver,
	onDragLeave,
	onDrop,
	onDragEnd,
}: {
	readonly role: ProjectedRole
	readonly selected: boolean
	readonly prefix?: string
	readonly canReorder?: boolean
	readonly canMoveUp?: boolean
	readonly canMoveDown?: boolean
	readonly isDropTarget?: boolean
	onSelect(): void
	onMoveUp?(): void
	onMoveDown?(): void
	onDragStart?(e: DragEvent): void
	onDragOver?(e: DragEvent): void
	onDragLeave?(): void
	onDrop?(e: DragEvent): void
	onDragEnd?(): void
}) {
	const locale = usePermissionLocale()
	const removed = role.status === 'removed'
	return (
		<Box
			draggable={canReorder}
			onDragStart={onDragStart}
			onDragOver={onDragOver}
			onDragLeave={onDragLeave}
			onDrop={onDrop}
			onDragEnd={onDragEnd}
			style={{
				borderRadius: 'var(--mantine-radius-sm)',
				background: selected ? 'var(--mantine-color-blue-light)' : 'transparent',
				border: isDropTarget
					? '1px dashed var(--mantine-color-blue-filled)'
					: selected
						? '1px solid var(--mantine-color-blue-outline)'
						: '1px solid transparent',
				opacity: removed ? 0.55 : 1,
				padding: '5px 6px',
			}}
		>
			<Group justify="space-between" gap={4} wrap="nowrap">
				<UnstyledButton
					type="button"
					onClick={onSelect}
					style={{ flex: 1, minWidth: 0, textAlign: 'left' }}
				>
					<Group gap={5} wrap="nowrap" style={{ minWidth: 0 }}>
						{canReorder && (
							<Box
								c="dimmed"
								style={{ cursor: 'grab' }}
								title={m.drag_to_reorder_rank({}, { locale })}
							>
								<IconGrip size={12} />
							</Box>
						)}
						{role.dirty && (
							<Box
								w={6}
								h={6}
								style={{
									borderRadius: '50%',
									background:
										role.status === 'added'
											? 'var(--mantine-color-green-6)'
											: role.status === 'removed'
												? 'var(--mantine-color-red-6)'
												: 'var(--mantine-color-orange-6)',
									flexShrink: 0,
								}}
								title={m.has_unsaved_changes({}, { locale })}
							/>
						)}
						<Stack gap={1} style={{ minWidth: 0, flex: 1 }}>
							<Group gap={4} wrap="nowrap">
								<Text
									size="xs"
									fw={selected ? 600 : 500}
									td={removed ? 'line-through' : undefined}
									truncate
								>
									{prefix}
									{role.name}
								</Text>
								{role.status === 'added' && (
									<Badge size="xs" color="green" variant="light">
										{m.new_role_badge({}, { locale })}
									</Badge>
								)}
								{removed && (
									<Badge size="xs" color="red" variant="light">
										{m.pending_delete({}, { locale })}
									</Badge>
								)}
							</Group>
							<Text size="11px" c="dimmed" truncate>
								{role.grantCount}
								{' ' + m.rule_count_suffix({}, { locale })}
								{!role.isBase
									? ' ' + m.role_member_count({ memberCount: role.memberCount }, { locale })
									: ' ' + m.role_everyone_membership({}, { locale })}
							</Text>
						</Stack>
					</Group>
				</UnstyledButton>

				<Group gap={2} wrap="nowrap" style={{ flexShrink: 0 }}>
					<Badge
						size="xs"
						variant={role.isBase ? 'outline' : 'light'}
						color={role.isBase ? 'gray' : role.rank !== null ? 'indigo' : 'teal'}
						style={{ textTransform: 'none' }}
					>
						{role.isBase
							? m.base({}, { locale })
							: role.rank !== null
								? `R${role.rank}`
								: m.functional({}, { locale })}
					</Badge>
					{canReorder && (
						<Group gap={0} wrap="nowrap">
							<ActionIcon
								size={18}
								variant="subtle"
								color="gray"
								disabled={!canMoveUp}
								title={m.move_role_up_title({}, { locale })}
								aria-label={m.move_role_up({ name: role.name }, { locale })}
								onClick={(e) => {
									e.stopPropagation()
									onMoveUp?.()
								}}
							>
								<IconArrowUp size={11} />
							</ActionIcon>
							<ActionIcon
								size={18}
								variant="subtle"
								color="gray"
								disabled={!canMoveDown}
								title={m.move_role_down_title({}, { locale })}
								aria-label={m.move_role_down({ name: role.name }, { locale })}
								onClick={(e) => {
									e.stopPropagation()
									onMoveDown?.()
								}}
							>
								<IconArrowDown size={11} />
							</ActionIcon>
						</Group>
					)}
				</Group>
			</Group>
		</Box>
	)
}

function CreateRolePopover({
	opened,
	onChange,
	roles,
	onCreate,
}: {
	readonly opened: boolean
	onChange(opened: boolean): void
	readonly roles: readonly ProjectedRole[]
	onCreate(input: {
		readonly name: string
		readonly rank: number | null
		readonly description: string | null
		readonly parents: readonly PolicyRoleRef[]
	}): void
}) {
	const locale = usePermissionLocale()
	const [name, setName] = useState('')
	const [noRank, setNoRank] = useState(false)
	const [rank, setRank] = useState<number | string>(10)
	const [description, setDescription] = useState('')
	const [parentKeys, setParentKeys] = useState<string[]>([])

	const parentChoices = roles
		.filter((r) => !r.isBase && r.status !== 'removed')
		.map((r) => ({ value: r.key, label: r.rank !== null ? `${r.name} (R${r.rank})` : r.name }))

	function submit(event: FormEvent) {
		event.preventDefault()
		const trimmed = name.trim()
		if (!trimmed) return
		const parsedRank =
			noRank || typeof rank !== 'number' || !Number.isSafeInteger(rank) || rank < 0 ? null : rank
		const parents: PolicyRoleRef[] = parentKeys
			.map((k) => roles.find((r) => r.key === k)?.ref)
			.filter((ref): ref is PolicyRoleRef => ref !== undefined)
		onCreate({
			name: trimmed,
			rank: parsedRank,
			description: description.trim() || null,
			parents,
		})
		setName('')
		setNoRank(false)
		setRank(10)
		setDescription('')
		setParentKeys([])
	}

	return (
		<Popover
			opened={opened}
			onChange={onChange}
			position="bottom-end"
			withArrow
			shadow="md"
			width={300}
		>
			<Popover.Target>
				<ActionIcon
					size="sm"
					variant="light"
					color="blue"
					title={m.new_role({}, { locale })}
					aria-label={m.new_role({}, { locale })}
					onClick={() => onChange(!opened)}
				>
					<IconPlus size={14} />
				</ActionIcon>
			</Popover.Target>
			<Popover.Dropdown>
				<form onSubmit={submit}>
					<Stack gap="xs">
						<Text size="xs" fw={600}>
							{m.create_draft_role({}, { locale })}
						</Text>
						<TextInput
							size="xs"
							label={m.role_name({}, { locale })}
							placeholder={m.role_name_example({}, { locale })}
							value={name}
							onChange={({ currentTarget }) => setName(currentTarget.value)}
							required
						/>
						<Group align="end" gap="xs" wrap="nowrap">
							<NumberInput
								size="xs"
								label={m.role_rank({}, { locale })}
								min={0}
								allowDecimal={false}
								disabled={noRank}
								value={rank}
								onChange={setRank}
								style={{ flex: 1 }}
							/>
							<Checkbox
								size="xs"
								mb={6}
								label={m.unranked({}, { locale })}
								checked={noRank}
								onChange={({ currentTarget }) => setNoRank(currentTarget.checked)}
							/>
						</Group>
						<TextInput
							size="xs"
							label={m.optional_note({}, { locale })}
							value={description}
							onChange={({ currentTarget }) => setDescription(currentTarget.value)}
						/>
						{parentChoices.length > 0 && (
							<MultiSelect
								size="xs"
								label={m.optional_parent_roles({}, { locale })}
								placeholder={m.select_parent_roles({}, { locale })}
								data={parentChoices}
								value={parentKeys}
								onChange={setParentKeys}
								searchable
								limit={50}
								comboboxProps={{ withinPortal: false }}
							/>
						)}
						<Group justify="flex-end" gap="xs" mt={4}>
							<Button size="compact-xs" variant="default" onClick={() => onChange(false)}>
								{m.cancel({}, { locale })}
							</Button>
							<Button type="submit" size="compact-xs" disabled={!name.trim()}>
								{m.create({}, { locale })}
							</Button>
						</Group>
					</Stack>
				</form>
			</Popover.Dropdown>
		</Popover>
	)
}

interface RoleTreeRow {
	readonly key: string
	readonly role: ProjectedRole
	readonly depth: number
}

function buildRoleTreeRows(
	roles: readonly ProjectedRole[],
	needle: string,
): readonly RoleTreeRow[] {
	const byKey = new Map<string, ProjectedRole>()
	const childrenMap = new Map<string, ProjectedRole[]>()
	for (const role of roles) {
		byKey.set(role.key, role)
	}
	for (const role of roles) {
		for (const parent of role.parents) {
			const pk = roleRefKey(parent)
			if (!byKey.has(pk)) continue
			let list = childrenMap.get(pk)
			if (!list) {
				list = []
				childrenMap.set(pk, list)
			}
			list.push(role)
		}
	}
	const sortRoles = (list: ProjectedRole[]) =>
		list.sort((a, b) => (b.rank ?? -1) - (a.rank ?? -1) || a.name.localeCompare(b.name))

	const roots = sortRoles(roles.filter((r) => r.parents.every((p) => !byKey.has(roleRefKey(p)))))
	const rows: RoleTreeRow[] = []
	const visit = (role: ProjectedRole, depth: number, path: Set<string>, pathKey: string) => {
		const matches =
			!needle ||
			role.name.toLowerCase().includes(needle) ||
			(role.description?.toLowerCase().includes(needle) ?? false)
		const rowKey = `${pathKey}/${role.key}`
		if (matches) {
			rows.push({ key: rowKey, role, depth })
		}
		const children = sortRoles([...(childrenMap.get(role.key) ?? [])])
		for (const child of children) {
			if (path.has(child.key)) continue
			const nextPath = new Set([...path, child.key])
			visit(child, depth + 1, nextPath, rowKey)
		}
	}

	for (const root of roots) {
		visit(root, 0, new Set([root.key]), '')
	}
	return rows
}
