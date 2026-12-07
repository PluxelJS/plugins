import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Checkbox,
	Code,
	Group,
	Paper,
	Popover,
	SegmentedControl,
	Select,
	Stack,
	Switch,
	Table,
	Text,
	TextInput,
	UnstyledButton,
} from '@mantine/core'
import { formatPluginDefinitionReference, parsePluginDefinitionReference } from '@pluxel/core'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import type {
	PermissionAction,
	PermissionChangeOwner,
	PermissionEffect,
	PermissionGrant,
	PermissionInheritedGrant,
	PermissionOwner,
	PermissionScope,
	SerializedScopeSelector,
} from '../contracts.ts'
import { ExpiryBadgePicker, ExpirySelectControl, resolveExpirySelection } from './expiry-picker.tsx'
import { grantsQuery } from './manager.scope.ts'
import { ContextChipsEditor, ScopeInput, type RecentContextPreset } from './scope-input.tsx'
import {
	mergeSelectorTerms,
	normalizeSelector,
	ownerRefKey,
	stageAddGrant,
	stageRemoveAddedGrant,
	stageRevokeGrant,
	stageUpdateAddedGrant,
	stageUpdateGrant,
	undoGrantChange,
	type EntitySelection,
	type ProjectedGrantRow,
	type ProjectedRole,
	type StagingDraft,
} from './staging.ts'
import {
	actionLookupKey,
	buildActionLookup,
	IconChevronDown,
	IconChevronRight,
	IconCopy,
	IconSearch,
	IconTrash,
	IconUndo,
	PageNavigation,
	PageStatus,
	patternMatchesCatalog,
	scopeDisplayLabel,
	scopeLabelMap,
	scopeText,
	shortDefinitionLabel,
	termScopeId,
	usePageCursor,
} from './support.tsx'

const CLIENT_PAGE_SIZE = 50
const SMART_INHERITED_THRESHOLD = 40
const GLOBAL_SCOPE_FILTER = '__global__'

