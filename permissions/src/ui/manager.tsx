import { resolveLocale } from '#i18n'
import { m } from '#i18n/messages'
import {
	ActionIcon,
	Alert,
	Badge,
	Box,
	Button,
	Divider,
	Group,
	Paper,
	Popover,
	ScrollArea,
	SegmentedControl,
	Stack,
	Text,
	Title,
	UnstyledButton,
} from '@mantine/core'
import { WorkbenchMantineProvider } from '@pluxel/workbench/mantine'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
	BASE_ROLE_ID,
	type PermissionCatalogAction,
	type PermissionRoleOverview,
	type PermissionScope,
	type PermissionScopeSelectorDto,
} from '../contracts.ts'
import { useLocalizedCandidate, type PickedCandidate } from './candidate-input.tsx'
import { EntityEditor } from './entity-editor.tsx'
import { ExplainDrawer } from './explain-drawer.tsx'
import { MaintenanceDrawer } from './maintenance-drawer.tsx'
import {
	accessQuery,
	allActionsQuery,
	managerScope,
	workspaceOverviewQuery,
} from './manager.scope.ts'
import { MatrixView } from './matrix-view.tsx'
import type { RecentContextPreset } from './scope-input.tsx'
import { EntitySidebar } from './sidebar.tsx'
import {
	applyDraftToRoles,
	buildRoleNameMap,
	compileStagedChanges,
	countStagedChanges,
	createEmptyDraft,
	describeStagedChanges,
	normalizeSelector,
	selectionKey,
	selectorKey,
	type EntitySelection,
	type StagedDiffItem,
	type StagingDraft,
} from './staging.ts'
import {
	compareNatural,
	comparePermissionPattern,
	errorMessage,
	IconChevronDown,
	IconChevronRight,
	IconFlask,
	IconRefresh,
	IconTools,
	IconUndo,
	PageStatus,
	scopeLabelMap,
	scopeText,
} from './support.tsx'

const EMPTY_ROLES: readonly PermissionRoleOverview[] = []
const EMPTY_SCOPES: readonly PermissionScope[] = []
const EMPTY_ACTIONS: readonly PermissionCatalogAction[] = []
const MAX_RECENT_ENTITIES = 5
const MAX_RECENT_CONTEXTS = 5

