import {
	Badge,
	Box,
	Button,
	Code,
	Group,
	MultiSelect,
	Paper,
	SegmentedControl,
	Select,
	Stack,
	Table,
	Text,
	TextInput,
	UnstyledButton,
} from '@mantine/core'
import { formatPluginDefinitionReference } from '@pluxel/core'
import { useMemo, useState } from 'react'
import type {
	PermissionAction,
	PermissionEffect,
	PermissionOwnerPolicy,
	PermissionScope,
	SerializedScopeSelector,
} from '../contracts.ts'
import { multiRolePoliciesQuery } from './manager.scope.ts'
import { ContextChipsEditor, type RecentContextPreset } from './scope-input.tsx'
import {
	applyDraftToOwnerPolicy,
	normalizeSelector,
	selectorsEqual,
	stageAddGrant,
	stageRemoveAddedGrant,
	stageRevokeGrant,
	stageUpdateAddedGrant,
	stageUpdateGrant,
	type ProjectedGrantRow,
	type ProjectedRole,
	type StagingDraft,
} from './staging.ts'
import {
	IconChevronDown,
	IconChevronRight,
	IconSearch,
	PageStatus,
	patternMatchesAction,
	shortDefinitionLabel,
} from './support.tsx'

type MatrixCellState =
	| {
			readonly kind: 'direct'
			readonly effect: PermissionEffect
			readonly row: ProjectedGrantRow
			readonly staged: boolean
	  }
	| {
			readonly kind: 'inherited'
			readonly effect: PermissionEffect
			readonly sourceLabel: string
	  }
	| { readonly kind: 'unset' }

export type MatrixViewFilter = 'all' | 'configured' | 'diff'

