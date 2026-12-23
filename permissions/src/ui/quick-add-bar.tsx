import type { Perm } from '@pluxel/services/permissions'
import { usePermissionLocale } from './manager.scope.ts'
import { baseLocale, type Locale } from '#i18n'
import { m } from '#i18n/messages'
import {
	Alert,
	Badge,
	Box,
	Button,
	Checkbox,
	Code,
	Divider,
	Group,
	Modal,
	MultiSelect,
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
import {
	formatPluginDefinitionReference,
	parsePluginDefinitionReference,
	type PluginDefinitionAddress,
} from '@pluxel/core'
import { useMemo, useState } from 'react'
import { parsePattern } from '../catalog.ts'
import {
	ALL_PERMISSIONS_DEFINITION,
	type PermissionCatalogAction,
	type PermissionChangeOwner,
	type PermissionGrantDefinition,
	type PermissionScope,
	type PermissionScopeSelectorDto,
} from '../contracts.ts'
import { ExpirySelectControl, resolveExpirySelection } from './expiry-picker.tsx'
import { ContextChipsEditor, type RecentContextPreset } from './scope-input.tsx'
import { stageAddGrant, type StagingDraft } from './staging.ts'
import {
	actionLookupKey,
	compareNatural,
	comparePermissionPattern,
	errorMessage,
	IconListTree,
	IconPin,
	IconPlus,
	IconSearch,
	shortDefinitionLabel,
} from './support.tsx'

export interface QuickAddOptionEntry {
	readonly value: string
	readonly label: string
	readonly definition: PermissionGrantDefinition
	readonly pattern: string
	readonly meta?: PermissionCatalogAction
	readonly scopes?: readonly string[]
}

export interface PluginCatalogBucket {
	readonly defKey: string
	readonly label: string
	readonly definition: PluginDefinitionAddress
	readonly actions: readonly PermissionCatalogAction[]
	readonly prefixGroups: readonly {
		readonly prefix: string | null
		readonly label: string
		readonly wildcardPattern: string | null
		readonly actions: readonly PermissionCatalogAction[]
	}[]
}

export function buildPluginCatalogBuckets(
	actions: readonly PermissionCatalogAction[],
	locale: Locale = baseLocale,
): readonly PluginCatalogBucket[] {
	const byPlugin = new Map<
		string,
		{ definition: PluginDefinitionAddress; actions: PermissionCatalogAction[] }
	>()
	for (const item of actions) {
		const defKey = formatPluginDefinitionReference(item.definition)
		let bucket = byPlugin.get(defKey)
		if (!bucket) {
			bucket = { definition: item.definition, actions: [] }
			byPlugin.set(defKey, bucket)
		}
		bucket.actions.push(item)
	}

	return [...byPlugin.entries()]
		.map(([defKey, { definition, actions: pluginActions }]) => {
			const sortedActions = [...pluginActions].sort((a, b) =>
				comparePermissionPattern(a.action, b.action),
			)
			const prefixMap = new Map<string, PermissionCatalogAction[]>()
			for (const act of sortedActions) {
				const dot = act.action.indexOf('.')
				const prefix = dot > 0 ? act.action.slice(0, dot) : ''
				let list = prefixMap.get(prefix)
				if (!list) {
					list = []
					prefixMap.set(prefix, list)
				}
				list.push(act)
			}
			const prefixGroups = [...prefixMap.entries()]
				.sort(([a], [b]) => {
					if (a === '') return 1
					if (b === '') return -1
					return compareNatural(a, b)
				})
				.map(([prefix, list]) => ({
					prefix: prefix || null,
					label: prefix ? `${prefix}.*` : m.other_actions({}, { locale }),
					wildcardPattern: prefix ? `${prefix}.*` : null,
					actions: list,
				}))
			return {
				defKey,
				label: shortDefinitionLabel(definition),
				definition,
				actions: sortedActions,
				prefixGroups,
			}
		})
		.sort((a, b) => compareNatural(a.label, b.label))
}

export function buildQuickAddOptions(
	buckets: readonly PluginCatalogBucket[],
	locale: Locale = baseLocale,
): {
	readonly groups: readonly {
		readonly group: string
		readonly items: { readonly value: string; readonly label: string }[]
	}[]
	readonly entryMap: ReadonlyMap<string, QuickAddOptionEntry>
} {
	const entryMap = new Map<string, QuickAddOptionEntry>()
	const groups: { group: string; items: { value: string; label: string }[] }[] = []

	const globalKey = actionLookupKey(ALL_PERMISSIONS_DEFINITION, '*')
	const globalEntry: QuickAddOptionEntry = {
		value: globalKey,
		label: m.all_plugins_wildcard({}, { locale }),
		definition: ALL_PERMISSIONS_DEFINITION,
		pattern: '*',
	}
	entryMap.set(globalKey, globalEntry)
	groups.push({
		group: m.all_plugins({}, { locale }),
		items: [{ value: globalEntry.value, label: globalEntry.label }],
	})

	for (const bucket of buckets) {
		const items: { value: string; label: string }[] = []
		const pluginScopes = new Set<string>()
		for (const act of bucket.actions) {
			if (act.scopes) {
				for (const s of act.scopes) pluginScopes.add(s)
			}
		}

		// Plugin-level wildcard "*"
		const starKey = actionLookupKey(bucket.definition, '*')
		const starEntry: QuickAddOptionEntry = {
			value: starKey,
			label: m.all_actions_wildcard({ length: bucket.actions.length }, { locale }),
			definition: bucket.definition,
			pattern: '*',
			scopes: [...pluginScopes],
		}
		entryMap.set(starKey, starEntry)
		items.push({ value: starEntry.value, label: starEntry.label })

		// Prefix wildcards "prefix.*"
		for (const pg of bucket.prefixGroups) {
			if (!pg.wildcardPattern) continue
			const pgScopes = new Set<string>()
			for (const act of pg.actions) {
				if (act.scopes) {
					for (const s of act.scopes) pgScopes.add(s)
				}
			}
			const wildKey = actionLookupKey(bucket.definition, pg.wildcardPattern)
			const wildEntry: QuickAddOptionEntry = {
				value: wildKey,
				label: m.prefix_actions_wildcard(
					{ wildcardPattern: pg.wildcardPattern, length: pg.actions.length },
					{ locale },
				),
				definition: bucket.definition,
				pattern: pg.wildcardPattern,
				scopes: [...pgScopes],
			}
			entryMap.set(wildKey, wildEntry)
			items.push({ value: wildEntry.value, label: wildEntry.label })
		}

		// Concrete actions
		for (const act of bucket.actions) {
			const key = actionLookupKey(act.definition, act.action)
			const entry: QuickAddOptionEntry = {
				value: key,
				label: `${act.label ?? act.action} — ${act.description}`,
				definition: act.definition,
				pattern: act.action,
				meta: act,
				scopes: act.scopes,
			}
			entryMap.set(key, entry)
			items.push({ value: entry.value, label: entry.label })
		}

		groups.push({ group: bucket.label, items })
	}

	return { groups, entryMap }
}

export function QuickAddBar({
	owner,
	actions,
	scopes,
	draft,
	recentContexts,
	onUseContext,
	defaultTreeOpen = false,
	withinPortal = true,
	onDraftChange,
}: {
	readonly owner: PermissionChangeOwner
	readonly actions: readonly PermissionCatalogAction[]
	readonly scopes: readonly PermissionScope[]
	readonly draft: StagingDraft
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: PermissionScopeSelectorDto, label: string): void
	readonly defaultTreeOpen?: boolean
	readonly withinPortal?: boolean
	onDraftChange(next: StagingDraft): void
}) {
	const locale = usePermissionLocale()
	const [selectedActionKeys, setSelectedActionKeys] = useState<string[]>([])
	const [effect, setEffect] = useState<Perm.ActionEffect>('allow')
	const [expiryPreset, setExpiryPreset] = useState('permanent')
	const [customMinutes, setCustomMinutes] = useState<number | string>(60)
	const [selector, setSelector] = useState<PermissionScopeSelectorDto>([])
	const [pinContext, setPinContext] = useState(false)
	const [error, setError] = useState<string>()

	// Bulk Plugin Tree Picker modal
	const [treeOpen, setTreeOpen] = useState(defaultTreeOpen)

	// Offline preset popover
	const [offlineOpen, setOfflineOpen] = useState(false)
	const [offlineDef, setOfflineDef] = useState<string | null>(null)
	const [offlineManualDef, setOfflineManualDef] = useState('')
	const [offlinePattern, setOfflinePattern] = useState('*')
	const [allowInactive, setAllowInactive] = useState(true)

	const pluginBuckets = useMemo(() => buildPluginCatalogBuckets(actions, locale), [actions, locale])
	const { groups: groupedActions, entryMap } = useMemo(
		() => buildQuickAddOptions(pluginBuckets, locale),
		[pluginBuckets, locale],
	)

	const pluginDefinitions = useMemo(
		() =>
			pluginBuckets.map((b) => ({
				value: b.defKey,
				label: `${b.label} (${b.defKey})`,
				address: b.definition,
			})),
		[pluginBuckets],
	)

	// Auto-prioritize recommended scopes from selected actions / wildcards
	const recommendedScopes = useMemo(() => {
		const set = new Set<string>()
		for (const key of selectedActionKeys) {
			const entry = entryMap.get(key)
			if (entry?.scopes) {
				for (const s of entry.scopes) set.add(s)
			}
		}
		return [...set]
	}, [selectedActionKeys, entryMap])

	const singleSelectedAction = useMemo(() => {
		if (selectedActionKeys.length !== 1) return undefined
		const entry = entryMap.get(selectedActionKeys[0]!)
		return entry?.meta
			? { definition: entry.meta.definition, action: entry.meta.action }
			: undefined
	}, [selectedActionKeys, entryMap])

	const suggestedPrefixes = useMemo(() => {
		if (!offlineDef) return ['*']
		const bucket = pluginBuckets.find((b) => b.defKey === offlineDef)
		if (!bucket) return ['*']
		const list = ['*']
		for (const pg of bucket.prefixGroups) {
			if (pg.wildcardPattern) list.push(pg.wildcardPattern)
		}
		return list
	}, [offlineDef, pluginBuckets])

	function addSelectedActions() {
		setError(undefined)
		if (selectedActionKeys.length === 0) return
		try {
			const expiresAt = resolveExpirySelection(expiryPreset, customMinutes, locale)
			let next = draft
			for (const key of selectedActionKeys) {
				const entry = entryMap.get(key)
				if (!entry) continue
				next = stageAddGrant(next, {
					owner,
					definition: entry.definition,
					pattern: entry.pattern,
					selector,
					effect,
					expiresAt,
				})
			}
			onDraftChange(next)
			setSelectedActionKeys([])
			if (!pinContext) setSelector([])
		} catch (caught) {
			setError(errorMessage(caught, locale))
		}
	}

	function addOfflinePattern() {
		setError(undefined)
		try {
			const expiresAt = resolveExpirySelection(expiryPreset, customMinutes, locale)
			const rawDef = allowInactive && offlineManualDef.trim() ? offlineManualDef.trim() : offlineDef
			if (!rawDef) throw new TypeError(m.select_or_enter_plugin({}, { locale }))
			const definition = parsePluginDefinitionReference(rawDef)
			const pattern = parsePattern(offlinePattern.trim())
			const next = stageAddGrant(draft, {
				owner,
				definition,
				pattern,
				selector,
				effect,
				expiresAt,
				...(allowInactive ? { allowInactive: true } : {}),
			})
			onDraftChange(next)
			setOfflineOpen(false)
			setOfflinePattern('*')
			if (!pinContext) setSelector([])
		} catch (caught) {
			setError(errorMessage(caught, locale))
		}
	}

	return (
		<Paper
			withBorder
			p="xs"
			radius="sm"
			style={{
				borderTop: '2px solid var(--mantine-color-blue-outline)',
				background: 'var(--mantine-color-body)',
				flexShrink: 0,
			}}
		>
			<Stack gap={6}>
				<Group gap="xs" align="center" wrap="wrap">
					<MultiSelect
						size="xs"
						placeholder={
							actions.length > 0
								? m.quick_add_search({}, { locale })
								: m.empty_action_catalog({}, { locale })
						}
						aria-label={m.select_permission_action({}, { locale })}
						data={groupedActions}
						value={selectedActionKeys}
						onChange={setSelectedActionKeys}
						searchable
						filter={({ options, search, limit }) => {
							const needle = search.trim().toLowerCase()
							let matched = 0
							return options.flatMap((group) => {
								if (!('group' in group)) return []
								const groupMatches =
									typeof group.group === 'string' && group.group.toLowerCase().includes(needle)
								const items = group.items.filter((option) => {
									const entry = entryMap.get(option.value)
									if (matched >= limit) return false
									if (
										!option.label.toLowerCase().includes(needle) &&
										!groupMatches &&
										!entry?.pattern.includes(needle)
									)
										return false
									matched += 1
									return true
								})
								return items.length > 0 ? [{ ...group, items }] : []
							})
						}}
						clearable
						hidePickedOptions
						limit={40}
						maxDropdownHeight={260}
						styles={{
							pillsList: {
								maxHeight: 54,
								overflowY: 'auto',
							},
						}}
						style={{ flex: 1, minWidth: 240 }}
					/>

					{pluginBuckets.length > 0 && (
						<Button
							size="xs"
							variant="light"
							leftSection={<IconListTree size={13} />}
							onClick={() => setTreeOpen(true)}
						>
							{m.bulk_select_by_plugin({}, { locale })}
						</Button>
					)}

					<Popover
						opened={offlineOpen}
						onChange={setOfflineOpen}
						position="top-end"
						withArrow
						shadow="md"
						width={340}
					>
						<Popover.Target>
							<Button
								size="xs"
								variant="default"
								onClick={() => {
									if (!offlineDef && pluginDefinitions.length > 0) {
										setOfflineDef(pluginDefinitions[0]!.value)
									}
									setOfflineOpen((v) => !v)
								}}
							>
								{m.offline_preset({}, { locale })}
							</Button>
						</Popover.Target>
						<Popover.Dropdown>
							<Stack gap="xs">
								<Text size="xs" fw={600}>
									{m.preset_offline_action({}, { locale })}
								</Text>
								<Select
									size="xs"
									label={m.defining_plugin({}, { locale })}
									placeholder={m.select_online_plugin({}, { locale })}
									searchable
									clearable
									limit={50}
									comboboxProps={{ withinPortal: false }}
									data={pluginDefinitions.map(({ value, label }) => ({ value, label }))}
									value={offlineDef}
									onChange={setOfflineDef}
								/>
								{allowInactive && (
									<TextInput
										size="xs"
										label={m.enter_plugin_address({}, { locale })}
										placeholder={m.plugin_address_example({}, { locale })}
										value={offlineManualDef}
										onChange={({ currentTarget }) => setOfflineManualDef(currentTarget.value)}
									/>
								)}
								<TextInput
									size="xs"
									label={m.action_pattern({}, { locale })}
									placeholder={m.action_pattern_example({}, { locale })}
									value={offlinePattern}
									onChange={({ currentTarget }) => setOfflinePattern(currentTarget.value)}
								/>
								{suggestedPrefixes.length > 0 && (
									<Group gap={4} wrap="wrap">
										{suggestedPrefixes.slice(0, 8).map((p) => (
											<Button
												key={p}
												size="compact-xs"
												variant={offlinePattern === p ? 'filled' : 'light'}
												onClick={() => setOfflinePattern(p)}
											>
												{p}
											</Button>
										))}
									</Group>
								)}
								<Checkbox
									size="xs"
									label={m.allow_inactive_action({}, { locale })}
									checked={allowInactive}
									onChange={({ currentTarget }) => setAllowInactive(currentTarget.checked)}
								/>
								<Group justify="flex-end" gap="xs">
									<Button size="compact-xs" variant="default" onClick={() => setOfflineOpen(false)}>
										{m.cancel({}, { locale })}
									</Button>
									<Button size="compact-xs" onClick={addOfflinePattern}>
										{m.add_to_list({}, { locale })}
									</Button>
								</Group>
							</Stack>
						</Popover.Dropdown>
					</Popover>

					<SegmentedControl
						size="xs"
						value={effect}
						onChange={(v) => setEffect(v === 'deny' ? 'deny' : 'allow')}
						data={[
							{ label: m.allow({}, { locale }), value: 'allow' },
							{ label: m.deny({}, { locale }), value: 'deny' },
						]}
					/>

					<ExpirySelectControl
						preset={expiryPreset}
						customMinutes={customMinutes}
						onPresetChange={setExpiryPreset}
						onCustomMinutesChange={setCustomMinutes}
					/>

					<Button
						size="xs"
						leftSection={<IconPlus size={13} />}
						disabled={selectedActionKeys.length === 0}
						onClick={addSelectedActions}
					>
						{m.add_to_list({}, { locale })}
						{selectedActionKeys.length > 0 ? ` (${selectedActionKeys.length})` : ''}
					</Button>
				</Group>

				<Group justify="space-between" align="center" gap="xs" wrap="wrap">
					<Group gap="xs" align="center" wrap="wrap">
						<Text size="xs" c="dimmed">
							{m.context_label({}, { locale })}
						</Text>
						<ContextChipsEditor
							value={selector}
							scopes={scopes}
							onChange={setSelector}
							action={singleSelectedAction}
							recommendedScopes={recommendedScopes}
							recentContexts={recentContexts}
							onUseContext={onUseContext}
						/>
					</Group>

					<Button
						size="compact-xs"
						variant={pinContext ? 'light' : 'subtle'}
						color={pinContext ? 'blue' : 'gray'}
						leftSection={<IconPin size={12} filled={pinContext} />}
						title={m.pin_context_help({}, { locale })}
						onClick={() => setPinContext((v) => !v)}
					>
						{pinContext ? m.context_pinned({}, { locale }) : m.pin_context({}, { locale })}
					</Button>
				</Group>

				{error && (
					<Alert color="red" py={4} px="xs" role="alert">
						<Text size="xs">{error}</Text>
					</Alert>
				)}
			</Stack>

			{treeOpen && (
				<CatalogTreePickerModal
					opened={treeOpen}
					withinPortal={withinPortal}
					buckets={pluginBuckets}
					initialSelected={selectedActionKeys}
					onClose={() => setTreeOpen(false)}
					onConfirm={(nextKeys) => {
						setSelectedActionKeys(nextKeys)
						setTreeOpen(false)
					}}
				/>
			)}
		</Paper>
	)
}