function PermissionsManager() {
	const { api, host } = managerScope.useWorkbench()
	const access = accessQuery.useQuery()
	const writable = access.data?.writable === true
	const requestedLocale = host.locale || undefined
	const locale = resolveLocale(requestedLocale)

	const [refresh, setRefresh] = useState(0)
	const [viewMode, setViewMode] = useState<'editor' | 'matrix'>('editor')
	const [draft, setDraft] = useState<StagingDraft>(createEmptyDraft)
	const [selection, setSelection] = useState<EntitySelection>()
	const [subjectPicks, setSubjectPicks] = useState<ReadonlyMap<string, PickedCandidate>>(
		() => new Map(),
	)
	const [recentEntities, setRecentEntities] = useState<readonly EntitySelection[]>([])
	const [recentContexts, setRecentContexts] = useState<readonly RecentContextPreset[]>([])

	// Context drawers & diff popover
	const [explainOpen, setExplainOpen] = useState(false)
	const [explainSubject, setExplainSubject] = useState<string>()
	const [maintenanceOpen, setMaintenanceOpen] = useState(false)
	const [diffOpen, setDiffOpen] = useState(false)
	const [collapsedDiffGroups, setCollapsedDiffGroups] = useState<ReadonlySet<string>>(new Set())

	// Save state
	const [saving, setSaving] = useState(false)
	const [saveError, setSaveError] = useState<{
		readonly message: string
		readonly conflict?: boolean
	}>()
	const [saveNotice, setSaveNotice] = useState<string>()

	const overviewQuery = workspaceOverviewQuery.useQuery({ refresh, locale: requestedLocale })
	const actionsQuery = allActionsQuery.useQuery({ refresh, locale: requestedLocale })

	const overview = overviewQuery.data
	const baselineRoles = overview?.roles ?? EMPTY_ROLES
	const scopes = overview?.scopes ?? EMPTY_SCOPES
	const actions = actionsQuery.data?.items ?? EMPTY_ACTIONS
	const policyRevision = overview?.status.policyRevision ?? 0

	const projectedRoles = useMemo(
		() => applyDraftToRoles(baselineRoles, draft),
		[baselineRoles, draft],
	)
	const roleNameMap = useMemo(() => buildRoleNameMap(baselineRoles, draft), [baselineRoles, draft])
	const pendingCount = useMemo(() => countStagedChanges(draft), [draft])
	const [draftRevision, setDraftRevision] = useState<number>()
	const diffItems = useMemo(
		() =>
			pendingCount > 0 ? describeStagedChanges(draft, roleNameMap, locale, baselineRoles) : [],
		[draft, roleNameMap, pendingCount, locale, baselineRoles],
	)
	const groupedDiffs = useMemo(() => {
		const categoryOrder: Record<StagedDiffItem['category'], number> = {
			role: 0,
			parents: 1,
			grant: 2,
			membership: 3,
		}
		const groups = new Map<string, StagedDiffItem[]>()
		for (const item of diffItems) {
			let list = groups.get(item.targetLabel)
			if (!list) {
				list = []
				groups.set(item.targetLabel, list)
			}
			list.push(item)
		}
		return [...groups.entries()]
			.sort(([a], [b]) => compareNatural(a, b))
			.map(([targetLabel, items]) => {
				const sorted = [...items].sort(
					(a, b) =>
						categoryOrder[a.category] - categoryOrder[b.category] ||
						compareNatural(a.sortPlugin ?? '', b.sortPlugin ?? '') ||
						comparePermissionPattern(a.sortPattern ?? '', b.sortPattern ?? '') ||
						compareNatural(a.summary, b.summary),
				)
				return [targetLabel, sorted] as const
			})
	}, [diffItems])

	// Default selection to highest ranked role or base role once overview loads
	const activeSelection: EntitySelection | undefined = useMemo(() => {
		if (selection) return selection
		if (projectedRoles.length === 0) return undefined
		const topRanked = projectedRoles
			.filter((r) => !r.isBase && r.rank !== null)
			.sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0))[0]
		const fallback = topRanked ?? projectedRoles.find((r) => r.isBase) ?? projectedRoles[0]
		return fallback?.ref
	}, [selection, projectedRoles])
	const subjectCandidate = useLocalizedCandidate(
		activeSelection?.kind === 'subject' ? subjectPicks.get(activeSelection.subjectKey) : undefined,
	)
	const subjectLabels =
		subjectCandidate?.kind === 'subject'
			? { [subjectCandidate.subjectKey]: subjectCandidate.label }
			: {}

	const selectEntity = useCallback((next: EntitySelection) => {
		setSelection(next)
		const nextKey = selectionKey(next)
		setRecentEntities((prev) =>
			[next, ...prev.filter((item) => selectionKey(item) !== nextKey)].slice(
				0,
				MAX_RECENT_ENTITIES,
			),
		)
	}, [])

	const scopeMap = useMemo(() => scopeLabelMap(scopes), [scopes])

	const handleUseContext = useCallback(
		(selector: PermissionScopeSelectorDto, label: string) => {
			const normalized = normalizeSelector(selector)
			if (normalized.length === 0) return
			const key = selectorKey(normalized)
			const cleanLabel = label.trim() || scopeText(normalized, scopeMap, locale)
			setRecentContexts((prev) =>
				[
					{ label: cleanLabel, selector: normalized },
					...prev.filter((item) => selectorKey(item.selector) !== key),
				].slice(0, MAX_RECENT_CONTEXTS),
			)
		},
		[scopeMap, locale],
	)

	// Sync Workbench document dirty indicator and localized tab title
	useEffect(() => {
		host.document?.setDirty(pendingCount > 0)
		return () => host.document?.setDirty(false)
	}, [host.document, pendingCount])

	useEffect(() => {
		host.document?.setTitle({ title: m.permissions({}, { locale }) })
	}, [host.document, locale])

	const triggerRefresh = () => setRefresh((value) => value + 1)

	const changeDraft = useCallback(
		(next: StagingDraft) => {
			setDraftRevision((current) =>
				countStagedChanges(next) === 0 ? undefined : (current ?? policyRevision),
			)
			setDraft(next)
		},
		[policyRevision],
	)

	function toggleDiffGroup(targetLabel: string) {
		setCollapsedDiffGroups((prev) => {
			const next = new Set(prev)
			if (next.has(targetLabel)) next.delete(targetLabel)
			else next.add(targetLabel)
			return next
		})
	}

	function undoEntityChanges(items: readonly StagedDiffItem[]) {
		changeDraft(items.reduce((acc, item) => item.undo(acc), draft))
	}

	async function handleSave() {
		if (!overview || saving) return
		const changes = compileStagedChanges(draft, baselineRoles)
		if (changes.length === 0) {
			changeDraft(createEmptyDraft())
			return
		}
		setSaving(true)
		setSaveError(undefined)
		setSaveNotice(undefined)
		try {
			const result = await api.applyChangesDto({
				expectedRevision: draftRevision ?? overview.status.policyRevision,
				changes,
			})
			if (result.ok) {
				const createdRoles = result.value.createdRoles
				const deletedSet = new Set(draft.deletedRoleIds)
				if (activeSelection?.kind === 'new-role' && createdRoles?.[activeSelection.ref]) {
					setSelection({ kind: 'role', roleId: createdRoles[activeSelection.ref]! })
				} else if (activeSelection?.kind === 'role' && deletedSet.has(activeSelection.roleId)) {
					setSelection({ kind: 'role', roleId: BASE_ROLE_ID })
				}
				setRecentEntities((prev) => {
					const mapped: EntitySelection[] = []
					const seen = new Set<string>()
					for (const entry of prev) {
						let resolved: EntitySelection | undefined = entry
						if (entry.kind === 'new-role') {
							const createdId = createdRoles?.[entry.ref]
							resolved = createdId ? { kind: 'role', roleId: createdId } : undefined
						} else if (entry.kind === 'role' && deletedSet.has(entry.roleId)) {
							resolved = undefined
						}
						if (!resolved) continue
						const k = selectionKey(resolved)
						if (seen.has(k)) continue
						seen.add(k)
						mapped.push(resolved)
					}
					return mapped
				})
				changeDraft(createEmptyDraft())
				setDiffOpen(false)
				setCollapsedDiffGroups(new Set())
				const message = m.changes_saved(
					{ length: changes.length, policyRevision: result.value.policyRevision },
					{ locale },
				)
				setSaveNotice(message)
				host.notify?.({ tone: 'success', message })
				triggerRefresh()
				return
			}
			const failure = result.error
			switch (failure.code) {
				case 'revision_conflict':
					setSaveError({
						conflict: true,
						message: m.revision_conflict({ currentRevision: failure.currentRevision }, { locale }),
					})
					break
				case 'invalid_policy':
					setSaveError({
						message: m.policy_validation_failed(
							{ field: failure.field, message: failure.message },
							{ locale },
						),
					})
					break
				case 'commit_unknown':
					setSaveError({
						conflict: true,
						message: m.save_result_unknown({}, { locale }),
					})
					break
				case 'forbidden':
					setSaveError({ message: m.session_read_only({}, { locale }) })
					break
			}
		} catch (caught) {
			setSaveError({
				conflict: true,
				message: m.error_draft_kept({ value1: errorMessage(caught, locale) }, { locale }),
			})
		} finally {
			setSaving(false)
		}
	}

	function discardAll() {
		changeDraft(createEmptyDraft())
		setDiffOpen(false)
		setCollapsedDiffGroups(new Set())
		setSaveError(undefined)
		setRecentEntities((prev) => prev.filter((item) => item.kind !== 'new-role'))
		if (selection?.kind === 'new-role') {
			setSelection({ kind: 'role', roleId: BASE_ROLE_ID })
		}
	}

	return (
		<WorkbenchMantineProvider colorScheme={host.colorScheme}>
			<Stack p="sm" gap="xs" h="100%" style={{ minHeight: 0 }}>
				{/* Top Bar */}
				<Group
					justify="space-between"
					align="center"
					wrap="wrap"
					gap="xs"
					style={{ flexShrink: 0 }}
				>
					<Group gap="xs" align="center" wrap="wrap">
						<Title order={4}>{m.permissions({}, { locale })}</Title>
						{overview && (
							<>
								<Badge size="sm" variant="light" color="gray">
									v{overview.status.policyRevision}
								</Badge>
								<Badge
									size="sm"
									variant="light"
									color={overview.status.enforce ? 'green' : 'yellow'}
								>
									{overview.status.enforce
										? m.enforcing({}, { locale })
										: m.preview_mode({}, { locale })}
								</Badge>
							</>
						)}
						{access.data && !writable && (
							<Badge size="sm" variant="outline" color="gray">
								{m.session_read_only({}, { locale })}
							</Badge>
						)}
					</Group>

					<Group gap="xs" align="center" wrap="wrap">
						{access.data && (
							<SegmentedControl
								size="xs"
								value={viewMode}
								onChange={(val) => setViewMode(val === 'matrix' ? 'matrix' : 'editor')}
								data={[
									{ label: m.editor({}, { locale }), value: 'editor' },
									{ label: m.role_matrix({}, { locale }), value: 'matrix' },
								]}
							/>
						)}

						{/* Staging Controls */}
						{writable && pendingCount > 0 && (
							<Group gap={6} wrap="nowrap">
								<Popover
									opened={diffOpen}
									onChange={setDiffOpen}
									position="bottom-end"
									withArrow
									shadow="md"
									width={420}
								>
									<Popover.Target>
										<Button
											size="xs"
											variant="light"
											color="orange"
											onClick={() => setDiffOpen((v) => !v)}
										>
											{pendingCount}
											{' ' + m.unsaved_changes_suffix({}, { locale })}
										</Button>
									</Popover.Target>
									<Popover.Dropdown>
										<Stack gap="xs">
											<Group justify="space-between" align="center">
												<Text size="xs" fw={700}>
													{m.staged_change_preview(
														{ changes: pendingCount, entities: groupedDiffs.length },
														{ locale },
													)}
												</Text>
												<Button size="compact-xs" variant="subtle" color="red" onClick={discardAll}>
													{m.discard_all({}, { locale })}
												</Button>
											</Group>
											<Divider />
											<ScrollArea.Autosize mah={320}>
												<Stack gap={6}>
													{groupedDiffs.map(([targetLabel, items]) => {
														const collapsed = collapsedDiffGroups.has(targetLabel)
														return (
															<Paper key={targetLabel} withBorder p={6} radius="xs">
																<Stack gap={4}>
																	<Group
																		justify="space-between"
																		align="center"
																		gap={4}
																		wrap="nowrap"
																	>
																		<UnstyledButton
																			type="button"
																			onClick={() => toggleDiffGroup(targetLabel)}
																			style={{ flex: 1, minWidth: 0 }}
																		>
																			<Group gap={4} wrap="nowrap">
																				{collapsed ? (
																					<IconChevronRight size={12} />
																				) : (
																					<IconChevronDown size={12} />
																				)}
																				<Text size="xs" fw={700} truncate>
																					{targetLabel}
																				</Text>
																				<Badge size="xs" variant="light" color="orange">
																					{items.length}
																				</Badge>
																			</Group>
																		</UnstyledButton>
																		<Button
																			size="compact-xs"
																			variant="subtle"
																			color="gray"
																			onClick={() => undoEntityChanges(items)}
																		>
																			{m.undo_entity_changes({}, { locale })}
																		</Button>
																	</Group>
																	{!collapsed && (
																		<Stack gap={4} pl={14}>
																			{items.map((item) => (
																				<Group
																					key={item.id}
																					justify="space-between"
																					align="start"
																					gap="xs"
																					wrap="nowrap"
																				>
																					<Group
																						gap={5}
																						align="start"
																						wrap="nowrap"
																						style={{ minWidth: 0, flex: 1 }}
																					>
																						<Badge
																							size="xs"
																							variant="light"
																							color={
																								item.kind === 'add'
																									? 'green'
																									: item.kind === 'remove'
																										? 'red'
																										: 'orange'
																							}
																							style={{ flexShrink: 0 }}
																						>
																							{item.kind === 'add'
																								? m.added({}, { locale })
																								: item.kind === 'remove'
																									? m.delete({}, { locale })
																									: m.edit({}, { locale })}
																						</Badge>
																						{item.sortPlugin && (
																							<Badge
																								size="xs"
																								variant="light"
																								color="gray"
																								style={{ textTransform: 'none', flexShrink: 0 }}
																							>
																								{item.sortPlugin}
																							</Badge>
																						)}
																						<Text size="xs" c="dimmed" style={{ minWidth: 0 }}>
																							{item.summary}
																						</Text>
																					</Group>
																					<ActionIcon
																						size="xs"
																						variant="subtle"
																						color="gray"
																						title={m.undo_change({}, { locale })}
																						aria-label={m.undo_summary(
																							{ summary: item.summary },
																							{ locale },
																						)}
																						onClick={() => changeDraft(item.undo(draft))}
																					>
																						<IconUndo size={12} />
																					</ActionIcon>
																				</Group>
																			))}
																		</Stack>
																	)}
																</Stack>
															</Paper>
														)
													})}
												</Stack>
											</ScrollArea.Autosize>
										</Stack>
									</Popover.Dropdown>
								</Popover>

								<Button
									size="xs"
									color="blue"
									loading={saving}
									disabled={!overview}
									onClick={() => void handleSave()}
								>
									{m.save_changes({}, { locale })}
								</Button>
							</Group>
						)}

						{access.data && (
							<>
								<Button
									size="xs"
									variant="default"
									leftSection={<IconFlask size={13} />}
									onClick={() => {
										setExplainSubject(
											activeSelection?.kind === 'subject' ? activeSelection.subjectKey : undefined,
										)
										setExplainOpen(true)
									}}
								>
									{m.simulate({}, { locale })}
								</Button>
								<Button
									size="xs"
									variant="default"
									leftSection={<IconTools size={13} />}
									onClick={() => setMaintenanceOpen(true)}
								>
									{m.scope_maintenance({}, { locale })}
								</Button>
								<Button
									size="xs"
									variant="default"
									leftSection={<IconRefresh size={13} />}
									onClick={() => {
										triggerRefresh()
										void access.refetch().catch(() => undefined)
									}}
								>
									{m.refresh({}, { locale })}
								</Button>
							</>
						)}
					</Group>
				</Group>

				{/* Status & Save Feedback Alerts */}
				<PageStatus query={access} />
				{saveError && (
					<Alert
						color="red"
						role="alert"
						withCloseButton
						onClose={() => setSaveError(undefined)}
						py={6}
					>
						<Group justify="space-between" align="center" gap="xs" wrap="wrap">
							<Text size="xs">{saveError.message}</Text>
							{saveError.conflict && (
								<Button
									size="compact-xs"
									variant="light"
									color="red"
									onClick={() => {
										setSaveError(undefined)
										triggerRefresh()
									}}
								>
									{m.refresh_baseline({}, { locale })}
								</Button>
							)}
						</Group>
					</Alert>
				)}
				{saveNotice && !saveError && (
					<Alert
						color="green"
						role="status"
						withCloseButton
						onClose={() => setSaveNotice(undefined)}
						py={6}
					>
						<Text size="xs">{saveNotice}</Text>
					</Alert>
				)}

				{access.data && (
					<>
						<PageStatus query={overviewQuery} />
						<PageStatus query={actionsQuery} />

						{/* Main Workspace */}
						{viewMode === 'editor' ? (
							<Box
								style={{
									display: 'flex',
									gap: 'var(--mantine-spacing-xs)',
									flex: 1,
									minHeight: 0,
									overflow: 'hidden',
								}}
							>
								<EntitySidebar
									roles={projectedRoles}
									baselineRoles={baselineRoles}
									roleNameMap={roleNameMap}
									draft={draft}
									pendingCount={pendingCount}
									recentEntities={recentEntities}
									selection={activeSelection}
									writable={writable}
									refresh={refresh}
									onSelect={(next) => {
										selectEntity(next)
										setViewMode('editor')
									}}
									onDraftChange={changeDraft}
									onSubjectPick={(picked) => {
										const { candidate } = picked
										if (candidate.kind === 'subject')
											setSubjectPicks((previous) =>
												new Map(previous).set(candidate.subjectKey, picked),
											)
									}}
								/>

								{activeSelection ? (
									<EntityEditor
										selection={activeSelection}
										roles={projectedRoles}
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
										onUseContext={handleUseContext}
										onDraftChange={changeDraft}
										onSelect={selectEntity}
										onRefresh={triggerRefresh}
										onOpenExplain={(subjectKey) => {
											setExplainSubject(subjectKey)
											setExplainOpen(true)
										}}
									/>
								) : (
									<Paper withBorder p="lg" style={{ flex: 1 }}>
										<Text size="sm" c="dimmed">
											{m.select_entity_prompt({}, { locale })}
										</Text>
									</Paper>
								)}
							</Box>
						) : (
							<MatrixView
								roles={projectedRoles}
								roleNameMap={roleNameMap}
								actions={actions}
								scopes={scopes}
								draft={draft}
								writable={writable}
								refresh={refresh}
								recentContexts={recentContexts}
								onUseContext={handleUseContext}
								onDraftChange={changeDraft}
							/>
						)}

						{/* Context Drawers */}
						<ExplainDrawer
							opened={explainOpen}
							onClose={() => setExplainOpen(false)}
							initialSubjectKey={explainSubject}
							actions={actions}
							scopes={scopes}
							roleNameMap={roleNameMap}
							refresh={refresh}
							onJumpToOwner={(owner) => {
								selectEntity(owner)
								setViewMode('editor')
							}}
						/>

						<MaintenanceDrawer
							opened={maintenanceOpen}
							onClose={() => setMaintenanceOpen(false)}
							scopes={scopes}
							roleNameMap={roleNameMap}
							policyRevision={policyRevision}
							refresh={refresh}
							writable={writable}
							onRefresh={triggerRefresh}
							onJumpToOwner={(owner) => {
								selectEntity(owner)
								setViewMode('editor')
							}}
						/>
					</>
				)}
			</Stack>
		</WorkbenchMantineProvider>
	)
}

export default managerScope.render(PermissionsManager)
