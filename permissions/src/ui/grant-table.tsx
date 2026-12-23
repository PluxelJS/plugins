import type { Perm } from '@pluxel/services/permissions'
import { m } from '#i18n/messages'
import {
	Alert,
	Badge,
	Box,
	Button,
	Checkbox,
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
} from '@mantine/core'
import { useEffect, useMemo, useState } from 'react'
import {
	ALL_PERMISSIONS_DEFINITION,
	type PermissionCatalogAction,
	type PermissionChangeOwner,
	type PermissionInheritedGrant,
	type PermissionScope,
	type PermissionScopeSelectorDto,
} from '../contracts.ts'
import { ExpirySelectControl, resolveExpirySelection } from './expiry-picker.tsx'
import { DirectGrantRow, GrantPluginGroupRows, InheritedGrantRow } from './grant-table/rows.tsx'
import {
	CLIENT_PAGE_SIZE,
	ClientPaginationBar,
	TruncatedServerGrantsLookup,
} from './grant-table/server-lookup.tsx'
import { usePermissionLocale } from './manager.scope.ts'
import { ScopeInput, type RecentContextPreset } from './scope-input.tsx'
import {
	mergeSelectorTerms,
	normalizeSelector,
	ownerRefKey,
	selectorsEqual,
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
	compareNatural,
	comparePermissionPattern,
	formatGrantDefinitionKey,
	IconSearch,
	patternMatchesCatalog,
	scopeDisplayLabel,
	scopeLabelMap,
	scopeText,
	shortDefinitionLabel,
	termScopeId,
} from './support.tsx'

export { ClientPaginationBar } from './grant-table/server-lookup.tsx'

const SMART_INHERITED_THRESHOLD = 40
const GLOBAL_SCOPE_FILTER = '__global__'

function patternCoversPattern(covering: string, covered: string): boolean {
	if (covering === covered || covering === '*') return true
	if (covering.endsWith('.*')) {
		return covered.startsWith(covering.slice(0, -1))
	}
	return false
}

function canDirectGrantOverrideInherited(
	direct: ProjectedGrantRow,
	entry: PermissionInheritedGrant,
	owner: PermissionChangeOwner,
	rolesById: ReadonlyMap<number, ProjectedRole>,
	ownerRole: ProjectedRole | undefined,
	now: number,
): boolean {
	if (direct.status === 'removed') return false
	if (direct.expiresAt !== null && direct.expiresAt <= now) return false
	if (
		direct.definition !== ALL_PERMISSIONS_DEFINITION &&
		formatGrantDefinitionKey(direct.definition) !== formatGrantDefinitionKey(entry.grant.definition)
	) {
		return false
	}
	if (!patternCoversPattern(direct.pattern, entry.grant.pattern)) return false
	if (direct.selector.length > 0 && !selectorsEqual(direct.selector, entry.grant.selector)) {
		return false
	}
	if (owner.kind === 'subject') return true
	const fromRole = rolesById.get(entry.fromRoleId)
	if (fromRole?.isBase) return true
	const ownerRank = ownerRole?.rank ?? 0
	const fromRank = fromRole?.rank ?? 0
	if (ownerRank > fromRank) return true
	if (ownerRank === fromRank) {
		return direct.effect === 'deny' || direct.effect === entry.grant.effect
	}
	return false
}

function inheritedEntryKey(entry: PermissionInheritedGrant): string {
	return `inherited:${entry.fromRoleId}:${entry.grant.grantId}`
}

