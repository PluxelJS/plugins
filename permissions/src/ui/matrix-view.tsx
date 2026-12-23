import type { Perm } from '@pluxel/services/permissions'
import { m } from '#i18n/messages'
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
import {
	ALL_PERMISSIONS_DEFINITION,
	type PermissionCatalogAction,
	type PermissionOwnerPolicy,
	type PermissionScope,
	type PermissionScopeSelectorDto,
} from '../contracts.ts'
import { usePermissionLocale, multiRolePoliciesQuery } from './manager.scope.ts'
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
	compareNatural,
	comparePermissionPattern,
	formatGrantDefinitionKey,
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
			readonly effect: Perm.ActionEffect
			readonly row: ProjectedGrantRow
			readonly staged: boolean
	  }
	| {
			readonly kind: 'inherited'
			readonly effect: Perm.ActionEffect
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
	readonly actions: readonly PermissionCatalogAction[]
	readonly scopes: readonly PermissionScope[]
	readonly draft: StagingDraft
	readonly writable: boolean
	readonly refresh: number
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: PermissionScopeSelectorDto, label: string): void
	readonly initialViewFilter?: MatrixViewFilter
	onDraftChange(next: StagingDraft): void
}) {
	const locale = usePermissionLocale()
	const activeRoles = useMemo(
		() =>
			roles
				.filter((r) => r.status !== 'removed')
				.sort((a, b) => {
					if (a.isBase !== b.isBase) return a.isBase ? 1 : -1
					return (b.rank ?? -1) - (a.rank ?? -1) || compareNatural(a.name, b.name)
				}),
		[roles],
	)

	const defaultRoleKeys = useMemo(() => activeRoles.slice(0, 6).map((r) => r.key), [activeRoles])

	const [chosenRoleKeys, setChosenRoleKeys] = useState<string[] | null>(null)
	const [targetSelector, setTargetSelector] = useState<PermissionScopeSelectorDto>([])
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
			.sort(([, a], [, b]) => compareNatural(a, b))
			.map(([value, label]) => ({ value, label }))
	}, [actions])

	function resolveCell(role: ProjectedRole, action: PermissionCatalogAction): MatrixCellState {
		const projected = projectedByRoleKey.get(role.key)
		if (!projected) return { kind: 'unset' }
		const defKey = formatPluginDefinitionReference(action.definition)

		// 1. Exact direct grant matching (definition, exact action pattern, exact targetSelector)
		const exactDirect = projected.directGrants.find(
			(row) =>
				row.status !== 'removed' &&
				formatGrantDefinitionKey(row.definition) === defKey &&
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
				(row.definition === ALL_PERMISSIONS_DEFINITION ||
					formatGrantDefinitionKey(row.definition) === defKey) &&
				row.pattern !== action.action &&
				patternMatchesAction(row.pattern, action.action) &&
				selectorsEqual(row.selector, normalizedTarget),
		)
		if (wildcardDirect) {
			return {
				kind: 'inherited',
				effect: wildcardDirect.effect,
				sourceLabel: m.wildcard_pattern({ pattern: wildcardDirect.pattern }, { locale }),
			}
		}

		// 3. Inherited grants matching action & selector
		const inherited = projected.inheritedGrants.find(
			(entry) =>
				(entry.grant.definition === ALL_PERMISSIONS_DEFINITION ||
					formatGrantDefinitionKey(entry.grant.definition) === defKey) &&
				patternMatchesAction(entry.grant.pattern, action.action) &&
				(entry.grant.selector.length === 0 ||
					selectorsEqual(entry.grant.selector, normalizedTarget)),
		)
		if (inherited) {
			const fromName =
				roleNameMap.get(`role:${inherited.fromRoleId}`) ??
				m.source_role_number({ fromRoleId: inherited.fromRoleId }, { locale })
			return {
				kind: 'inherited',
				effect: inherited.grant.effect,
				sourceLabel: m.inherited_from_role({ fromName }, { locale }),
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
				rows: { action: PermissionCatalogAction; cells: MatrixCellState[] }[]
			}
		>()
		for (const action of actions) {
			const defKey = formatPluginDefinitionReference(action.definition)
			if (pluginFilter && defKey !== pluginFilter) continue
			if (
				needle &&
				!action.action.toLowerCase().includes(needle) &&
				!action.label?.toLowerCase().includes(needle) &&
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
		return [...groups.entries()]
			.sort(([, a], [, b]) => compareNatural(a.label, b.label))
			.map(
				([defKey, group]) =>
					[
						defKey,
						{
							...group,
							rows: [...group.rows].sort((a, b) =>
								comparePermissionPattern(a.action.action, b.action.action),
							),
						},
					] as const,
			)
	}, [
		actions,
		pluginFilter,
		needle,
		selectedRoles,
		viewFilter,
		projectedByRoleKey,
		normalizedTarget,
		roleNameMap,
		locale,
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

	function cycleCell(role: ProjectedRole, action: PermissionCatalogAction, cell: MatrixCellState) {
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
							placeholder={m.select_comparison_roles({}, { locale })}
							aria-label={m.compare_roles({}, { locale })}
							data={activeRoles.map((r) => ({
								value: r.key,
								label: r.isBase
									? m.base_role_name({ name: r.name }, { locale })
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
									{m.top_six_ranks({}, { locale })}
								</Button>
							)}
							{functionalRoleKeys.length > 0 && (
								<Button
									size="compact-xs"
									variant="default"
									onClick={() => setChosenRoleKeys(functionalRoleKeys)}
								>
									{m.functional_roles({}, { locale })}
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
									{m.include_base_role({}, { locale })}
								</Button>
							)}
						</Group>
					</Group>

					<Group justify="space-between" align="center" wrap="wrap" gap="xs">
						<Group gap="xs" align="center" wrap="wrap">
							<TextInput
								size="xs"
								type="search"
								placeholder={m.filter_matrix_actions({}, { locale })}
								leftSection={<IconSearch size={13} />}
								value={search}
								onChange={({ currentTarget }) => setSearch(currentTarget.value)}
								w={190}
							/>
							<Select
								size="xs"
								placeholder={m.all_plugins({}, { locale })}
								aria-label={m.filter_by_plugin({}, { locale })}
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
									{ label: m.all({}, { locale }), value: 'all' },
									{ label: m.configured({}, { locale }), value: 'configured' },
									{ label: m.differences_only({}, { locale }), value: 'diff' },
								]}
							/>
							{groupedActions.length > 1 && (
								<Button
									size="compact-xs"
									variant="subtle"
									onClick={() => setAllGroupsExpanded(!allExpanded)}
								>
									{allExpanded ? m.collapse_all({}, { locale }) : m.expand_all({}, { locale })}
								</Button>
							)}
						</Group>

						<Group gap="xs" align="center" wrap="wrap">
							<Text size="xs" c="dimmed" fw={500}>
								{m.target_context({}, { locale })}
							</Text>
							<ContextChipsEditor
								value={targetSelector}
								scopes={scopes}
								recentContexts={recentContexts}
								onUseContext={onUseContext}
								onChange={setTargetSelector}
								emptyLabel={m.global({}, { locale })}
							/>
						</Group>
					</Group>
					{writable && (
						<Text size="11px" c="dimmed">
							{m.matrix_edit_help({}, { locale })}
						</Text>
					)}
				</Stack>
			</Paper>

			<PageStatus query={policiesQuery} />

			<Box style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
				{selectedRoles.length === 0 ? (
					<Paper withBorder p="lg">
						<Text size="sm" c="dimmed" ta="center">
							{m.select_matrix_role({}, { locale })}
						</Text>
					</Paper>
				) : groupedActions.length === 0 ? (
					<Paper withBorder p="lg">
						<Text size="sm" c="dimmed" ta="center">
							{viewFilter === 'diff'
								? m.no_matrix_differences({}, { locale })
								: viewFilter === 'configured'
									? m.no_configured_actions({}, { locale })
									: m.no_matching_actions({}, { locale })}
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
									{m.permission_actions({}, { locale })}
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
												{role.isBase
													? m.base({}, { locale })
													: role.rank !== null
														? `R${role.rank}`
														: m.functional({}, { locale })}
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
		readonly action: PermissionCatalogAction
		readonly cells: readonly MatrixCellState[]
	}[]
	readonly expanded: boolean
	readonly selectedRoles: readonly ProjectedRole[]
	readonly writable: boolean
	onToggle(): void
	onCycle(role: ProjectedRole, action: PermissionCatalogAction, cell: MatrixCellState): void
}) {
	const locale = usePermissionLocale()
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
									{action.label !== undefined ? (
										<Text size="xs" fw={600} title={action.action}>
											{action.label}
										</Text>
									) : (
										<Code fz="xs">{action.action}</Code>
									)}
									<Badge
										size="xs"
										variant="dot"
										color={action.defaultEffect === 'allow' ? 'green' : 'gray'}
									>
										{m.default_effect(
											{
												effect:
													action.defaultEffect === 'allow'
														? m.allow({}, { locale })
														: m.deny({}, { locale }),
											},
											{ locale },
										)}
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
	const locale = usePermissionLocale()
	let text = '—'
	let color: string = 'gray'
	let variant: 'filled' | 'light' | 'outline' | 'subtle' = 'subtle'
	let tooltip: string = m.no_direct_rule({}, { locale })

	if (cell.kind === 'direct') {
		text = cell.effect === 'allow' ? m.allow({}, { locale }) : m.deny({}, { locale })
		color = cell.effect === 'allow' ? 'green' : 'red'
		variant = cell.staged ? 'filled' : 'light'
		tooltip = cell.staged
			? m.unsaved_direct_rule({}, { locale })
			: m.direct_rule_toggle({}, { locale })
	} else if (cell.kind === 'inherited') {
		text =
			cell.effect === 'allow' ? m.inherited_allow({}, { locale }) : m.inherited_deny({}, { locale })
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