export function CatalogTreePickerModal({
	opened,
	withinPortal = true,
	buckets,
	initialSelected,
	onClose,
	onConfirm,
}: {
	readonly opened: boolean
	readonly withinPortal?: boolean
	readonly buckets: readonly PluginCatalogBucket[]
	readonly initialSelected: readonly string[]
	onClose(): void
	onConfirm(selectedKeys: string[]): void
}) {
	const locale = usePermissionLocale()
	const [pluginSearch, setPluginSearch] = useState('')
	const [actionSearch, setActionSearch] = useState('')
	const [activeDefKey, setActiveDefKey] = useState<string>(buckets[0]?.defKey ?? '')
	const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set(initialSelected))

	const pluginNeedle = pluginSearch.trim().toLowerCase()
	const filteredBuckets = useMemo(
		() =>
			buckets.filter(
				(b) =>
					!pluginNeedle ||
					b.label.toLowerCase().includes(pluginNeedle) ||
					b.defKey.toLowerCase().includes(pluginNeedle),
			),
		[buckets, pluginNeedle],
	)

	const activeBucket = filteredBuckets.find((b) => b.defKey === activeDefKey) ?? filteredBuckets[0]

	const actionNeedle = actionSearch.trim().toLowerCase()

	const countCheckedInBucket = (bucket: PluginCatalogBucket) => {
		let count = 0
		const prefix = `${bucket.defKey}|`
		for (const key of checked) {
			if (key.startsWith(prefix)) count++
		}
		return count
	}

	function toggleKey(key: string) {
		setChecked((prev) => {
			const next = new Set(prev)
			if (next.has(key)) next.delete(key)
			else next.add(key)
			return next
		})
	}

	function toggleMany(keys: readonly string[]) {
		setChecked((prev) => {
			const allIn = keys.every((k) => prev.has(k))
			const next = new Set(prev)
			for (const k of keys) {
				if (allIn) next.delete(k)
				else next.add(k)
			}
			return next
		})
	}

	function selectWildcardForPlugin(bucket: PluginCatalogBucket) {
		const starKey = actionLookupKey(bucket.definition, '*')
		const prefix = `${bucket.defKey}|`
		setChecked((prev) => {
			const next = new Set(prev)
			if (next.has(starKey)) {
				next.delete(starKey)
			} else {
				for (const k of prev) {
					if (k.startsWith(prefix)) next.delete(k)
				}
				next.add(starKey)
			}
			return next
		})
	}

	return (
		<Modal
			opened={opened}
			onClose={onClose}
			withinPortal={withinPortal}
			size="lg"
			title={m.bulk_select_actions_title({}, { locale })}
		>
			<Stack gap="xs">
				<Box
					style={{
						display: 'flex',
						gap: 'var(--mantine-spacing-xs)',
						height: 360,
						minHeight: 0,
					}}
				>
					{/* Left Pane: Searchable Plugin List */}
					<Paper
						withBorder
						radius="sm"
						style={{
							width: 220,
							flexShrink: 0,
							display: 'flex',
							flexDirection: 'column',
							minHeight: 0,
						}}
					>
						<Box p={6} style={{ borderBottom: '1px solid var(--mantine-color-default-border)' }}>
							<TextInput
								size="xs"
								type="search"
								placeholder={m.search_plugins({}, { locale })}
								leftSection={<IconSearch size={12} />}
								value={pluginSearch}
								onChange={({ currentTarget }) => setPluginSearch(currentTarget.value)}
							/>
						</Box>
						<ScrollArea style={{ flex: 1, minHeight: 0 }} p={6}>
							<Stack gap={3}>
								{filteredBuckets.length === 0 ? (
									<Text size="xs" c="dimmed" px={4}>
										{m.no_matching_plugins({}, { locale })}
									</Text>
								) : (
									filteredBuckets.map((bucket) => {
										const isActive = activeBucket?.defKey === bucket.defKey
										const pickedCount = countCheckedInBucket(bucket)
										return (
											<UnstyledButton
												key={bucket.defKey}
												type="button"
												onClick={() => setActiveDefKey(bucket.defKey)}
												style={{
													padding: '5px 8px',
													borderRadius: 'var(--mantine-radius-sm)',
													background: isActive ? 'var(--mantine-color-blue-light)' : 'transparent',
													border: isActive
														? '1px solid var(--mantine-color-blue-outline)'
														: '1px solid transparent',
												}}
											>
												<Group justify="space-between" gap={4} wrap="nowrap">
													<Text size="xs" fw={isActive ? 600 : 500} truncate>
														{bucket.label}
													</Text>
													<Group gap={4} wrap="nowrap" style={{ flexShrink: 0 }}>
														{pickedCount > 0 && (
															<Badge size="xs" color="blue" variant="filled">
																{pickedCount}
															</Badge>
														)}
														<Badge size="xs" color="gray" variant="light">
															{bucket.actions.length}
														</Badge>
													</Group>
												</Group>
											</UnstyledButton>
										)
									})
								)}
							</Stack>
						</ScrollArea>
					</Paper>

					{/* Right Pane: Prefix-Grouped Action Checkboxes */}
					<Paper
						withBorder
						radius="sm"
						style={{
							flex: 1,
							minWidth: 0,
							display: 'flex',
							flexDirection: 'column',
							minHeight: 0,
						}}
					>
						{activeBucket ? (
							<>
								<Stack
									gap={6}
									p={8}
									style={{ borderBottom: '1px solid var(--mantine-color-default-border)' }}
								>
									<Group justify="space-between" align="center" gap="xs" wrap="wrap">
										<Text size="xs" fw={700} truncate>
											{activeBucket.label} ({activeBucket.actions.length})
										</Text>
										<Group gap={6} wrap="nowrap">
											<Button
												size="compact-xs"
												variant={
													checked.has(actionLookupKey(activeBucket.definition, '*'))
														? 'filled'
														: 'default'
												}
												onClick={() => selectWildcardForPlugin(activeBucket)}
											>
												{m.star_wildcard({}, { locale })}
											</Button>
											<Button
												size="compact-xs"
												variant="light"
												onClick={() =>
													toggleMany(
														activeBucket.actions.map((a) =>
															actionLookupKey(a.definition, a.action),
														),
													)
												}
											>
												{m.select_plugin_actions({}, { locale })}
											</Button>
										</Group>
									</Group>
									<TextInput
										size="xs"
										type="search"
										placeholder={m.filter_plugin_actions({}, { locale })}
										leftSection={<IconSearch size={12} />}
										value={actionSearch}
										onChange={({ currentTarget }) => setActionSearch(currentTarget.value)}
									/>
								</Stack>
								<ScrollArea style={{ flex: 1, minHeight: 0 }} p={8}>
									<Stack gap="sm">
										{activeBucket.prefixGroups.map((pg) => {
											const visibleActions = actionNeedle
												? pg.actions.filter(
														(a) =>
															a.action.toLowerCase().includes(actionNeedle) ||
															a.label?.toLowerCase().includes(actionNeedle) ||
															a.description.toLowerCase().includes(actionNeedle),
													)
												: pg.actions
											if (visibleActions.length === 0) return null
											const groupKeys = visibleActions.map((a) =>
												actionLookupKey(a.definition, a.action),
											)
											const allGroupChecked = groupKeys.every((k) => checked.has(k))
											const someGroupChecked =
												!allGroupChecked && groupKeys.some((k) => checked.has(k))
											const wildcardKey = pg.wildcardPattern
												? actionLookupKey(activeBucket.definition, pg.wildcardPattern)
												: null
											return (
												<Stack key={pg.label} gap={4}>
													<Group justify="space-between" align="center" gap="xs">
														<Checkbox
															size="xs"
															checked={allGroupChecked}
															indeterminate={someGroupChecked}
															label={
																<Text size="xs" fw={600}>
																	{m.select_all({}, { locale }) + ' '}
																	{pg.label} ({visibleActions.length})
																</Text>
															}
															onChange={() => toggleMany(groupKeys)}
														/>
														{wildcardKey && pg.wildcardPattern && (
															<Button
																size="compact-xs"
																variant={checked.has(wildcardKey) ? 'filled' : 'subtle'}
																onClick={() => toggleKey(wildcardKey)}
															>
																{m.wildcard({}, { locale }) + ' '}
																{pg.wildcardPattern}
															</Button>
														)}
													</Group>
													<Stack gap={4} pl={20}>
														{visibleActions.map((act) => {
															const key = actionLookupKey(act.definition, act.action)
															return (
																<Checkbox
																	key={key}
																	size="xs"
																	checked={checked.has(key)}
																	onChange={() => toggleKey(key)}
																	label={
																		<Stack gap={0}>
																			{act.label !== undefined ? (
																				<Text size="xs" fw={600} title={act.action}>
																					{act.label}
																				</Text>
																			) : (
																				<Code fz="xs" w="fit-content">
																					{act.action}
																				</Code>
																			)}
																			<Text size="xs" c="dimmed">
																				{act.description}
																			</Text>
																		</Stack>
																	}
																/>
															)
														})}
													</Stack>
												</Stack>
											)
										})}
									</Stack>
								</ScrollArea>
							</>
						) : (
							<Box p="md">
								<Text size="xs" c="dimmed">
									{m.no_plugin_actions({}, { locale })}
								</Text>
							</Box>
						)}
					</Paper>
				</Box>

				<Divider />

				<Group justify="space-between" align="center">
					<Group gap="xs">
						<Text size="xs" c="dimmed">
							{m.checked_actions_count({ count: checked.size }, { locale })}
						</Text>
						{checked.size > 0 && (
							<Button
								size="compact-xs"
								variant="subtle"
								color="gray"
								onClick={() => setChecked(new Set())}
							>
								{m.clear_checked({}, { locale })}
							</Button>
						)}
					</Group>
					<Group gap="xs">
						<Button size="xs" variant="default" onClick={onClose}>
							{m.cancel({}, { locale })}
						</Button>
						<Button size="xs" onClick={() => onConfirm([...checked])}>
							{m.add_checked_actions({ count: checked.size }, { locale })}
						</Button>
					</Group>
				</Group>
			</Stack>
		</Modal>
	)
}
