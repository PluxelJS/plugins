import { m } from '#i18n'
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
import { usePermissionLocale, grantsQuery } from './manager.scope.ts'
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
	const locale = usePermissionLocale()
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
		const items: { value: string; label: string }[] = [
			{ value: GLOBAL_SCOPE_FILTER, label: m.global_only({}, { locale }) },
		]
		for (const scopeId of [...presentIds].sort()) {
			const meta = scopeMap.get(scopeId)
			const display = scopeDisplayLabel(scopeId, scopeMap, locale)
			const optionLabel = meta
				? meta.label && display === meta.label
					? `${meta.label} (${meta.key})`
					: display
				: scopeId
			items.push({ value: scopeId, label: optionLabel })
		}
		return items
	}, [directGrants, inheritedGrants, scopeMap, locale])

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
				(meta?.label?.toLowerCase().includes(needle) ?? false) ||
				row.selector.some(
					(t) =>
						t.key.toLowerCase().includes(needle) ||
						scopeDisplayLabel(termScopeId(t), scopeMap, locale).toLowerCase().includes(needle) ||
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
				(meta?.description.toLowerCase().includes(needle) ?? false) ||
				(meta?.label?.toLowerCase().includes(needle) ?? false)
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
							aria-label={m.select_pattern({ pattern: row.pattern }, { locale })}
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
									{m.offline({}, { locale })}
								</Badge>
							)}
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
						{meta?.label && (
							<Text size="xs" fw={600}>
								{meta.label}
							</Text>
						)}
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
						title={writable && !isRemoved ? m.toggle_allow_or_deny({}, { locale }) : undefined}
						style={{
							cursor: writable && !isRemoved ? 'pointer' : undefined,
						}}
						onClick={() => {
							if (!writable || isRemoved) return
							updateRow(row, { effect: row.effect === 'allow' ? 'deny' : 'allow' })
						}}
					>
						{row.effect === 'allow' ? m.allow({}, { locale }) : m.deny({}, { locale })}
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
									title={m.revert_rule_edit({}, { locale })}
									aria-label={m.revert_edit({}, { locale })}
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
									title={m.copy_one_rule({}, { locale })}
									aria-label={m.copy_rule({}, { locale })}
									onClick={() => duplicateRow(row)}
								>
									<IconCopy size={12} />
								</ActionIcon>
							)}
							<ActionIcon
								size="xs"
								variant="subtle"
								color={isRemoved ? 'blue' : 'red'}
								title={
									isRemoved
										? m.restore_single_rule({}, { locale })
										: row.localId
											? m.remove_staged_rule({}, { locale })
											: m.mark_for_revocation({}, { locale })
								}
								aria-label={
									isRemoved ? m.restore_rule({}, { locale }) : m.revoke_rule({}, { locale })
								}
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
							<Text size="xs">{m.rule_snapshot_truncated({}, { locale })}</Text>
							<Button
								size="compact-xs"
								variant={serverLookupOpen ? 'filled' : 'light'}
								color="yellow"
								onClick={() => setServerLookupOpen((v) => !v)}
							>
								{serverLookupOpen
									? m.close_server_search({}, { locale })
									: m.exact_server_search({}, { locale })}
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
						placeholder={m.filter_grants({}, { locale })}
						leftSection={<IconSearch size={13} />}
						value={search}
						onChange={({ currentTarget }) => setSearch(currentTarget.value)}
						style={{ flex: 1, minWidth: 170, maxWidth: 280 }}
					/>
					<Select
						size="xs"
						placeholder={m.all_plugins({}, { locale })}
						aria-label={m.filter_by_plugin({}, { locale })}
						clearable
						searchable
						w={148}
						data={pluginOptions}
						value={pluginFilter}
						onChange={setPluginFilter}
					/>
					<Select
						size="xs"
						placeholder={m.all_contexts({}, { locale })}
						aria-label={m.filter_by_scope({}, { locale })}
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
							{ label: m.all({}, { locale }), value: 'all' },
							{ label: m.allow({}, { locale }), value: 'allow' },
							{ label: m.deny({}, { locale }), value: 'deny' },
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
							{m.staged_only({}, { locale })}
						</Badge>
					)}
				</Group>
				<Group gap="xs" wrap="nowrap">
					<Switch
						size="xs"
						label={m.group_by_plugin({}, { locale })}
						checked={groupByPlugin}
						onChange={({ currentTarget }) => setGroupByPlugin(currentTarget.checked)}
					/>
					{inheritedGrants.length > 0 && (
						<Switch
							size="xs"
							label={m.show_inherited_rules({ length: inheritedGrants.length }, { locale })}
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
								{m.selected_rule_count({ count: activeSelectedRows.length }, { locale })}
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
								{m.set_allow({}, { locale })}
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
								{m.set_deny({}, { locale })}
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
											{m.add_context_in_bulk({}, { locale })}
										</Button>
									</Popover.Target>
									<Popover.Dropdown>
										<Stack gap="xs">
											<Text size="xs" fw={600}>
												{m.add_context_to_rules({ count: activeSelectedRows.length }, { locale })}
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
													{m.cancel({}, { locale })}
												</Button>
												<Button
													size="compact-xs"
													disabled={normalizeSelector(bulkScopeDraft).length === 0}
													onClick={() => {
														const extra = normalizeSelector(bulkScopeDraft)
														if (extra.length > 0) {
															onUseContext?.(extra, scopeText(extra, scopeMap, locale))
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
													{m.append({}, { locale })}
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
										{m.set_expiration_in_bulk({}, { locale })}
									</Button>
								</Popover.Target>
								<Popover.Dropdown>
									<Stack gap="xs">
										<Text size="xs" fw={600}>
											{m.set_selected_expiration({}, { locale })}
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
												{m.cancel({}, { locale })}
											</Button>
											<Button
												size="compact-xs"
												onClick={() => {
													try {
														const expiresAt = resolveExpirySelection(
															bulkExpiryPreset,
															bulkExpiryMinutes,
															locale,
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
												{m.apply({}, { locale })}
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
											{m.copy_to_other_roles({}, { locale })}
										</Button>
									</Popover.Target>
									<Popover.Dropdown>
										<Stack gap="xs">
											<Text size="xs" fw={600}>
												{m.copy_selected_rules({}, { locale })}
											</Text>
											<Select
												size="xs"
												placeholder={m.select_target_role({}, { locale })}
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
													{m.cancel({}, { locale })}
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
													{m.copy({}, { locale })}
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
								{m.revoke_in_bulk({}, { locale })}
							</Button>
						</Group>
						<Button
							size="compact-xs"
							variant="subtle"
							color="gray"
							onClick={() => setSelectedKeys(new Set())}
						>
							{m.clear_selection({}, { locale })}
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
										aria-label={m.select_all_rules({}, { locale })}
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
							<Table.Th>{m.permission_node({}, { locale })}</Table.Th>
							<Table.Th w={86}>{m.effect({}, { locale })}</Table.Th>
							<Table.Th>{m.context({}, { locale })}</Table.Th>
							<Table.Th w={116}>{m.expiration({}, { locale })}</Table.Th>
							<Table.Th w={110} ta="right">
								{m.actions({}, { locale })}
							</Table.Th>
						</Table.Tr>
					</Table.Thead>
					<Table.Tbody>
						{filteredDirect.length === 0 && filteredInherited.length === 0 && (
							<Table.Tr>
								<Table.Td colSpan={writable ? 6 : 5}>
									<Text size="sm" c="dimmed" ta="center" py="md">
										{directGrants.length === 0 && inheritedGrants.length === 0
											? m.no_grant_rows({}, { locale })
											: m.grant_filter_empty({}, { locale })}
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
										label={m.direct_rules({}, { locale })}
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
								roleNameMap.get(`role:${entry.fromRoleId}`) ??
								m.source_role_number({ fromRoleId: entry.fromRoleId }, { locale })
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
													{m.from_role({}, { locale }) + ' '}
													{fromName}
												</Badge>
											</Group>
											{meta?.label && (
												<Text size="xs" fw={600}>
													{meta.label}
												</Text>
											)}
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
											{g.effect === 'allow' ? m.allow({}, { locale }) : m.deny({}, { locale })}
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
													{m.override_allow({}, { locale })}
												</Button>
												<Button
													size="compact-xs"
													variant="subtle"
													color="red"
													onClick={() => overrideInherited(entry, 'deny')}
												>
													{m.override_deny({}, { locale })}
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
										label={m.inherited_rules({}, { locale })}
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
	const locale = usePermissionLocale()
	return (
		<Group justify="space-between" align="center" gap="xs" wrap="wrap">
			<Text size="xs" c="dimmed">
				{label ? `${label}：` : ''}
				{showAll
					? m.all_rows_shown({ totalItems }, { locale })
					: m.page_counter({ page, totalPages, totalItems }, { locale })}
			</Text>
			<Group gap={6} wrap="nowrap">
				{!showAll && (
					<>
						<Button size="compact-xs" variant="default" disabled={page <= 1} onClick={onPrev}>
							{m.previous_page({}, { locale })}
						</Button>
						<Button
							size="compact-xs"
							variant="default"
							disabled={page >= totalPages}
							onClick={onNext}
						>
							{m.next_page({}, { locale })}
						</Button>
					</>
				)}
				<Button size="compact-xs" variant="subtle" onClick={onToggleShowAll}>
					{showAll ? m.show_pages({ CLIENT_PAGE_SIZE }, { locale }) : m.show_all({}, { locale })}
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
	const locale = usePermissionLocale()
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
							placeholder={m.filter_by_plugin({}, { locale })}
							clearable
							searchable
							w={160}
							data={pluginOptions}
							value={defInput}
							onChange={setDefInput}
						/>
						<Select
							size="xs"
							placeholder={m.effect({}, { locale })}
							clearable
							w={96}
							data={[
								{ value: 'allow', label: m.allow({}, { locale }) },
								{ value: 'deny', label: m.deny({}, { locale }) },
							]}
							value={effectInput}
							onChange={setEffectInput}
						/>
						<TextInput
							size="xs"
							placeholder={m.action_prefix_placeholder({}, { locale })}
							value={prefixInput}
							onChange={({ currentTarget }) => setPrefixInput(currentTarget.value)}
							style={{ flex: 1, minWidth: 160 }}
						/>
						<Button type="submit" size="xs" variant="light">
							{m.query_server_rules({}, { locale })}
						</Button>
					</Group>
				</form>
				<PageStatus query={query} page={cursorState} />
				{query.data && (
					<Stack gap={4}>
						{query.data.items.length === 0 ? (
							<Text size="xs" c="dimmed">
								{m.no_server_rules({}, { locale })}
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
												{grant.effect === 'allow'
													? m.allow({}, { locale })
													: m.deny({}, { locale })}
											</Badge>
											<Text size="xs" c="dimmed" truncate>
												{scopeText(grant.selector, scopeMap, locale)}
											</Text>
										</Group>
										{writable && (
											<Button
												size="compact-xs"
												variant="subtle"
												color={revoked ? 'blue' : 'red'}
												onClick={() => stageRevokeServerGrant(grant)}
											>
												{revoked
													? m.undo_pending_deletion({}, { locale })
													: m.mark_for_revocation({}, { locale })}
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
