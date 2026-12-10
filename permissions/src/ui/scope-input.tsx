import type { Perm } from '@pluxel/services/permissions'
import { managerScope, usePermissionLocale } from './manager.scope.ts'
import { baseLocale, resolveLocale, type Locale } from '#i18n'
import { m } from '#i18n/messages'
import {
	ActionIcon,
	Badge,
	Button,
	Divider,
	Group,
	Popover,
	Select,
	Stack,
	Text,
} from '@mantine/core'
import { useMemo, useState } from 'react'
import type {
	PermissionActionAddress,
	PermissionScope,
	PermissionScopeSelectorDto,
} from '../contracts.ts'
import type { PermissionCandidateDto } from '../workbench-contract.ts'
import { CandidateInput, useLocalizedCandidate, type PickedCandidate } from './candidate-input.tsx'
import { normalizeSelector } from './staging.ts'
import {
	IconPlus,
	IconX,
	scopeDisplayLabel,
	scopeLabelMap,
	scopeOwnerLabel,
	scopeText,
	termScopeId,
} from './support.tsx'

export interface RecentContextPreset {
	readonly label: string
	readonly selector: PermissionScopeSelectorDto
}

// Single-value forms emit the event shape expected by management RPC.
export function scopeResources(input: PermissionScopeSelectorDto): readonly Perm.ScopeResource[] {
	const result: Perm.ScopeResource[] = []
	for (const { definition, key, values } of input) {
		const first = values[0]
		if (key.trim().length === 0 || (first?.trim().length ?? 0) === 0) continue
		result.push(definition ? { definition, key, value: first! } : { key, value: first! })
	}
	return result
}

export function selectedResources(
	input: PermissionScopeSelectorDto,
): readonly Perm.ScopeResource[] {
	return scopeResources(input.filter(({ values }) => values.length === 1 && values[0]))
}

export function groupAvailableScopes(
	sortedAvailable: readonly PermissionScope[],
	recommendedSet: ReadonlySet<string>,
	locale: Locale = baseLocale,
): readonly {
	readonly group: string
	readonly items: { readonly value: string; readonly label: string }[]
}[] {
	const recommendedItems: { value: string; label: string }[] = []
	const ownerGroups = new Map<string, { value: string; label: string }[]>()

	for (const scope of sortedAvailable) {
		const { scopeId, key, codec, label } = scope
		const isRec = recommendedSet.has(scopeId)
		const owner = scopeOwnerLabel(scope, locale)
		const baseText = label ? `${label} (${key})` : key
		const item = {
			value: scopeId,
			label: isRec ? `★ ${baseText} · ${owner} · ${codec}` : `${baseText} · ${codec}`,
		}
		if (isRec) {
			recommendedItems.push(item)
		} else {
			let bucket = ownerGroups.get(owner)
			if (!bucket) {
				bucket = []
				ownerGroups.set(owner, bucket)
			}
			bucket.push(item)
		}
	}

	const groups: { group: string; items: { value: string; label: string }[] }[] = []
	if (recommendedItems.length > 0) {
		groups.push({ group: m.recommended_scopes({}, { locale }), items: recommendedItems })
	}
	const sortedOwners = [...ownerGroups.entries()].sort(([a], [b]) => {
		if (a === m.host_root_scope({}, { locale })) return -1
		if (b === m.host_root_scope({}, { locale })) return 1
		return a.localeCompare(b)
	})
	for (const [group, items] of sortedOwners) {
		groups.push({ group, items })
	}
	return groups
}

