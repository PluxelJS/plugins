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
	type PermissionAction,
	type PermissionRoleOverview,
	type PermissionScope,
	type SerializedScopeSelector,
} from '../contracts.ts'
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
const EMPTY_ACTIONS: readonly PermissionAction[] = []
const MAX_RECENT_ENTITIES = 5
const MAX_RECENT_CONTEXTS = 5

function PermissionsManager() {
	const { api, host } = managerScope.useWorkbench()
	const access = accessQuery.useQuery()
	const writable = access.data?.writable === true
	const locale = host.locale || undefined

	const [refresh, setRefresh] = useState(0)
	const [viewMode, setViewMode] = useState<'editor' | 'matrix'>('editor')
	const [draft, setDraft] = useState<StagingDraft>(createEmptyDraft)
	const [selection, setSelection] = useState<EntitySelection>()
	const [subjectLabels, setSubjectLabels] = useState<Readonly<Record<string, string>>>({})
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

	const overviewQuery = workspaceOverviewQuery.useQuery({ refresh, locale })
	const actionsQuery = allActionsQuery.useQuery({ refresh, locale })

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
	const diffItems = useMemo(
		() => (pendingCount > 0 ? describeStagedChanges(draft, roleNameMap) : []),
		[draft, roleNameMap, pendingCount],
	)
	const groupedDiffs = useMemo(() => {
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
		(selector: SerializedScopeSelector, label: string) => {
			const normalized = normalizeSelector(selector)
			if (normalized.length === 0) return
			const key = selectorKey(normalized)
			const cleanLabel = label.trim() || scopeText(normalized, scopeMap)
			setRecentContexts((prev) =>
				[
					{ label: cleanLabel, selector: normalized },
					...prev.filter((item) => selectorKey(item.selector) !== key),
				].slice(0, MAX_RECENT_CONTEXTS),
			)
		},
		[scopeMap],
	)

	// Sync Workbench document dirty indicator
	useEffect(() => {
		host.document?.setDirty(pendingCount > 0)
		return () => host.document?.setDirty(false)
	}, [host.document, pendingCount])

	const triggerRefresh = () => setRefresh((value) => value + 1)

	function toggleDiffGroup(targetLabel: string) {
		setCollapsedDiffGroups((prev) => {
			const next = new Set(prev)
			if (next.has(targetLabel)) next.delete(targetLabel)
			else next.add(targetLabel)
			return next
		})
	}

	function undoEntityChanges(items: readonly StagedDiffItem[]) {
		setDraft((cur) => items.reduce((acc, item) => item.undo(acc), cur))
	}

	async function handleSave() {
		if (!overview || saving) return
		const changes = compileStagedChanges(draft, baselineRoles)
		if (changes.length === 0) {
			setDraft(createEmptyDraft())
			return
		}
		setSaving(true)
		setSaveError(undefined)
		setSaveNotice(undefined)
		try {
			const result = await api.applyChangesDto({
				expectedRevision: overview.status.policyRevision,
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
				setDraft(createEmptyDraft())
				setDiffOpen(false)
				setCollapsedDiffGroups(new Set())
				const message = `已保存 ${changes.length} 项变更（策略版本 v${result.value.policyRevision}）。`
				setSaveNotice(message)
				host.notify?.({ tone: 'success', message })
				triggerRefresh()
				return
			}
			const failure = result.error
			switch (failure.code) {
				case 'REVISION_CONFLICT':
					setSaveError({
						conflict: true,
						message: `策略已更新到版本 v${failure.currentRevision}，已保留你的草稿。请刷新基准数据后核对再保存。`,
					})
					break
				case 'INVALID_POLICY':
					setSaveError({
						message: `策略校验失败（${failure.field}）：${failure.message}。已保留草稿，请修正后重试。`,
					})
					break
				case 'COMMIT_UNKNOWN':
					setSaveError({
						conflict: true,
						message: '提交结果未知，已保留草稿。请先刷新核对哪些变更已经生效。',
					})
					break
				case 'FORBIDDEN':
					setSaveError({ message: failure.message })
					break
			}
		} catch (caught) {
			setSaveError({
				conflict: true,
				message: `${errorMessage(caught)}（已保留草稿）`,
			})
		} finally {
			setSaving(false)
		}
	}

	function discardAll() {
		setDraft(createEmptyDraft())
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
						<Title order={4}>权限</Title>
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
									{overview.status.enforce ? '生效中' : '预演模式'}
								</Badge>
							</>
						)}
						{access.data && !writable && (
							<Badge size="sm" variant="outline" color="gray">
								当前会话只读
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
									{ label: '编辑器', value: 'editor' },
									{ label: '多组矩阵', value: 'matrix' },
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
											{pendingCount} 项未保存更改
										</Button>
									</Popover.Target>
									<Popover.Dropdown>
										<Stack gap="xs">
											<Group justify="space-between" align="center">
												<Text size="xs" fw={700}>
													暂存变更预览 ({pendingCount} 项 · {groupedDiffs.length} 个对象)
												</Text>
												<Button size="compact-xs" variant="subtle" color="red" onClick={discardAll}>
													放弃全部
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
																			撤销此对象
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
																								? '新增'
																								: item.kind === 'remove'
																									? '删除'
																									: '修改'}
																						</Badge>
																						<Text size="xs" c="dimmed" style={{ minWidth: 0 }}>
																							{item.summary}
																						</Text>
																					</Group>
																					<ActionIcon
																						size="xs"
																						variant="subtle"
																						color="gray"
																						title="撤销此项"
																						aria-label={`撤销 ${item.summary}`}
																						onClick={() => setDraft((cur) => item.undo(cur))}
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
									保存变更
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
									模拟测试
								</Button>
								<Button
									size="xs"
									variant="default"
									leftSection={<IconTools size={13} />}
									onClick={() => setMaintenanceOpen(true)}
								>
									范围与维护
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
									刷新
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
									刷新基准数据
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
									onDraftChange={setDraft}
									onSubjectLabel={(key, label) =>
										setSubjectLabels((prev) => ({ ...prev, [key]: label }))
									}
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
										onDraftChange={setDraft}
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
											从左侧选择一个角色或主体开始编辑权限策略。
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
								onDraftChange={setDraft}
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