type UnifiedGrantItem =
	| {
			readonly kind: 'direct'
			readonly key: string
			readonly row: ProjectedGrantRow
			readonly overridesInherited: boolean
	  }
	| {
			readonly kind: 'inherited'
			readonly key: string
			readonly entry: PermissionInheritedGrant
			readonly overriddenBy: ProjectedGrantRow | undefined
	  }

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
	readonly actions: readonly PermissionCatalogAction[]
	readonly scopes: readonly PermissionScope[]
	readonly roles: readonly ProjectedRole[]
	readonly roleNameMap: ReadonlyMap<string, string>
	readonly draft: StagingDraft
	readonly writable: boolean
	readonly refresh?: number
	readonly truncated?: boolean
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: PermissionScopeSelectorDto, label: string): void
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
	const [now, setNow] = useState(Date.now)

	const hasTemporaryDirect = directGrants.some((row) => row.expiresAt !== null)
	useEffect(() => {
		if (!hasTemporaryDirect) return
		const timer = setInterval(() => setNow(Date.now()), 5_000)
		return () => clearInterval(timer)
	}, [hasTemporaryDirect])

	// Client pagination
	const [page, setPage] = useState(1)
	const [showAll, setShowAll] = useState(false)

	// Server fallback search when truncated
	const [serverLookupOpen, setServerLookupOpen] = useState(false)

	// Bulk popovers
	const [bulkScopeOpen, setBulkScopeOpen] = useState(false)
	const [bulkScopeDraft, setBulkScopeDraft] = useState<PermissionScopeSelectorDto>([])
	const [bulkExpiryOpen, setBulkExpiryOpen] = useState(false)
	const [bulkExpiryPreset, setBulkExpiryPreset] = useState('permanent')
	const [bulkExpiryMinutes, setBulkExpiryMinutes] = useState<number | string>(60)
	const [bulkCopyOpen, setBulkCopyOpen] = useState(false)
	const [bulkCopyTarget, setBulkCopyTarget] = useState<string | null>(null)

	// Reset per-owner transient UI state when switching entities
	useEffect(() => {
		setShowInheritedOverride(null)
		setSelectedKeys(new Set())
		setPage(1)
		setShowAll(false)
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
			const defKey = formatGrantDefinitionKey(g.definition)
			seen.set(defKey, shortDefinitionLabel(g.definition, locale))
		}
		for (const ig of inheritedGrants) {
			const defKey = formatGrantDefinitionKey(ig.grant.definition)
			seen.set(defKey, shortDefinitionLabel(ig.grant.definition, locale))
		}
		return [...seen.entries()]
			.sort(([, a], [, b]) => compareNatural(a, b))
			.map(([value, label]) => ({ value, label }))
	}, [directGrants, inheritedGrants, locale])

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
		const scopedItems: { value: string; label: string }[] = []
		for (const scopeId of presentIds) {
			const meta = scopeMap.get(scopeId)
			const display = scopeDisplayLabel(scopeId, scopeMap, locale)
			const optionLabel = meta
				? meta.label && display === meta.label
					? `${meta.label} (${meta.key})`
					: display
				: scopeId
			scopedItems.push({ value: scopeId, label: optionLabel })
		}
		scopedItems.sort((a, b) => compareNatural(a.label, b.label) || compareNatural(a.value, b.value))
		items.push(...scopedItems)
		return items
	}, [directGrants, inheritedGrants, scopeMap, locale])

	const needle = search.trim().toLowerCase()

	// Reset page numbers whenever filter inputs change
	useEffect(() => {
		setPage(1)
	}, [needle, pluginFilter, scopeFilter, effectFilter, stagedOnly, showInherited])

	const matchesScopeFilter = (selector: PermissionScopeSelectorDto) => {
		if (!scopeFilter) return true
		if (scopeFilter === GLOBAL_SCOPE_FILTER) return selector.length === 0
		return selector.some((t) => termScopeId(t) === scopeFilter)
	}

	const filteredDirect = useMemo(
		() =>
			directGrants.filter((row) => {
				if (stagedOnly && row.status === 'clean') return false
				const defKey = formatGrantDefinitionKey(row.definition)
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
			}),
		[
			directGrants,
			stagedOnly,
			pluginFilter,
			effectFilter,
			scopeFilter,
			needle,
			actionMap,
			scopeMap,
			locale,
		],
	)

	const filteredInherited = useMemo(() => {
		if (!showInherited || stagedOnly) return []
		return inheritedGrants.filter((entry) => {
			const g = entry.grant
			const defKey = formatGrantDefinitionKey(g.definition)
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

	const rolesById = useMemo(() => {
		const map = new Map<number, ProjectedRole>()
		for (const role of roles) {
			if (role.roleId !== null) map.set(role.roleId, role)
		}
		return map
	}, [roles])

	const ownerRole = useMemo(() => {
		if (owner.kind === 'role') return rolesById.get(owner.roleId)
		if (owner.kind === 'new-role') return roles.find((r) => r.refId === owner.ref)
		return undefined
	}, [owner, rolesById, roles])

	// Map each inherited grant to the highest-specificity direct grant overriding it,
	// and track which direct grants actively override at least one inherited rule.
	const { overriddenInheritedMap, overridingDirectKeys } = useMemo(() => {
		const overriddenMap = new Map<string, ProjectedGrantRow>()
		const overridingKeys = new Set<string>()
		for (const entry of inheritedGrants) {
			let winner: ProjectedGrantRow | undefined
			let winnerIsExact = false
			for (const direct of directGrants) {
				if (!canDirectGrantOverrideInherited(direct, entry, owner, rolesById, ownerRole, now)) {
					continue
				}
				const isExact =
					direct.pattern === entry.grant.pattern &&
					selectorsEqual(direct.selector, entry.grant.selector)
				if (!winner || (isExact && !winnerIsExact)) {
					winner = direct
					winnerIsExact = isExact
				}
			}
			if (winner) {
				overriddenMap.set(inheritedEntryKey(entry), winner)
				overridingKeys.add(winner.rowKey)
			}
		}
		return { overriddenInheritedMap: overriddenMap, overridingDirectKeys: overridingKeys }
	}, [directGrants, inheritedGrants, owner, rolesById, ownerRole, now])

	// Merge direct and inherited rows into a single sorted list so overrides sit immediately above
	// the inherited rule they supersede.
	const unifiedEntries = useMemo<readonly UnifiedGrantItem[]>(() => {
		const items: UnifiedGrantItem[] = [
			...filteredDirect.map((row): UnifiedGrantItem => ({
				kind: 'direct',
				key: row.rowKey,
				row,
				overridesInherited: overridingDirectKeys.has(row.rowKey),
			})),
			...filteredInherited.map((entry): UnifiedGrantItem => {
				const key = inheritedEntryKey(entry)
				return {
					kind: 'inherited',
					key,
					entry,
					overriddenBy: overriddenInheritedMap.get(key),
				}
			}),
		]
		const entryMeta = (item: UnifiedGrantItem) => {
			if (item.kind === 'direct') {
				return {
					definition: item.row.definition,
					pattern: item.row.pattern,
					selector: item.row.selector,
					effect: item.row.effect,
				}
			}
			return {
				definition: item.entry.grant.definition,
				pattern: item.entry.grant.pattern,
				selector: item.entry.grant.selector,
				effect: item.entry.grant.effect,
			}
		}
		return items.sort((a, b) => {
			const ma = entryMeta(a)
			const mb = entryMeta(b)
			const pluginDiff = compareNatural(
				shortDefinitionLabel(ma.definition, locale),
				shortDefinitionLabel(mb.definition, locale),
			)
			if (pluginDiff !== 0) return pluginDiff
			const refDiff = compareNatural(
				formatGrantDefinitionKey(ma.definition),
				formatGrantDefinitionKey(mb.definition),
			)
			if (refDiff !== 0) return refDiff
			const patternDiff = comparePermissionPattern(ma.pattern, mb.pattern)
			if (patternDiff !== 0) return patternDiff
			const scopedDiff = (ma.selector.length > 0 ? 1 : 0) - (mb.selector.length > 0 ? 1 : 0)
			if (scopedDiff !== 0) return scopedDiff
			const scopeDiff = compareNatural(
				scopeText(ma.selector, scopeMap, locale),
				scopeText(mb.selector, scopeMap, locale),
			)
			if (scopeDiff !== 0) return scopeDiff
			// Direct rules always sit immediately before inherited rules for the same node + context
			if (a.kind !== b.kind) return a.kind === 'direct' ? -1 : 1
			if (a.kind === 'direct' && b.kind === 'direct') {
				if (ma.effect !== mb.effect) return ma.effect === 'allow' ? -1 : 1
				return compareNatural(a.key, b.key)
			}
			if (a.kind === 'inherited' && b.kind === 'inherited') {
				const fromDiff = compareNatural(
					roleNameMap.get(`role:${a.entry.fromRoleId}`) ?? String(a.entry.fromRoleId),
					roleNameMap.get(`role:${b.entry.fromRoleId}`) ?? String(b.entry.fromRoleId),
				)
				if (fromDiff !== 0) return fromDiff
				if (ma.effect !== mb.effect) return ma.effect === 'allow' ? -1 : 1
				return a.entry.grant.grantId - b.entry.grant.grantId
			}
			return compareNatural(a.key, b.key)
		})
	}, [
		filteredDirect,
		filteredInherited,
		overriddenInheritedMap,
		overridingDirectKeys,
		scopeMap,
		locale,
		roleNameMap,
	])

	// Client pagination slice over the unified list
	const totalPages = Math.max(1, Math.ceil(unifiedEntries.length / CLIENT_PAGE_SIZE))
	const safePage = Math.min(page, totalPages)
	const visibleEntries = useMemo(() => {
		if (showAll || unifiedEntries.length <= CLIENT_PAGE_SIZE) return unifiedEntries
		const start = (safePage - 1) * CLIENT_PAGE_SIZE
		return unifiedEntries.slice(start, start + CLIENT_PAGE_SIZE)
	}, [unifiedEntries, showAll, safePage])

	const groupedVisibleEntries = useMemo(() => {
		if (!groupByPlugin) return null
		const groups = new Map<string, { label: string; items: UnifiedGrantItem[] }>()
		for (const item of visibleEntries) {
			const definition = item.kind === 'direct' ? item.row.definition : item.entry.grant.definition
			const defKey = formatGrantDefinitionKey(definition)
			let group = groups.get(defKey)
			if (!group) {
				group = { label: shortDefinitionLabel(definition, locale), items: [] }
				groups.set(defKey, group)
			}
			group.items.push(item)
		}
		return [...groups.entries()].sort(([, a], [, b]) => compareNatural(a.label, b.label))
	}, [groupByPlugin, visibleEntries])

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
			readonly effect?: Perm.ActionEffect
			readonly selector?: PermissionScopeSelectorDto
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

	function overrideInherited(entry: PermissionInheritedGrant, effect: Perm.ActionEffect) {
		const targetDefKey = formatGrantDefinitionKey(entry.grant.definition)
		const exactDirect = directGrants.find(
			(row) =>
				formatGrantDefinitionKey(row.definition) === targetDefKey &&
				row.pattern === entry.grant.pattern &&
				selectorsEqual(row.selector, entry.grant.selector),
		)
		if (exactDirect) {
			if (exactDirect.localId) {
				onDraftChange(stageUpdateAddedGrant(draft, exactDirect.localId, { effect }))
				return
			}
			if (exactDirect.baseline) {
				const restored =
					exactDirect.status === 'removed'
						? undoGrantChange(draft, exactDirect.baseline.grantId)
						: draft
				onDraftChange(stageUpdateGrant(restored, exactDirect.baseline, { effect }))
				return
			}
		}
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

	function renderGrantItem(item: UnifiedGrantItem) {
		if (item.kind === 'direct') {
			const { row, overridesInherited } = item
			const meta = actionMap.get(actionLookupKey(row.definition, row.pattern))
			const isOffline =
				actions.length > 0 && !patternMatchesCatalog(row.definition, row.pattern, actions)
			return (
				<DirectGrantRow
					key={row.rowKey}
					row={row}
					meta={meta}
					isOffline={isOffline}
					overridesInherited={overridesInherited}
					writable={writable}
					selected={selectedKeys.has(row.rowKey)}
					groupByPlugin={groupByPlugin}
					scopes={scopes}
					recentContexts={recentContexts}
					onUseContext={onUseContext}
					onToggleSelect={() => toggleSelectRow(row.rowKey)}
					onUpdate={(patch) => updateRow(row, patch)}
					onUndoEdit={() =>
						row.grantId !== null && onDraftChange(undoGrantChange(draft, row.grantId))
					}
					onDuplicate={() => duplicateRow(row)}
					onRevokeOrUndo={() => revokeOrUndoRow(row)}
				/>
			)
		}
		const { entry, overriddenBy } = item
		const g = entry.grant
		const meta = actionMap.get(actionLookupKey(g.definition, g.pattern))
		const fromName =
			roleNameMap.get(`role:${entry.fromRoleId}`) ??
			m.source_role_number({ fromRoleId: entry.fromRoleId }, { locale })
		return (
			<InheritedGrantRow
				key={item.key}
				entry={entry}
				meta={meta}
				fromName={fromName}
				scopes={scopes}
				writable={writable}
				groupByPlugin={groupByPlugin}
				overriddenBy={overriddenBy}
				onJumpToRole={onJumpToRole}
				onOverride={(effect) => overrideInherited(entry, effect)}
			/>
		)
	}

	return (
		<Stack gap="xs" style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
			{/* Truncated Server-Search Fallback */}
			{truncated && owner.kind !== 'new-role' && (
				<Alert color="yellow" py={6} px="xs" style={{ flexShrink: 0 }}>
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
			<Group
				justify="space-between"
				gap="xs"
				wrap="wrap"
				data-testid="grant-filter-bar"
				style={{ flexShrink: 0 }}
			>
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
				<Paper
					withBorder
					px="sm"
					py={6}
					bg="var(--mantine-color-blue-light)"
					style={{ flexShrink: 0 }}
				>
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
			<Box
				data-testid="grant-table-scroll"
				style={{
					flex: 1,
					minHeight: 0,
					overflow: 'auto',
					border: '1px solid var(--mantine-color-default-border)',
					borderRadius: 'var(--mantine-radius-sm)',
				}}
			>
				<Table
					verticalSpacing={6}
					horizontalSpacing="xs"
					highlightOnHover
					style={{ minWidth: 660, borderCollapse: 'separate', borderSpacing: 0 }}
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
						{unifiedEntries.length === 0 && (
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

						{groupedVisibleEntries
							? groupedVisibleEntries.map(([defKey, group]) => {
									const collapsed = collapsedPlugins.has(defKey)
									return (
										<GrantPluginGroupRows
											key={defKey}
											label={group.label}
											count={group.items.length}
											collapsed={collapsed}
											colSpan={writable ? 6 : 5}
											onToggle={() => togglePluginCollapse(defKey)}
										>
											{!collapsed && group.items.map(renderGrantItem)}
										</GrantPluginGroupRows>
									)
								})
							: visibleEntries.map(renderGrantItem)}

						{/* Unified Pagination Row */}
						{unifiedEntries.length > CLIENT_PAGE_SIZE && (
							<Table.Tr bg="var(--mantine-color-default-hover)">
								<Table.Td colSpan={writable ? 6 : 5}>
									<ClientPaginationBar
										label={
											filteredInherited.length > 0
												? m.permission_node({}, { locale })
												: m.direct_rules({}, { locale })
										}
										page={safePage}
										totalPages={totalPages}
										totalItems={unifiedEntries.length}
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
			</Box>
		</Stack>
	)
}