export function MatrixView({
	roles,
	roleNameMap,
	actions,
	scopes,
	draft,
	writable,
	refresh,
	recentContexts,
	onUseContext,
	initialViewFilter = 'all',
	onDraftChange,
}: {
	readonly roles: readonly ProjectedRole[]
	readonly roleNameMap: ReadonlyMap<string, string>
	readonly actions: readonly PermissionAction[]
	readonly scopes: readonly PermissionScope[]
	readonly draft: StagingDraft
	readonly writable: boolean
	readonly refresh: number
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: SerializedScopeSelector, label: string): void
	readonly initialViewFilter?: MatrixViewFilter
	onDraftChange(next: StagingDraft): void
}) {
	const activeRoles = useMemo(
		() =>
			roles
				.filter((r) => r.status !== 'removed')
				.sort((a, b) => {
					if (a.isBase !== b.isBase) return a.isBase ? 1 : -1
					return (b.rank ?? -1) - (a.rank ?? -1) || a.name.localeCompare(b.name)
				}),
		[roles],
	)

	const defaultRoleKeys = useMemo(() => activeRoles.slice(0, 6).map((r) => r.key), [activeRoles])

	const [chosenRoleKeys, setChosenRoleKeys] = useState<string[] | null>(null)
	const [targetSelector, setTargetSelector] = useState<SerializedScopeSelector>([])
	const [search, setSearch] = useState('')
	const [pluginFilter, setPluginFilter] = useState<string | null>(null)
	const [viewFilter, setViewFilter] = useState<MatrixViewFilter>(initialViewFilter)
	const [expandedOverrides, setExpandedOverrides] = useState<Readonly<Record<string, boolean>>>({})

	const selectedKeys = chosenRoleKeys ?? defaultRoleKeys
	const selectedRoles = useMemo(
		() =>
			selectedKeys
				.map((k) => activeRoles.find((r) => r.key === k))
				.filter((r): r is ProjectedRole => r !== undefined),
		[selectedKeys, activeRoles],
	)

	const existingRoleIds = useMemo(
		() => selectedRoles.map((r) => r.roleId).filter((id): id is number => id !== null),
		[selectedRoles],
	)

	const policiesQuery = multiRolePoliciesQuery.useQuery({
		refresh,
		roleIds: existingRoleIds,
	})

	const policyByRoleId = useMemo(() => {
		const map = new Map<number, PermissionOwnerPolicy>()
		for (const policy of policiesQuery.data ?? []) {
			if (policy.owner.kind === 'role') map.set(policy.owner.roleId, policy)
		}
		return map
	}, [policiesQuery.data])

	const normalizedTarget = useMemo(() => normalizeSelector(targetSelector), [targetSelector])

	const projectedByRoleKey = useMemo(() => {
		const map = new Map<string, ReturnType<typeof applyDraftToOwnerPolicy>>()
		for (const role of selectedRoles) {
			const baseline = role.roleId !== null ? policyByRoleId.get(role.roleId) : undefined
			map.set(role.key, applyDraftToOwnerPolicy(role.ref, baseline, draft))
		}
		return map
	}, [selectedRoles, policyByRoleId, draft])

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

	function resolveCell(role: ProjectedRole, action: PermissionAction): MatrixCellState {
		const projected = projectedByRoleKey.get(role.key)
		if (!projected) return { kind: 'unset' }
		const defKey = formatPluginDefinitionReference(action.definition)

		// 1. Exact direct grant matching (definition, exact action pattern, exact targetSelector)
		const exactDirect = projected.directGrants.find(
			(row) =>
				row.status !== 'removed' &&
				formatPluginDefinitionReference(row.definition) === defKey &&
				row.pattern === action.action &&
				selectorsEqual(row.selector, normalizedTarget),
		)
		if (exactDirect) {
			return {
				kind: 'direct',
				effect: exactDirect.effect,
				row: exactDirect,
				staged: exactDirect.status !== 'clean',
			}
		}

		// 2. Wildcard direct grant matching this action & target selector
		const wildcardDirect = projected.directGrants.find(
			(row) =>
				row.status !== 'removed' &&
				formatPluginDefinitionReference(row.definition) === defKey &&
				row.pattern !== action.action &&
				patternMatchesAction(row.pattern, action.action) &&
				selectorsEqual(row.selector, normalizedTarget),
		)
		if (wildcardDirect) {
			return {
				kind: 'inherited',
				effect: wildcardDirect.effect,
				sourceLabel: `通配 ${wildcardDirect.pattern}`,
			}
		}

		// 3. Inherited grants matching action & selector
		const inherited = projected.inheritedGrants.find(
			(entry) =>
				formatPluginDefinitionReference(entry.grant.definition) === defKey &&
				patternMatchesAction(entry.grant.pattern, action.action) &&
				(entry.grant.selector.length === 0 ||
					selectorsEqual(entry.grant.selector, normalizedTarget)),
		)
		if (inherited) {
			const fromName =
				roleNameMap.get(`role:${inherited.fromRoleId}`) ?? `角色 #${inherited.fromRoleId}`
			return {
				kind: 'inherited',
				effect: inherited.grant.effect,
				sourceLabel: `继承自 ${fromName}`,
			}
		}

		return { kind: 'unset' }
	}

	const needle = search.trim().toLowerCase()
	const groupedActions = useMemo(() => {
		const groups = new Map<
			string,
			{
				label: string
				rows: { action: PermissionAction; cells: MatrixCellState[] }[]
			}
		>()
		for (const action of actions) {
			const defKey = formatPluginDefinitionReference(action.definition)
			if (pluginFilter && defKey !== pluginFilter) continue
			if (
				needle &&
				!action.action.toLowerCase().includes(needle) &&
				!action.description.toLowerCase().includes(needle) &&
				!defKey.toLowerCase().includes(needle)
			) {
				continue
			}

			const cells = selectedRoles.map((role) => resolveCell(role, action))
			if (viewFilter === 'configured') {
				if (!cells.some((c) => c.kind !== 'unset')) continue
			} else if (viewFilter === 'diff') {
				const signatures = new Set(cells.map((c) => (c.kind === 'unset' ? 'unset' : c.effect)))
				if (signatures.size <= 1) continue
			}

			let group = groups.get(defKey)
			if (!group) {
				group = { label: shortDefinitionLabel(action.definition), rows: [] }
				groups.set(defKey, group)
			}
			group.rows.push({ action, cells })
		}
		return [...groups.entries()].sort(([, a], [, b]) => a.label.localeCompare(b.label))
	}, [
		actions,
		pluginFilter,
		needle,
		selectedRoles,
		viewFilter,
		projectedByRoleKey,
		normalizedTarget,
		roleNameMap,
	])

	const isGroupExpanded = (defKey: string, index: number): boolean => {
		if (defKey in expandedOverrides) return expandedOverrides[defKey]!
		if (needle || pluginFilter || viewFilter !== 'all') return true
		return groupedActions.length <= 4 || index < 3
	}

	const allExpanded =
		groupedActions.length > 0 &&
		groupedActions.every(([defKey], idx) => isGroupExpanded(defKey, idx))

	function toggleGroup(defKey: string, index: number) {
		const currently = isGroupExpanded(defKey, index)
		setExpandedOverrides((prev) => ({ ...prev, [defKey]: !currently }))
	}

	function setAllGroupsExpanded(expanded: boolean) {
		const next: Record<string, boolean> = {}
		for (const [defKey] of groupedActions) {
			next[defKey] = expanded
		}
		setExpandedOverrides(next)
	}

	// Quick Role Column Presets
	const rankedTop6Keys = useMemo(
		() =>
			activeRoles
				.filter((r) => !r.isBase && r.rank !== null)
				.slice(0, 6)
				.map((r) => r.key),
		[activeRoles],
	)
	const functionalRoleKeys = useMemo(
		() =>
			activeRoles
				.filter((r) => !r.isBase && r.rank === null)
				.slice(0, 8)
				.map((r) => r.key),
		[activeRoles],
	)
	const baseRole = useMemo(() => activeRoles.find((r) => r.isBase), [activeRoles])
	const hasBaseSelected = baseRole !== undefined && selectedKeys.includes(baseRole.key)

	function cycleCell(role: ProjectedRole, action: PermissionAction, cell: MatrixCellState) {
		if (!writable) return
		if (cell.kind !== 'direct') {
			// unset / inherited -> set direct allow
			onDraftChange(
				stageAddGrant(draft, {
					owner: role.ref,
					definition: action.definition,
					pattern: action.action,
					selector: normalizedTarget,
					effect: 'allow',
					expiresAt: null,
				}),
			)
			return
		}
		if (cell.effect === 'allow') {
			// allow -> deny
			if (cell.row.localId) {
				onDraftChange(stageUpdateAddedGrant(draft, cell.row.localId, { effect: 'deny' }))
			} else if (cell.row.baseline) {
				onDraftChange(stageUpdateGrant(draft, cell.row.baseline, { effect: 'deny' }))
			}
			return
		}
		// deny -> clear direct grant
		if (cell.row.localId) {
			onDraftChange(stageRemoveAddedGrant(draft, cell.row.localId))
		} else if (cell.row.baseline) {
			onDraftChange(stageRevokeGrant(draft, cell.row.baseline))
		}
	}

	return (
		<Stack gap="xs" style={{ flex: 1, minHeight: 0 }}>
			<Paper withBorder p="xs" radius="sm" style={{ flexShrink: 0 }}>
				<Stack gap="xs">
					<Group gap="xs" align="center" wrap="wrap">
						<MultiSelect
							size="xs"
							placeholder="选择对比的角色列..."
							aria-label="对比角色"
							data={activeRoles.map((r) => ({
								value: r.key,
								label: r.isBase
									? `${r.name} (基础)`
									: r.rank !== null
										? `${r.name} (R${r.rank})`
										: r.name,
							}))}
							value={selectedKeys}
							onChange={setChosenRoleKeys}
							searchable
							limit={50}
							styles={{ pillsList: { maxHeight: 54, overflowY: 'auto' } }}
							style={{ flex: 1, minWidth: 220 }}
						/>
						{/* Quick Role Column Presets */}
						<Group gap={4} wrap="nowrap">
							{rankedTop6Keys.length > 0 && (
								<Button
									size="compact-xs"
									variant="default"
									onClick={() => setChosenRoleKeys(rankedTop6Keys)}
								>
									职级前 6
								</Button>
							)}
							{functionalRoleKeys.length > 0 && (
								<Button
									size="compact-xs"
									variant="default"
									onClick={() => setChosenRoleKeys(functionalRoleKeys)}
								>
									功能组
								</Button>
							)}
							{baseRole && (
								<Button
									size="compact-xs"
									variant={hasBaseSelected ? 'light' : 'default'}
									color={hasBaseSelected ? 'blue' : undefined}
									onClick={() => {
										if (hasBaseSelected) {
											setChosenRoleKeys(selectedKeys.filter((k) => k !== baseRole.key))
										} else {
											setChosenRoleKeys([...selectedKeys, baseRole.key])
										}
									}}
								>
									含基础组
								</Button>
							)}
						</Group>
					</Group>

					<Group justify="space-between" align="center" wrap="wrap" gap="xs">
						<Group gap="xs" align="center" wrap="wrap">
							<TextInput
								size="xs"
								type="search"
								placeholder="筛选动作或说明..."
								leftSection={<IconSearch size={13} />}
								value={search}
								onChange={({ currentTarget }) => setSearch(currentTarget.value)}
								w={190}
							/>
							<Select
								size="xs"
								placeholder="全部插件"
								aria-label="按插件筛选"
								clearable
								searchable
								w={150}
								data={pluginOptions}
								value={pluginFilter}
								onChange={setPluginFilter}
							/>
							<SegmentedControl
								size="xs"
								value={viewFilter}
								onChange={(v) => setViewFilter(v === 'configured' || v === 'diff' ? v : 'all')}
								data={[
									{ label: '全部', value: 'all' },
									{ label: '已配置', value: 'configured' },
									{ label: '仅看差异', value: 'diff' },
								]}
							/>
							{groupedActions.length > 1 && (
								<Button
									size="compact-xs"
									variant="subtle"
									onClick={() => setAllGroupsExpanded(!allExpanded)}
								>
									{allExpanded ? '全部折叠' : '全部展开'}
								</Button>
							)}
						</Group>

						<Group gap="xs" align="center" wrap="wrap">
							<Text size="xs" c="dimmed" fw={500}>
								目标情境:
							</Text>
							<ContextChipsEditor
								value={targetSelector}
								scopes={scopes}
								recentContexts={recentContexts}
								onUseContext={onUseContext}
								onChange={setTargetSelector}
								emptyLabel="全局"
							/>
						</Group>
					</Group>
					{writable && (
						<Text size="11px" c="dimmed">
							点击单元格快速切换：空 → 允许 → 拒绝 → 清除（自动进入暂存草稿）
						</Text>
					)}
				</Stack>
			</Paper>

			<PageStatus query={policiesQuery} />

			<Box style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
				{selectedRoles.length === 0 ? (
					<Paper withBorder p="lg">
						<Text size="sm" c="dimmed" ta="center">
							请在上方至少选择一个角色以查看权限矩阵。
						</Text>
					</Paper>
				) : groupedActions.length === 0 ? (
					<Paper withBorder p="lg">
						<Text size="sm" c="dimmed" ta="center">
							{viewFilter === 'diff'
								? '所选角色在当前情境下没有存在差异的动作。'
								: viewFilter === 'configured'
									? '所选角色在当前情境下暂无已配置的动作。'
									: '没有匹配的权限动作。'}
						</Text>
					</Paper>
				) : (
					<Table
						withTableBorder
						withColumnBorders
						verticalSpacing={5}
						horizontalSpacing="xs"
						style={{
							minWidth: 480 + selectedRoles.length * 110,
							borderCollapse: 'separate',
							borderSpacing: 0,
						}}
					>
						<Table.Thead
							style={{
								position: 'sticky',
								top: 0,
								zIndex: 2,
								background: 'var(--mantine-color-body)',
							}}
						>
							<Table.Tr>
								<Table.Th
									style={{
										minWidth: 260,
										position: 'sticky',
										left: 0,
										zIndex: 3,
										background: 'var(--mantine-color-body)',
									}}
								>
									权限动作
								</Table.Th>
								{selectedRoles.map((role) => (
									<Table.Th
										key={role.key}
										ta="center"
										style={{
											minWidth: 108,
											background: 'var(--mantine-color-body)',
										}}
									>
										<Stack gap={2} align="center">
											<Text size="xs" fw={600} truncate>
												{role.name}
											</Text>
											<Badge
												size="xs"
												variant="light"
												color={role.isBase ? 'gray' : role.rank !== null ? 'indigo' : 'teal'}
											>
												{role.isBase ? '基础' : role.rank !== null ? `R${role.rank}` : '功能'}
											</Badge>
										</Stack>
									</Table.Th>
								))}
							</Table.Tr>
						</Table.Thead>
						<Table.Tbody>
							{groupedActions.map(([defKey, group], index) => {
								const expanded = isGroupExpanded(defKey, index)
								return (
									<MatrixPluginGroup
										key={defKey}
										label={group.label}
										rows={group.rows}
										expanded={expanded}
										selectedRoles={selectedRoles}
										writable={writable}
										onToggle={() => toggleGroup(defKey, index)}
										onCycle={cycleCell}
									/>
								)
							})}
						</Table.Tbody>
					</Table>
				)}
			</Box>
		</Stack>
	)
}