export function ScopeInput({
	value,
	onChange,
	scopes,
	multiple = false,
	action,
	recommendedScopes,
	recentContexts,
	onUseContext,
	withinPortal = true,
	onPick,
}: {
	value: PermissionScopeSelectorDto
	onChange(value: PermissionScopeSelectorDto): void
	scopes: readonly PermissionScope[]
	multiple?: boolean
	action?: PermissionActionAddress
	recommendedScopes?: readonly string[]
	recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: PermissionScopeSelectorDto, label: string): void
	withinPortal?: boolean
	onPick?(selection: PickedCandidate<Extract<PermissionCandidateDto, { kind: 'scope' }>>): void
}) {
	const locale = usePermissionLocale()
	const [justAddedId, setJustAddedId] = useState<string | null>(null)
	const recommendedSet = useMemo(() => new Set(recommendedScopes), [recommendedScopes])
	const available = useMemo(
		() => scopes.filter((scope) => !value.some((term) => termScopeId(term) === scope.scopeId)),
		[scopes, value],
	)
	const sortedAvailable = useMemo(
		() =>
			[...available].sort((left, right) => {
				const leftRec = recommendedSet.has(left.scopeId) ? 0 : 1
				const rightRec = recommendedSet.has(right.scopeId) ? 0 : 1
				if (leftRec !== rightRec) return leftRec - rightRec
				const leftOwner = scopeOwnerLabel(left, locale)
				const rightOwner = scopeOwnerLabel(right, locale)
				if (leftOwner !== rightOwner) {
					if (leftOwner === m.host_root_scope({}, { locale })) return -1
					if (rightOwner === m.host_root_scope({}, { locale })) return 1
					return leftOwner.localeCompare(rightOwner)
				}
				return left.key.localeCompare(right.key)
			}),
		[available, recommendedSet, locale],
	)

	const groupedOptions = useMemo(
		() =>
			sortedAvailable.length > 6
				? groupAvailableScopes(sortedAvailable, recommendedSet, locale)
				: [],
		[sortedAvailable, recommendedSet, locale],
	)

	const update = (scopeId: string, values: readonly string[]) =>
		onChange(value.map((term) => (termScopeId(term) === scopeId ? { ...term, values } : term)))

	function addDimension(scopeId: string) {
		const scope = scopes.find((s) => s.scopeId === scopeId)
		if (!scope) return
		setJustAddedId(scopeId)
		onChange([
			...value,
			{
				...(scope.definition ? { definition: scope.definition } : {}),
				key: scope.key,
				values: [''],
			},
		])
	}

	const scopeMap = useMemo(() => scopeLabelMap(scopes), [scopes])

	return (
		<Stack gap="xs">
			{recentContexts && recentContexts.length > 0 && (
				<Group gap={4} wrap="wrap" align="center">
					<Text size="11px" c="dimmed" fw={500}>
						{m.recent_contexts({}, { locale })}
					</Text>
					{recentContexts.map((preset) => (
						<Badge
							key={preset.label}
							size="xs"
							variant="outline"
							color="blue"
							style={{ textTransform: 'none', cursor: 'pointer', maxWidth: 220 }}
							title={m.use_recent_context({ label: preset.label }, { locale })}
							onClick={() => {
								const cloned = preset.selector.map((t) => ({
									...(t.definition ? { definition: t.definition } : {}),
									key: t.key,
									values: [...t.values],
								}))
								onChange(cloned)
								onUseContext?.(cloned, preset.label)
							}}
						>
							{preset.label}
						</Badge>
					))}
				</Group>
			)}
			{value.map((term) => {
				const scopeId = termScopeId(term)
				const { values } = term
				const meta = scopeMap.get(scopeId)
				const display = scopeDisplayLabel(scopeId, scopeMap, locale)
				const fieldLabel = meta
					? meta.label
						? display === meta.label
							? `${meta.label} (${meta.key})`
							: `${display} · ${meta.key}`
						: display
					: scopeId
				const fieldDesc = meta
					? [scopeOwnerLabel(meta, locale), meta.codec, meta.description]
							.filter(Boolean)
							.join(' · ')
					: undefined
				return (
					<Stack key={scopeId} gap={4}>
						{values.map((text, index) => (
							<Group key={`${scopeId}:${index}`} align="start" gap="xs" wrap="nowrap">
								<CandidateInput
									size="xs"
									label={`${fieldLabel}${values.length > 1 ? ' ' + m.scope_value_number({ value1: index + 1 }, { locale }) : ''}`}
									description={fieldDesc}
									value={text}
									withinPortal={withinPortal}
									autoFocus={justAddedId === scopeId && index === values.length - 1 && text === ''}
									filter={
										meta
											? {
													kind: 'scope',
													scopeId,
													action,
													scopes: selectedResources(
														value.filter((other) => termScopeId(other) !== scopeId),
													),
												}
											: undefined
									}
									onPick={({ candidate, search }) => {
										if (candidate.kind === 'scope') onPick?.({ candidate, search })
									}}
									onChange={(next) =>
										update(
											scopeId,
											values.map((item, i) => (index === i ? next : item)),
										)
									}
								/>
								<Button
									type="button"
									size="xs"
									variant="subtle"
									mt="lg"
									onClick={() => {
										if (values.length > 1)
											update(
												scopeId,
												values.filter((_, i) => i !== index),
											)
										else onChange(value.filter((other) => termScopeId(other) !== scopeId))
									}}
								>
									{m.remove({}, { locale })}
								</Button>
							</Group>
						))}
						{multiple && values.length < 128 && (
							<Button
								type="button"
								size="compact-xs"
								variant="subtle"
								w="fit-content"
								onClick={() => {
									setJustAddedId(scopeId)
									update(scopeId, [...values, ''])
								}}
							>
								{m.add_scope_candidate({ scope: display }, { locale })}
							</Button>
						)}
					</Stack>
				)
			})}
			{sortedAvailable.length > 0 && (
				<Stack gap={4}>
					{sortedAvailable.length <= 6 ? (
						<Group gap={4} wrap="wrap">
							<Text size="11px" c="dimmed">
								{m.add_dimension_label({}, { locale })}
							</Text>
							{sortedAvailable.map((scope) => {
								const rec = recommendedSet.has(scope.scopeId)
								return (
									<Button
										key={scope.scopeId}
										type="button"
										size="compact-xs"
										variant={rec ? 'light' : 'default'}
										color={rec ? 'blue' : undefined}
										leftSection={<IconPlus size={10} />}
										onClick={() => addDimension(scope.scopeId)}
									>
										{rec ? '★ ' : ''}
										{scopeDisplayLabel(scope.scopeId, scopeMap, locale)}
									</Button>
								)
							})}
						</Group>
					) : (
						<Select
							size="xs"
							label={m.add_scope({}, { locale })}
							placeholder={m.search_scope_dimensions({}, { locale })}
							data={groupedOptions}
							value={null}
							searchable
							limit={50}
							comboboxProps={{ withinPortal }}
							onChange={(scopeId) => scopeId && addDimension(scopeId)}
						/>
					)}
				</Stack>
			)}
		</Stack>
	)
}