export function GrantTable({
	owner,
	directGrants,
	inheritedGrants,
	actions,
	scopes,
	roles,
	roleNameMap,
	draft,
	writable,
	refresh = 0,
	truncated = false,
	recentContexts,
	onUseContext,
	defaultGroupByPlugin = false,
	onDraftChange,
	onJumpToRole,
}: {
	readonly owner: PermissionChangeOwner
	readonly directGrants: readonly ProjectedGrantRow[]
	readonly inheritedGrants: readonly PermissionInheritedGrant[]
	readonly actions: readonly PermissionAction[]
	readonly scopes: readonly PermissionScope[]
	readonly roles: readonly ProjectedRole[]
	readonly roleNameMap: ReadonlyMap<string, string>
	readonly draft: StagingDraft
	readonly writable: boolean
	readonly refresh?: number
	readonly truncated?: boolean
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: SerializedScopeSelector, label: string): void
	readonly defaultGroupByPlugin?: boolean
	onDraftChange(next: StagingDraft): void
	onJumpToRole(selection: EntitySelection): void
}) {
	const currentOwnerKey = ownerRefKey(owner)
	const [search, setSearch] = useState('')
	const [pluginFilter, setPluginFilter] = useState<string | null>(null)
	const [scopeFilter, setScopeFilter] = useState<string | null>(null)
	const [effectFilter, setEffectFilter] = useState<'all' | 'allow' | 'deny'>('all')
	const [stagedOnly, setStagedOnly] = useState(false)
	const [groupByPlugin, setGroupByPlugin] = useState(defaultGroupByPlugin)
	const [collapsedPlugins, setCollapsedPlugins] = useState<ReadonlySet<string>>(new Set())
	const [showInheritedOverride, setShowInheritedOverride] = useState<boolean | null>(null)
	const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(new Set())

	// Client pagination
	const [directPage, setDirectPage] = useState(1)
	const [showAllDirect, setShowAllDirect] = useState(false)
	const [inheritedPage, setInheritedPage] = useState(1)
	const [showAllInherited, setShowAllInherited] = useState(false)

	// Server fallback search when truncated
	const [serverLookupOpen, setServerLookupOpen] = useState(false)

	// Bulk popovers
	const [bulkScopeOpen, setBulkScopeOpen] = useState(false)
	const [bulkScopeDraft, setBulkScopeDraft] = useState<SerializedScopeSelector>([])
	const [bulkExpiryOpen, setBulkExpiryOpen] = useState(false)
	const [bulkExpiryPreset, setBulkExpiryPreset] = useState('permanent')
	const [bulkExpiryMinutes, setBulkExpiryMinutes] = useState<number | string>(60)
	const [bulkCopyOpen, setBulkCopyOpen] = useState(false)
	const [bulkCopyTarget, setBulkCopyTarget] = useState<string | null>(null)

	// Reset per-owner transient UI state when switching entities
	useEffect(() => {
		setShowInheritedOverride(null)
		setSelectedKeys(new Set())
		setDirectPage(1)
		setShowAllDirect(false)
		setInheritedPage(1)
		setShowAllInherited(false)
		setServerLookupOpen(false)
	}, [currentOwnerKey])

	const hasStagedDirect = useMemo(
		() => directGrants.some((r) => r.status !== 'clean'),
		[directGrants],
	)
	useEffect(() => {
		if (!hasStagedDirect && stagedOnly) setStagedOnly(false)
	}, [hasStagedDirect, stagedOnly])

	const showInherited =
		showInheritedOverride ??
		directGrants.length + inheritedGrants.length <= SMART_INHERITED_THRESHOLD

	const actionMap = useMemo(() => buildActionLookup(actions), [actions])
	const scopeMap = useMemo(() => scopeLabelMap(scopes), [scopes])

	const pluginOptions = useMemo(() => {
		const seen = new Map<string, string>()
		for (const g of directGrants) {
			const defKey = formatPluginDefinitionReference(g.definition)
			seen.set(defKey, shortDefinitionLabel(g.definition))
		}
		for (const ig of inheritedGrants) {
			const defKey = formatPluginDefinitionReference(ig.grant.definition)
			seen.set(defKey, shortDefinitionLabel(ig.grant.definition))
		}
		return [...seen.entries()]
			.sort(([, a], [, b]) => a.localeCompare(b))
			.map(([value, label]) => ({ value, label }))
	}, [directGrants, inheritedGrants])

	const scopeFilterOptions = useMemo(() => {
		const presentIds = new Set<string>()
		for (const g of directGrants) {
			for (const t of g.selector) presentIds.add(termScopeId(t))
		}
		for (const ig of inheritedGrants) {
			for (const t of ig.grant.selector) presentIds.add(termScopeId(t))
		}
		const items = [{ value: GLOBAL_SCOPE_FILTER, label: '仅全局' }]
		for (const scopeId of [...presentIds].sort()) {
			const meta = scopeMap.get(scopeId)
			const display = scopeDisplayLabel(scopeId, scopeMap)
			const optionLabel = meta
				? meta.label && display === meta.label
					? `${meta.label} (${meta.key})`
					: display
				: scopeId
			items.push({ value: scopeId, label: optionLabel })
		}
		return items
	}, [directGrants, inheritedGrants, scopeMap])

	const needle = search.trim().toLowerCase()

	// Reset page numbers whenever filter inputs change
	useEffect(() => {
		setDirectPage(1)
		setInheritedPage(1)
	}, [needle, pluginFilter, scopeFilter, effectFilter, stagedOnly])

	const matchesScopeFilter = (selector: SerializedScopeSelector) => {
		if (!scopeFilter) return true
		if (scopeFilter === GLOBAL_SCOPE_FILTER) return selector.length === 0
		return selector.some((t) => termScopeId(t) === scopeFilter)
	}

	const filteredDirect = useMemo(() => {
		return directGrants.filter((row) => {
			if (stagedOnly && row.status === 'clean') return false
			const defKey = formatPluginDefinitionReference(row.definition)
			if (pluginFilter && defKey !== pluginFilter) return false
			if (effectFilter !== 'all' && row.effect !== effectFilter) return false
			if (!matchesScopeFilter(row.selector)) return false
			if (!needle) return true
			const meta = actionMap.get(actionLookupKey(row.definition, row.pattern))
			return (
				row.pattern.toLowerCase().includes(needle) ||
				defKey.toLowerCase().includes(needle) ||
				(meta?.description.toLowerCase().includes(needle) ?? false) ||
				row.selector.some(
					(t) =>
						t.key.toLowerCase().includes(needle) ||
						scopeDisplayLabel(termScopeId(t), scopeMap).toLowerCase().includes(needle) ||
						t.values.some((v) => v.toLowerCase().includes(needle)),
				)
			)
		})
	}, [
		directGrants,
		stagedOnly,
		pluginFilter,
		effectFilter,
		scopeFilter,
		needle,
		actionMap,
		scopeMap,
	])

	const filteredInherited = useMemo(() => {
		if (!showInherited || stagedOnly) return []
		return inheritedGrants.filter((entry) => {
			const g = entry.grant
			const defKey = formatPluginDefinitionReference(g.definition)
			if (pluginFilter && defKey !== pluginFilter) return false
			if (effectFilter !== 'all' && g.effect !== effectFilter) return false
			if (!matchesScopeFilter(g.selector)) return false
			if (!needle) return true
			const meta = actionMap.get(actionLookupKey(g.definition, g.pattern))
			const roleName = roleNameMap.get(`role:${entry.fromRoleId}`) ?? ''
			return (
				g.pattern.toLowerCase().includes(needle) ||
				defKey.toLowerCase().includes(needle) ||
				roleName.toLowerCase().includes(needle) ||
				(meta?.description.toLowerCase().includes(needle) ?? false)
			)
		})
	}, [
		showInherited,
		stagedOnly,
		inheritedGrants,
		pluginFilter,
		effectFilter,
		scopeFilter,
		needle,
		actionMap,
		roleNameMap,
	])

	// Client pagination slices
	const totalDirectPages = Math.max(1, Math.ceil(filteredDirect.length / CLIENT_PAGE_SIZE))
	const safeDirectPage = Math.min(directPage, totalDirectPages)
	const visibleDirect = useMemo(() => {
		if (showAllDirect || filteredDirect.length <= CLIENT_PAGE_SIZE) return filteredDirect
		const start = (safeDirectPage - 1) * CLIENT_PAGE_SIZE
		return filteredDirect.slice(start, start + CLIENT_PAGE_SIZE)
	}, [filteredDirect, showAllDirect, safeDirectPage])

	const totalInheritedPages = Math.max(1, Math.ceil(filteredInherited.length / CLIENT_PAGE_SIZE))
	const safeInheritedPage = Math.min(inheritedPage, totalInheritedPages)
	const visibleInherited = useMemo(() => {
		if (showAllInherited || filteredInherited.length <= CLIENT_PAGE_SIZE) return filteredInherited
		const start = (safeInheritedPage - 1) * CLIENT_PAGE_SIZE
		return filteredInherited.slice(start, start + CLIENT_PAGE_SIZE)
	}, [filteredInherited, showAllInherited, safeInheritedPage])

	const groupedVisibleDirect = useMemo(() => {
		if (!groupByPlugin) return null
		const groups = new Map<string, { label: string; rows: ProjectedGrantRow[] }>()
		for (const row of visibleDirect) {
			const defKey = formatPluginDefinitionReference(row.definition)
			let group = groups.get(defKey)
			if (!group) {
				group = { label: shortDefinitionLabel(row.definition), rows: [] }
				groups.set(defKey, group)
			}
			group.rows.push(row)
		}
		return [...groups.entries()].sort(([, a], [, b]) => a.label.localeCompare(b.label))
	}, [groupByPlugin, visibleDirect])

	const selectableRows = filteredDirect.filter((r) => r.status !== 'removed')
	const activeSelectedRows = selectableRows.filter((r) => selectedKeys.has(r.rowKey))
	const allSelected =
		selectableRows.length > 0 && activeSelectedRows.length === selectableRows.length

	function toggleSelectAll() {
		if (allSelected) {
			setSelectedKeys(new Set())
		} else {
			setSelectedKeys(new Set(selectableRows.map((r) => r.rowKey)))
		}
	}

	function toggleSelectRow(rowKey: string) {
		const next = new Set(selectedKeys)
		if (next.has(rowKey)) next.delete(rowKey)
		else next.add(rowKey)
		setSelectedKeys(next)
	}

	function togglePluginCollapse(defKey: string) {
		setCollapsedPlugins((prev) => {
			const next = new Set(prev)
			if (next.has(defKey)) next.delete(defKey)
			else next.add(defKey)
			return next
		})
	}

	function updateRow(
		row: ProjectedGrantRow,
		patch: {
			readonly effect?: PermissionEffect
			readonly selector?: SerializedScopeSelector
			readonly expiresAt?: number | null
		},
	) {
		if (row.localId) {
			onDraftChange(stageUpdateAddedGrant(draft, row.localId, patch))
		} else if (row.baseline) {
			onDraftChange(stageUpdateGrant(draft, row.baseline, patch))
		}
	}

	function revokeOrUndoRow(row: ProjectedGrantRow) {
		if (row.localId) {
			onDraftChange(stageRemoveAddedGrant(draft, row.localId))
		} else if (row.baseline) {
			if (row.status === 'removed') {
				onDraftChange(undoGrantChange(draft, row.baseline.grantId))
			} else {
				onDraftChange(stageRevokeGrant(draft, row.baseline))
			}
		}
	}

	function duplicateRow(row: ProjectedGrantRow) {
		onDraftChange(
			stageAddGrant(draft, {
				owner,
				definition: row.definition,
				pattern: row.pattern,
				selector: row.selector,
				effect: row.effect === 'allow' ? 'deny' : 'allow',
				expiresAt: row.expiresAt,
				allowInactive: row.allowInactive,
			}),
		)
	}

	function applyBulk(fn: (current: StagingDraft, row: ProjectedGrantRow) => StagingDraft) {
		let next = draft
		for (const row of activeSelectedRows) {
			next = fn(next, row)
		}
		onDraftChange(next)
		setSelectedKeys(new Set())
	}

	function overrideInherited(entry: PermissionInheritedGrant, effect: PermissionEffect) {
		onDraftChange(
			stageAddGrant(draft, {
				owner,
				definition: entry.grant.definition,
				pattern: entry.grant.pattern,
				selector: entry.grant.selector,
				effect,
				expiresAt: null,
			}),
		)
	}

	const copyRoleOptions = roles
		.filter((r) => r.status !== 'removed')
		.map((r) => ({ value: r.key, label: r.rank !== null ? `${r.name} (R${r.rank})` : r.name }))

	function renderDirectRow(row: ProjectedGrantRow) {
		const meta = actionMap.get(actionLookupKey(row.definition, row.pattern))
		const isOffline =
			actions.length > 0 && !patternMatchesCatalog(row.definition, row.pattern, actions)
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
				style={{
					background: rowBg,
					opacity: isRemoved ? 0.6 : 1,
				}}
			>
				{writable && (
					<Table.Td>
						<Checkbox
							size="xs"
							aria-label={`选择 ${row.pattern}`}
							disabled={isRemoved}
							checked={!isRemoved && selectedKeys.has(row.rowKey)}
							onChange={() => toggleSelectRow(row.rowKey)}
						/>
					</Table.Td>
				)}
				<Table.Td>
					<Stack gap={2}>
						<Group gap={5} wrap="wrap" align="center">
							<Code
								fz="xs"
								td={isRemoved ? 'line-through' : undefined}
								style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}
							>
								{row.pattern}
							</Code>
							{!groupByPlugin && (
								<Badge size="xs" variant="light" color="gray" style={{ textTransform: 'none' }}>
									{shortDefinitionLabel(row.definition)}
								</Badge>
							)}
							{isOffline && (
								<Badge size="xs" variant="outline" color="yellow">
									离线
								</Badge>
							)}
							{row.status === 'added' && (
								<Badge size="xs" color="green" variant="filled">
									新增
								</Badge>
							)}
							{row.status === 'modified' && (
								<Badge size="xs" color="orange" variant="filled">
									已改
								</Badge>
							)}
							{row.status === 'removed' && (
								<Badge size="xs" color="red" variant="filled">
									待撤
								</Badge>
							)}
						</Group>
						{meta?.description && (
							<Text size="xs" c="dimmed" lineClamp={1}>
								{meta.description}
							</Text>
						)}
					</Stack>
				</Table.Td>
				<Table.Td>
					<Badge
						size="sm"
						variant="light"
						color={row.effect === 'allow' ? 'green' : 'red'}
						title={writable && !isRemoved ? '点击切换 允许 / 拒绝' : undefined}
						style={{
							cursor: writable && !isRemoved ? 'pointer' : undefined,
						}}
						onClick={() => {
							if (!writable || isRemoved) return
							updateRow(row, { effect: row.effect === 'allow' ? 'deny' : 'allow' })
						}}
					>
						{row.effect === 'allow' ? '允许' : '拒绝'}
					</Badge>
				</Table.Td>
				<Table.Td>
					<ContextChipsEditor
						value={row.selector}
						scopes={scopes}
						writable={writable && !isRemoved}
						maxVisibleChips={2}
						recommendedScopes={meta?.scopes}
						recentContexts={recentContexts}
						onUseContext={onUseContext}
						action={meta ? { definition: meta.definition, action: meta.action } : undefined}
						onChange={(selector) => updateRow(row, { selector })}
					/>
				</Table.Td>
				<Table.Td>
					<ExpiryBadgePicker
						expiresAt={row.expiresAt}
						writable={writable && !isRemoved}
						onChange={(expiresAt) => updateRow(row, { expiresAt })}
					/>
				</Table.Td>
				<Table.Td ta="right">
					{writable && (
						<Group gap={4} justify="flex-end" wrap="nowrap">
							{row.status === 'modified' && row.grantId !== null && (
								<ActionIcon
									size="xs"
									variant="subtle"
									color="orange"
									title="还原此条修改"
									aria-label="还原修改"
									onClick={() => onDraftChange(undoGrantChange(draft, row.grantId!))}
								>
									<IconUndo size={12} />
								</ActionIcon>
							)}
							{!isRemoved && (
								<ActionIcon
									size="xs"
									variant="subtle"
									color="gray"
									title="复制一条规则"
									aria-label="复制规则"
									onClick={() => duplicateRow(row)}
								>
									<IconCopy size={12} />
								</ActionIcon>
							)}
							<ActionIcon
								size="xs"
								variant="subtle"
								color={isRemoved ? 'blue' : 'red'}
								title={isRemoved ? '恢复此条规则' : row.localId ? '移除暂存规则' : '标记撤销'}
								aria-label={isRemoved ? '恢复规则' : '撤销规则'}
								onClick={() => revokeOrUndoRow(row)}
							>
								{isRemoved ? <IconUndo size={12} /> : <IconTrash size={12} />}
							</ActionIcon>
						</Group>
					)}
				</Table.Td>
			</Table.Tr>
		)
	}

	return (
		<Stack gap="xs" style={{ flex: 1, minHeight: 0 }}>
			{/* Truncated Server-Search Fallback */}
			{truncated && owner.kind !== 'new-role' && (
				<Alert color="yellow" py={6} px="xs">
					<Stack gap={6}>
						<Group justify="space-between" align="center" gap="xs" wrap="wrap">
							<Text size="xs">
								此对象的直接规则或继承规则数量超过单次快照上限（500 条），部分规则未载入本地表格。
							</Text>
							<Button
								size="compact-xs"
								variant={serverLookupOpen ? 'filled' : 'light'}
								color="yellow"
								onClick={() => setServerLookupOpen((v) => !v)}
							>
								{serverLookupOpen ? '收起服务端检索' : '服务端精确检索'}
							</Button>
						</Group>
						{serverLookupOpen && (
							<TruncatedServerGrantsLookup
								owner={owner}
								actions={actions}
								scopes={scopes}
								draft={draft}
								writable={writable}
								refresh={refresh}
								onDraftChange={onDraftChange}
							/>
						)}
					</Stack>
				</Alert>
			)}

			{/* Filter Bar */}
			<Group justify="space-between" gap="xs" wrap="wrap">
				<Group gap="xs" wrap="wrap" style={{ flex: 1, minWidth: 220 }}>
					<TextInput
						size="xs"
						type="search"
						placeholder="筛选动作、插件、说明或情境..."
						leftSection={<IconSearch size={13} />}
						value={search}
						onChange={({ currentTarget }) => setSearch(currentTarget.value)}
						style={{ flex: 1, minWidth: 170, maxWidth: 280 }}
					/>
					<Select
						size="xs"
						placeholder="全部插件"
						aria-label="按插件筛选"
						clearable
						searchable
						w={148}
						data={pluginOptions}
						value={pluginFilter}
						onChange={setPluginFilter}
					/>
					<Select
						size="xs"
						placeholder="全部情境"
						aria-label="按情境维度筛选"
						clearable
						w={136}
						data={scopeFilterOptions}
						value={scopeFilter}
						onChange={setScopeFilter}
					/>
					<SegmentedControl
						size="xs"
						value={effectFilter}
						onChange={(v) => setEffectFilter(v === 'allow' || v === 'deny' ? v : 'all')}
						data={[
							{ label: '全部', value: 'all' },
							{ label: '允许', value: 'allow' },
							{ label: '拒绝', value: 'deny' },
						]}
					/>
					{hasStagedDirect && (
						<Badge
							size="sm"
							variant={stagedOnly ? 'filled' : 'outline'}
							color="orange"
							style={{ cursor: 'pointer', textTransform: 'none' }}
							onClick={() => setStagedOnly((v) => !v)}
						>
							仅看暂存
						</Badge>
					)}
				</Group>
				<Group gap="xs" wrap="nowrap">
					<Switch
						size="xs"
						label="按插件分组"
						checked={groupByPlugin}
						onChange={({ currentTarget }) => setGroupByPlugin(currentTarget.checked)}
					/>
					{inheritedGrants.length > 0 && (
						<Switch
							size="xs"
							label={`显示继承权限 (${inheritedGrants.length})`}
							checked={showInherited}
							onChange={({ currentTarget }) => setShowInheritedOverride(currentTarget.checked)}
						/>
					)}
				</Group>
			</Group>

			{/* Bulk Action Toolbar */}
			{writable && activeSelectedRows.length > 0 && (
				<Paper withBorder px="sm" py={6} bg="var(--mantine-color-blue-light)">
					<Group justify="space-between" gap="xs" wrap="wrap">
						<Group gap="xs" wrap="wrap">
							<Text size="xs" fw={600}>
								已选 {activeSelectedRows.length} 项
							</Text>
							<Button
								size="compact-xs"
								color="green"
								variant="light"
								onClick={() =>
									applyBulk((cur, row) =>
										row.localId
											? stageUpdateAddedGrant(cur, row.localId, { effect: 'allow' })
											: row.baseline
												? stageUpdateGrant(cur, row.baseline, { effect: 'allow' })
												: cur,
									)
								}
							>
								设为允许
							</Button>
							<Button
								size="compact-xs"
								color="red"
								variant="light"
								onClick={() =>
									applyBulk((cur, row) =>
										row.localId
											? stageUpdateAddedGrant(cur, row.localId, { effect: 'deny' })
											: row.baseline
												? stageUpdateGrant(cur, row.baseline, { effect: 'deny' })
												: cur,
									)
								}
							>
								设为拒绝
							</Button>

							{/* Bulk Append Context */}
							{scopes.length > 0 && (
								<Popover
									opened={bulkScopeOpen}
									onChange={setBulkScopeOpen}
									position="bottom-start"
									withArrow
									shadow="md"
									width={340}
								>
									<Popover.Target>
										<Button
											size="compact-xs"
											variant="default"
											onClick={() => {
												setBulkScopeDraft([])
												setBulkScopeOpen((v) => !v)
											}}
										>
											批量追加情境
										</Button>
									</Popover.Target>
									<Popover.Dropdown>
										<Stack gap="xs">
											<Text size="xs" fw={600}>
												为选中的 {activeSelectedRows.length} 条规则追加情境
											</Text>
											<ScopeInput
												value={bulkScopeDraft}
												onChange={setBulkScopeDraft}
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
													onClick={() => setBulkScopeOpen(false)}
												>
													取消
												</Button>
												<Button
													size="compact-xs"
													disabled={normalizeSelector(bulkScopeDraft).length === 0}
													onClick={() => {
														const extra = normalizeSelector(bulkScopeDraft)
														if (extra.length > 0) {
															onUseContext?.(extra, scopeText(extra, scopeMap))
														}
														applyBulk((cur, row) => {
															const merged = mergeSelectorTerms(row.selector, extra)
															return row.localId
																? stageUpdateAddedGrant(cur, row.localId, { selector: merged })
																: row.baseline
																	? stageUpdateGrant(cur, row.baseline, { selector: merged })
																	: cur
														})
														setBulkScopeOpen(false)
													}}
												>
													追加
												</Button>
											</Group>
										</Stack>
									</Popover.Dropdown>
								</Popover>
							)}

							{/* Bulk Set Expiry */}
							<Popover
								opened={bulkExpiryOpen}
								onChange={setBulkExpiryOpen}
								position="bottom-start"
								withArrow
								shadow="md"
								width={260}
							>
								<Popover.Target>
									<Button
										size="compact-xs"
										variant="default"
										onClick={() => setBulkExpiryOpen((v) => !v)}
									>
										批量设有效期
									</Button>
								</Popover.Target>
								<Popover.Dropdown>
									<Stack gap="xs">
										<Text size="xs" fw={600}>
											设置选中规则的有效期
										</Text>
										<ExpirySelectControl
											preset={bulkExpiryPreset}
											customMinutes={bulkExpiryMinutes}
											onPresetChange={setBulkExpiryPreset}
											onCustomMinutesChange={setBulkExpiryMinutes}
											w={140}
											withinPortal={false}
										/>
										<Group justify="flex-end" gap="xs">
											<Button
												size="compact-xs"
												variant="default"
												onClick={() => setBulkExpiryOpen(false)}
											>
												取消
											</Button>
											<Button
												size="compact-xs"
												onClick={() => {
													try {
														const expiresAt = resolveExpirySelection(
															bulkExpiryPreset,
															bulkExpiryMinutes,
														)
														applyBulk((cur, row) =>
															row.localId
																? stageUpdateAddedGrant(cur, row.localId, { expiresAt })
																: row.baseline
																	? stageUpdateGrant(cur, row.baseline, { expiresAt })
																	: cur,
														)
														setBulkExpiryOpen(false)
													} catch {
														// invalid custom minutes ignored until valid
													}
												}}
											>
												应用
											</Button>
										</Group>
									</Stack>
								</Popover.Dropdown>
							</Popover>

							{/* Bulk Copy to Role */}
							{copyRoleOptions.length > 0 && (
								<Popover
									opened={bulkCopyOpen}
									onChange={setBulkCopyOpen}
									position="bottom-start"
									withArrow
									shadow="md"
									width={260}
								>
									<Popover.Target>
										<Button
											size="compact-xs"
											variant="default"
											onClick={() => {
												setBulkCopyTarget(null)
												setBulkCopyOpen((v) => !v)
											}}
										>
											复制到其他角色
										</Button>
									</Popover.Target>
									<Popover.Dropdown>
										<Stack gap="xs">
											<Text size="xs" fw={600}>
												复制选中规则到目标角色
											</Text>
											<Select
												size="xs"
												placeholder="选择目标角色"
												searchable
												comboboxProps={{ withinPortal: false }}
												data={copyRoleOptions}
												value={bulkCopyTarget}
												onChange={setBulkCopyTarget}
											/>
											<Group justify="flex-end" gap="xs">
												<Button
													size="compact-xs"
													variant="default"
													onClick={() => setBulkCopyOpen(false)}
												>
													取消
												</Button>
												<Button
													size="compact-xs"
													disabled={!bulkCopyTarget}
													onClick={() => {
														const target = roles.find((r) => r.key === bulkCopyTarget)
														if (!target) return
														applyBulk((cur, row) =>
															stageAddGrant(cur, {
																owner: target.ref,
																definition: row.definition,
																pattern: row.pattern,
																selector: row.selector,
																effect: row.effect,
																expiresAt: row.expiresAt,
																allowInactive: row.allowInactive,
															}),
														)
														setBulkCopyOpen(false)
													}}
												>
													复制
												</Button>
											</Group>
										</Stack>
									</Popover.Dropdown>
								</Popover>
							)}

							<Button
								size="compact-xs"
								color="red"
								variant="subtle"
								onClick={() =>
									applyBulk((cur, row) =>
										row.localId
											? stageRemoveAddedGrant(cur, row.localId)
											: row.baseline
												? stageRevokeGrant(cur, row.baseline)
												: cur,
									)
								}
							>
								批量撤销
							</Button>
						</Group>
						<Button
							size="compact-xs"
							variant="subtle"
							color="gray"
							onClick={() => setSelectedKeys(new Set())}
						>
							取消选择
						</Button>
					</Group>
				</Paper>
			)}

			{/* Grants Table */}
			<Table.ScrollContainer minWidth={660}>
				<Table verticalSpacing={6} horizontalSpacing="xs" highlightOnHover>
					<Table.Thead>
						<Table.Tr>
							{writable && (
								<Table.Th w={32}>
									<Checkbox
										size="xs"
										aria-label="全选规则"
										checked={allSelected}
										indeterminate={
											activeSelectedRows.length > 0 &&
											activeSelectedRows.length < selectableRows.length
										}
										disabled={selectableRows.length === 0}
										onChange={toggleSelectAll}
									/>
								</Table.Th>
							)}
							<Table.Th>权限节点</Table.Th>
							<Table.Th w={86}>效果</Table.Th>
							<Table.Th>情境</Table.Th>
							<Table.Th w={116}>有效期</Table.Th>
							<Table.Th w={110} ta="right">
								操作
							</Table.Th>
						</Table.Tr>
					</Table.Thead>
					<Table.Tbody>
						{filteredDirect.length === 0 && filteredInherited.length === 0 && (
							<Table.Tr>
								<Table.Td colSpan={writable ? 6 : 5}>
									<Text size="sm" c="dimmed" ta="center" py="md">
										{directGrants.length === 0 && inheritedGrants.length === 0
											? '暂无权限规则。可通过下方快捷添加条一次添加多个动作。'
											: '没有符合当前筛选条件的权限规则。'}
									</Text>
								</Table.Td>
							</Table.Tr>
						)}

						{groupedVisibleDirect
							? groupedVisibleDirect.map(([defKey, group]) => {
									const collapsed = collapsedPlugins.has(defKey)
									return (
										<GrantPluginGroupRows
											key={defKey}
											label={group.label}
											count={group.rows.length}
											collapsed={collapsed}
											colSpan={writable ? 6 : 5}
											onToggle={() => togglePluginCollapse(defKey)}
										>
											{!collapsed && group.rows.map(renderDirectRow)}
										</GrantPluginGroupRows>
									)
								})
							: visibleDirect.map(renderDirectRow)}

						{/* Direct Pagination Row */}
						{filteredDirect.length > CLIENT_PAGE_SIZE && (
							<Table.Tr bg="var(--mantine-color-default-hover)">
								<Table.Td colSpan={writable ? 6 : 5}>
									<ClientPaginationBar
										label="直接规则"
										page={safeDirectPage}
										totalPages={totalDirectPages}
										totalItems={filteredDirect.length}
										showAll={showAllDirect}
										onPrev={() => setDirectPage((p) => Math.max(1, p - 1))}
										onNext={() => setDirectPage((p) => Math.min(totalDirectPages, p + 1))}
										onToggleShowAll={() => setShowAllDirect((v) => !v)}
									/>
								</Table.Td>
							</Table.Tr>
						)}

						{/* Inherited Rows */}
						{visibleInherited.map((entry, idx) => {
							const g = entry.grant
							const meta = actionMap.get(actionLookupKey(g.definition, g.pattern))
							const fromName =
								roleNameMap.get(`role:${entry.fromRoleId}`) ?? `角色 #${entry.fromRoleId}`
							return (
								<Table.Tr
									key={`inherited:${entry.fromRoleId}:${g.grantId}:${idx}`}
									style={{ opacity: 0.72 }}
								>
									{writable && <Table.Td />}
									<Table.Td>
										<Stack gap={2}>
											<Group gap={5} wrap="wrap" align="center">
												<Code fz="xs" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
													{g.pattern}
												</Code>
												<Badge
													size="xs"
													variant="light"
													color="gray"
													style={{ textTransform: 'none' }}
												>
													{shortDefinitionLabel(g.definition)}
												</Badge>
												<Badge
													size="xs"
													variant="outline"
													color="indigo"
													style={{ textTransform: 'none', cursor: 'pointer' }}
													onClick={() => onJumpToRole({ kind: 'role', roleId: entry.fromRoleId })}
												>
													来自 {fromName}
												</Badge>
											</Group>
											{meta?.description && (
												<Text size="xs" c="dimmed" lineClamp={1}>
													{meta.description}
												</Text>
											)}
										</Stack>
									</Table.Td>
									<Table.Td>
										<Badge
											size="sm"
											variant="outline"
											color={g.effect === 'allow' ? 'green' : 'red'}
										>
											{g.effect === 'allow' ? '允许' : '拒绝'}
										</Badge>
									</Table.Td>
									<Table.Td>
										<ContextChipsEditor
											value={g.selector}
											scopes={scopes}
											writable={false}
											maxVisibleChips={2}
										/>
									</Table.Td>
									<Table.Td>
										<ExpiryBadgePicker expiresAt={g.expiresAt} writable={false} />
									</Table.Td>
									<Table.Td ta="right">
										{writable && (
											<Group gap={4} justify="flex-end" wrap="nowrap">
												<Button
													size="compact-xs"
													variant="subtle"
													color="green"
													onClick={() => overrideInherited(entry, 'allow')}
												>
													覆写允许
												</Button>
												<Button
													size="compact-xs"
													variant="subtle"
													color="red"
													onClick={() => overrideInherited(entry, 'deny')}
												>
													覆写拒绝
												</Button>
											</Group>
										)}
									</Table.Td>
								</Table.Tr>
							)
						})}

						{/* Inherited Pagination Row */}
						{filteredInherited.length > CLIENT_PAGE_SIZE && (
							<Table.Tr bg="var(--mantine-color-default-hover)">
								<Table.Td colSpan={writable ? 6 : 5}>
									<ClientPaginationBar
										label="继承规则"
										page={safeInheritedPage}
										totalPages={totalInheritedPages}
										totalItems={filteredInherited.length}
										showAll={showAllInherited}
										onPrev={() => setInheritedPage((p) => Math.max(1, p - 1))}
										onNext={() => setInheritedPage((p) => Math.min(totalInheritedPages, p + 1))}
										onToggleShowAll={() => setShowAllInherited((v) => !v)}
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

function GrantPluginGroupRows({
	label,
	count,
	collapsed,
	colSpan,
	onToggle,
	children,
}: {
	readonly label: string
	readonly count: number
	readonly collapsed: boolean
	readonly colSpan: number
	onToggle(): void
	readonly children: React.ReactNode
}) {
	return (
		<>
			<Table.Tr bg="var(--mantine-color-default-hover)">
				<Table.Td colSpan={colSpan} py={4}>
					<UnstyledButton
						type="button"
						onClick={onToggle}
						style={{ display: 'inline-flex', alignItems: 'center', gap: 6, width: '100%' }}
					>
						{collapsed ? <IconChevronRight size={13} /> : <IconChevronDown size={13} />}
						<Text size="xs" fw={700}>
							{label} ({count})
						</Text>
					</UnstyledButton>
				</Table.Td>
			</Table.Tr>
			{children}
		</>
	)
}

export function ClientPaginationBar({
	label,
	page,
	totalPages,
	totalItems,
	showAll,
	onPrev,
	onNext,
	onToggleShowAll,
}: {
	readonly label?: string
	readonly page: number
	readonly totalPages: number
	readonly totalItems: number
	readonly showAll: boolean
	onPrev(): void
	onNext(): void
	onToggleShowAll(): void
}) {
	return (
		<Group justify="space-between" align="center" gap="xs" wrap="wrap">
			<Text size="xs" c="dimmed">
				{label ? `${label}：` : ''}
				{showAll
					? `已显示全部 ${totalItems} 条`
					: `第 ${page} / ${totalPages} 页 · 共 ${totalItems} 条`}
			</Text>
			<Group gap={6} wrap="nowrap">
				{!showAll && (
					<>
						<Button size="compact-xs" variant="default" disabled={page <= 1} onClick={onPrev}>
							上一页
						</Button>
						<Button
							size="compact-xs"
							variant="default"
							disabled={page >= totalPages}
							onClick={onNext}
						>
							下一页
						</Button>
					</>
				)}
				<Button size="compact-xs" variant="subtle" onClick={onToggleShowAll}>
					{showAll ? `分页显示 (${CLIENT_PAGE_SIZE}/页)` : '显示全部'}
				</Button>
			</Group>
		</Group>
	)
}

function TruncatedServerGrantsLookup({
	owner,
	actions,
	scopes,
	draft,
	writable,
	refresh,
	onDraftChange,
}: {
	readonly owner: PermissionOwner
	readonly actions: readonly PermissionAction[]
	readonly scopes: readonly PermissionScope[]
	readonly draft: StagingDraft
	readonly writable: boolean
	readonly refresh: number
	onDraftChange(next: StagingDraft): void
}) {
	const [defInput, setDefInput] = useState<string | null>(null)
	const [effectInput, setEffectInput] = useState<string | null>(null)
	const [prefixInput, setPrefixInput] = useState('')
	const [submitted, setSubmitted] = useState<{
		readonly definition?: string
		readonly effect?: PermissionEffect
		readonly patternPrefix?: string
	}>({})

	const pluginOptions = useMemo(() => {
		const seen = new Map<string, string>()
		for (const action of actions) {
			const key = formatPluginDefinitionReference(action.definition)
			seen.set(key, shortDefinitionLabel(action.definition))
		}
		return [...seen.entries()]
			.sort(([, a], [, b]) => a.localeCompare(b))
			.map(([value, label]) => ({ value, label }))
	}, [actions])

	const scopeMap = useMemo(() => scopeLabelMap(scopes), [scopes])
	const lookupKey = `${ownerRefKey(owner)}:${submitted.definition ?? ''}:${submitted.effect ?? ''}:${submitted.patternPrefix ?? ''}:${refresh}`
	const cursorState = usePageCursor(lookupKey)

	const definitionAddr = useMemo(() => {
		if (!submitted.definition) return undefined
		try {
			return parsePluginDefinitionReference(submitted.definition)
		} catch {
			return undefined
		}
	}, [submitted.definition])

	const query = grantsQuery.useQuery({
		refresh,
		owner,
		...(definitionAddr ? { definition: definitionAddr } : {}),
		...(submitted.effect ? { effect: submitted.effect } : {}),
		...(submitted.patternPrefix ? { patternPrefix: submitted.patternPrefix } : {}),
		...(cursorState.cursor ? { cursor: cursorState.cursor } : {}),
	})

	function runSearch(event: FormEvent) {
		event.preventDefault()
		setSubmitted({
			...(defInput ? { definition: defInput } : {}),
			...(effectInput === 'allow' || effectInput === 'deny' ? { effect: effectInput } : {}),
			...(prefixInput.trim() ? { patternPrefix: prefixInput.trim() } : {}),
		})
	}

	function stageRevokeServerGrant(grant: PermissionGrant) {
		if (grant.grantId in draft.revokedGrants) {
			onDraftChange(undoGrantChange(draft, grant.grantId))
		} else {
			onDraftChange(stageRevokeGrant(draft, grant))
		}
	}

	return (
		<Paper withBorder p="xs" radius="xs">
			<Stack gap="xs">
				<form onSubmit={runSearch}>
					<Group gap="xs" align="end" wrap="wrap">
						<Select
							size="xs"
							placeholder="按插件筛选"
							clearable
							searchable
							w={160}
							data={pluginOptions}
							value={defInput}
							onChange={setDefInput}
						/>
						<Select
							size="xs"
							placeholder="效果"
							clearable
							w={96}
							data={[
								{ value: 'allow', label: '允许' },
								{ value: 'deny', label: '拒绝' },
							]}
							value={effectInput}
							onChange={setEffectInput}
						/>
						<TextInput
							size="xs"
							placeholder="动作前缀（如 chat.）"
							value={prefixInput}
							onChange={({ currentTarget }) => setPrefixInput(currentTarget.value)}
							style={{ flex: 1, minWidth: 160 }}
						/>
						<Button type="submit" size="xs" variant="light">
							查询服务端规则
						</Button>
					</Group>
				</form>
				<PageStatus query={query} page={cursorState} />
				{query.data && (
					<Stack gap={4}>
						{query.data.items.length === 0 ? (
							<Text size="xs" c="dimmed">
								服务端未找到符合条件的直接规则。
							</Text>
						) : (
							query.data.items.map((grant) => {
								const revoked = grant.grantId in draft.revokedGrants
								return (
									<Group
										key={grant.grantId}
										justify="space-between"
										align="center"
										gap="xs"
										wrap="nowrap"
									>
										<Group gap={6} wrap="wrap" style={{ minWidth: 0, flex: 1 }}>
											<Code fz="xs" td={revoked ? 'line-through' : undefined}>
												{grant.pattern}
											</Code>
											<Badge size="xs" variant="light" color="gray">
												{shortDefinitionLabel(grant.definition)}
											</Badge>
											<Badge
												size="xs"
												variant="light"
												color={grant.effect === 'allow' ? 'green' : 'red'}
											>
												{grant.effect === 'allow' ? '允许' : '拒绝'}
											</Badge>
											<Text size="xs" c="dimmed" truncate>
												{scopeText(grant.selector, scopeMap)}
											</Text>
										</Group>
										{writable && (
											<Button
												size="compact-xs"
												variant="subtle"
												color={revoked ? 'blue' : 'red'}
												onClick={() => stageRevokeServerGrant(grant)}
											>
												{revoked ? '撤销待删' : '标记撤销'}
											</Button>
										)}
									</Group>
								)
							})
						)}
						<PageNavigation
							page={cursorState}
							next={query.data.nextCursor}
							busy={query.isFetching}
						/>
					</Stack>
				)}
			</Stack>
		</Paper>
	)
}