function MatrixPluginGroup({
	label,
	rows,
	expanded,
	selectedRoles,
	writable,
	onToggle,
	onCycle,
}: {
	readonly label: string
	readonly rows: readonly {
		readonly action: PermissionAction
		readonly cells: readonly MatrixCellState[]
	}[]
	readonly expanded: boolean
	readonly selectedRoles: readonly ProjectedRole[]
	readonly writable: boolean
	onToggle(): void
	onCycle(role: ProjectedRole, action: PermissionAction, cell: MatrixCellState): void
}) {
	return (
		<>
			<Table.Tr bg="var(--mantine-color-default-hover)">
				<Table.Td
					colSpan={selectedRoles.length + 1}
					py={4}
					style={{
						position: 'sticky',
						left: 0,
						zIndex: 1,
						background: 'var(--mantine-color-default-hover)',
					}}
				>
					<UnstyledButton
						type="button"
						onClick={onToggle}
						style={{ display: 'inline-flex', alignItems: 'center', gap: 6, width: '100%' }}
					>
						{expanded ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
						<Text size="xs" fw={700}>
							{label} ({rows.length})
						</Text>
					</UnstyledButton>
				</Table.Td>
			</Table.Tr>
			{expanded &&
				rows.map(({ action, cells }) => (
					<Table.Tr key={`${formatPluginDefinitionReference(action.definition)}::${action.action}`}>
						<Table.Td
							style={{
								position: 'sticky',
								left: 0,
								zIndex: 1,
								background: 'var(--mantine-color-body)',
							}}
						>
							<Stack gap={1}>
								<Group gap={6} wrap="nowrap">
									<Code fz="xs">{action.action}</Code>
									<Badge
										size="xs"
										variant="dot"
										color={action.defaultEffect === 'allow' ? 'green' : 'gray'}
									>
										默认{action.defaultEffect === 'allow' ? '允许' : '拒绝'}
									</Badge>
								</Group>
								<Text size="xs" c="dimmed" lineClamp={1}>
									{action.description}
								</Text>
							</Stack>
						</Table.Td>
						{selectedRoles.map((role, roleIdx) => {
							const cell = cells[roleIdx]!
							return (
								<Table.Td key={role.key} ta="center" p={4}>
									<MatrixCellButton
										roleName={role.name}
										actionName={action.action}
										cell={cell}
										writable={writable}
										onClick={() => onCycle(role, action, cell)}
									/>
								</Table.Td>
							)
						})}
					</Table.Tr>
				))}
		</>
	)
}

function MatrixCellButton({
	roleName,
	actionName,
	cell,
	writable,
	onClick,
}: {
	readonly roleName: string
	readonly actionName: string
	readonly cell: MatrixCellState
	readonly writable: boolean
	onClick(): void
}) {
	let text = '—'
	let color: string = 'gray'
	let variant: 'filled' | 'light' | 'outline' | 'subtle' = 'subtle'
	let tooltip = '未直接配置'

	if (cell.kind === 'direct') {
		text = cell.effect === 'allow' ? '允许' : '拒绝'
		color = cell.effect === 'allow' ? 'green' : 'red'
		variant = cell.staged ? 'filled' : 'light'
		tooltip = cell.staged ? '未保存直接规则（点击切换）' : '直接规则（点击切换）'
	} else if (cell.kind === 'inherited') {
		text = cell.effect === 'allow' ? '继承允许' : '继承拒绝'
		color = cell.effect === 'allow' ? 'teal' : 'pink'
		variant = 'outline'
		tooltip = cell.sourceLabel
	}

	const content = (
		<Box
			title={tooltip}
			style={{
				display: 'inline-flex',
				alignItems: 'center',
				justifyContent: 'center',
				padding: '2px 8px',
				borderRadius: 'var(--mantine-radius-sm)',
				minWidth: 64,
			}}
		>
			<Badge
				size="sm"
				color={color}
				variant={variant === 'subtle' ? 'transparent' : variant}
				style={{ textTransform: 'none' }}
			>
				{text}
			</Badge>
		</Box>
	)

	if (!writable) return content

	return (
		<UnstyledButton
			type="button"
			title={tooltip}
			aria-label={`${roleName} ${actionName}: ${text}`}
			onClick={onClick}
			style={{
				width: '100%',
				display: 'flex',
				justifyContent: 'center',
				borderRadius: 'var(--mantine-radius-sm)',
				cursor: 'pointer',
			}}
		>
			{content}
		</UnstyledButton>
	)
}