/**
 * Compact LuckPerms-style inline Context Chips + Lazy-Mount "+" Popover editor.
 */
export function ContextChipsEditor({
	value,
	scopes,
	onChange,
	writable = true,
	multiple = true,
	action,
	recommendedScopes,
	recentContexts,
	onUseContext,
	maxVisibleChips,
	defaultOpened = false,
	withinPortal = true,
	emptyLabel,
}: {
	readonly value: PermissionScopeSelectorDto
	readonly scopes: readonly PermissionScope[]
	onChange?(next: PermissionScopeSelectorDto): void
	readonly writable?: boolean
	readonly multiple?: boolean
	readonly action?: PermissionActionAddress
	readonly recommendedScopes?: readonly string[]
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: PermissionScopeSelectorDto, label: string): void
	readonly maxVisibleChips?: number
	readonly defaultOpened?: boolean
	readonly withinPortal?: boolean
	readonly emptyLabel?: string
}) {
	const { host } = managerScope.useWorkbench()
	const locale = resolveLocale(host.locale)
	const [opened, setOpened] = useState(defaultOpened)
	const [draft, setDraft] = useState<PermissionScopeSelectorDto>(value)
	const [picks, setPicks] = useState<ReadonlyMap<string, PickedCandidate>>(() => new Map())
	const scopeMap = useMemo(() => scopeLabelMap(scopes), [scopes])

	function openPopover() {
		setDraft(
			value.length > 0
				? value.map((t) => ({
						...(t.definition ? { definition: t.definition } : {}),
						key: t.key,
						values: [...t.values],
					}))
				: [],
		)
		setOpened(true)
	}

	function buildLabel(selector: PermissionScopeSelectorDto): string {
		return selector
			.map((term) => {
				const scopeId = termScopeId(term)
				const dim = scopeDisplayLabel(scopeId, scopeMap, locale)
				const rendered = term.values
					.map((v) => {
						const picked = picks.get(`${scopeId}\u0000${v}`)
						return picked && picked.search.locale === host.locale
							? `${picked.candidate.label}(${v})`
							: v
					})
					.join('/')
				return `${dim}=${rendered}`
			})
			.join(' · ')
	}

	function applySelector(next: PermissionScopeSelectorDto, presetLabel?: string) {
		const normalized = normalizeSelector(next)
		onChange?.(normalized)
		if (normalized.length > 0) {
			onUseContext?.(normalized, presetLabel ?? buildLabel(normalized))
		}
		setOpened(false)
	}

	function applyDraft() {
		applySelector(draft)
	}

	function removeTerm(scopeId: string) {
		onChange?.(value.filter((term) => termScopeId(term) !== scopeId))
	}

	const visibleTerms =
		maxVisibleChips !== undefined && value.length > maxVisibleChips
			? value.slice(0, maxVisibleChips)
			: value
	const hiddenCount = value.length - visibleTerms.length

	const chips = (
		<Group gap={4} wrap="wrap" align="center" style={{ display: 'inline-flex' }}>
			{value.length === 0 ? (
				<Badge
					size="sm"
					variant="light"
					color="gray"
					style={writable && onChange ? { cursor: 'pointer' } : undefined}
					onClick={writable && onChange ? openPopover : undefined}
				>
					{emptyLabel ?? m.global({}, { locale })}
				</Badge>
			) : (
				<>
					{visibleTerms.map((term) => {
						const scopeId = termScopeId(term)
						const label = scopeDisplayLabel(scopeId, scopeMap, locale)
						return (
							<Badge
								key={scopeId}
								size="sm"
								variant="light"
								color="blue"
								style={{
									textTransform: 'none',
									maxWidth: 260,
									cursor: writable && onChange ? 'pointer' : undefined,
								}}
								title={`${label} (${scopeId}) = ${term.values.join(', ')}`}
								onClick={writable && onChange ? openPopover : undefined}
								rightSection={
									writable && onChange ? (
										<ActionIcon
											size={14}
											variant="transparent"
											color="blue"
											aria-label={m.remove_context({ label }, { locale })}
											onClick={(event) => {
												event.stopPropagation()
												removeTerm(scopeId)
											}}
										>
											<IconX size={10} />
										</ActionIcon>
									) : undefined
								}
							>
								{label}=
								{term.values.map((scopeValue, index) => {
									const key = `${scopeId}\u0000${scopeValue}`
									const selection = picks.get(key)
									const separator = index === 0 ? '' : ', '
									return selection ? (
										<LocalizedScopeValue
											key={key}
											value={scopeValue}
											selection={selection}
											separator={separator}
										/>
									) : (
										separator + scopeValue
									)
								})}
							</Badge>
						)
					})}
					{hiddenCount > 0 && (
						<Badge
							size="sm"
							variant="outline"
							color="blue"
							style={{
								textTransform: 'none',
								cursor: writable && onChange ? 'pointer' : undefined,
							}}
							title={scopeText(value, scopeMap, locale)}
							onClick={writable && onChange ? openPopover : undefined}
						>
							+{hiddenCount}
							{' ' + m.dimensions({}, { locale })}
						</Badge>
					)}
				</>
			)}
			{writable && onChange && scopes.length > 0 && (
				<ActionIcon
					size="xs"
					variant="subtle"
					color="gray"
					aria-label={m.edit_context({}, { locale })}
					onClick={openPopover}
				>
					<IconPlus size={12} />
				</ActionIcon>
			)}
		</Group>
	)

	// Lazy-mount Popover: closed rows render zero Popover / ScopeInput overhead
	if (!writable || !onChange || scopes.length === 0 || !opened) return chips

	return (
		<Popover
			opened
			onChange={setOpened}
			withinPortal={withinPortal}
			position="bottom-start"
			withArrow
			shadow="md"
			width={400}
		>
			<Popover.Target>{chips}</Popover.Target>
			<Popover.Dropdown>
				<Stack gap="xs">
					<Text size="xs" fw={600}>
						{m.edit_scope_context({}, { locale })}
					</Text>
					{recentContexts && recentContexts.length > 0 && (
						<>
							<Group gap={4} wrap="wrap" align="center">
								<Text size="11px" c="dimmed" fw={500}>
									{m.recent_contexts({}, { locale })}
								</Text>
								{recentContexts.map((preset) => (
									<Badge
										key={preset.label}
										size="xs"
										variant="light"
										color="indigo"
										style={{ textTransform: 'none', cursor: 'pointer', maxWidth: 240 }}
										title={m.apply_recent_context({ label: preset.label }, { locale })}
										onClick={() => applySelector(preset.selector, preset.label)}
									>
										{preset.label}
									</Badge>
								))}
							</Group>
							<Divider />
						</>
					)}
					<ScopeInput
						value={draft}
						onChange={setDraft}
						scopes={scopes}
						multiple={multiple}
						action={action}
						recommendedScopes={recommendedScopes}
						withinPortal={false}
						onPick={(picked) => {
							const { candidate } = picked
							setPicks((previous) =>
								new Map(previous).set(`${candidate.scopeId}\u0000${candidate.value}`, picked),
							)
						}}
					/>
					<Group justify="space-between" mt={4}>
						<Button
							size="compact-xs"
							variant="subtle"
							color="gray"
							onClick={() => {
								onChange([])
								setOpened(false)
							}}
						>
							{m.set_global({}, { locale })}
						</Button>
						<Group gap="xs">
							<Button size="compact-xs" variant="default" onClick={() => setOpened(false)}>
								{m.cancel({}, { locale })}
							</Button>
							<Button size="compact-xs" onClick={applyDraft}>
								{m.apply({}, { locale })}
							</Button>
						</Group>
					</Group>
				</Stack>
			</Popover.Dropdown>
		</Popover>
	)
}

function LocalizedScopeValue({
	value,
	selection,
	separator,
}: {
	value: string
	selection: PickedCandidate
	separator: string
}) {
	const candidate = useLocalizedCandidate(selection)
	return separator + (candidate ? `${candidate.label} (${value})` : value)
}
