import { resolveLocale } from '#i18n'
import { m } from '#i18n/messages'
import {
	Code,
	Combobox,
	Group,
	Loader,
	ScrollArea,
	Stack,
	Text,
	TextInput,
	useCombobox,
} from '@mantine/core'
import { parsePluginDefinitionReference } from '@pluxel/core'
import { useEffect, useState } from 'react'
import { parsePermissionActionName } from '@pluxel/services/permissions'
import type { PermissionActionAddress } from '../contracts.ts'
import type { PermissionCandidateDto, PermissionCandidateQuery } from '../workbench-contract.ts'
import { accessQuery, candidatesQuery, managerScope } from './manager.scope.ts'
import { errorMessage } from './support.tsx'

export type CandidateFilter =
	| Omit<Extract<PermissionCandidateQuery, { kind: 'subject' }>, 'query' | 'limit' | 'locale'>
	| Omit<Extract<PermissionCandidateQuery, { kind: 'scope' }>, 'query' | 'limit' | 'locale'>

export function actionAddress(
	definition: string,
	action: string,
): PermissionActionAddress | undefined {
	try {
		return {
			definition: parsePluginDefinitionReference(definition),
			action: parsePermissionActionName(action),
		}
	} catch {
		return undefined
	}
}

function candidateValue(candidate: PermissionCandidateDto): string {
	return candidate.kind === 'subject' ? candidate.subjectKey : candidate.value
}

export type PickedCandidate<T extends PermissionCandidateDto = PermissionCandidateDto> = Readonly<{
	candidate: T
	search: PermissionCandidateQuery
}>

const NO_CANDIDATE_SEARCH = { kind: 'subject', query: '', limit: 1 } as const

export function useLocalizedCandidate(selection: PickedCandidate | undefined) {
	const { host } = managerScope.useWorkbench()
	const locale = host.locale || undefined
	const available = accessQuery.useQuery().data?.candidates === true
	const needsTranslation = selection !== undefined && selection.search.locale !== locale
	const refresh = candidatesQuery.useQuery({
		...(selection?.search ?? NO_CANDIDATE_SEARCH),
		locale,
		enabled: available && needsTranslation,
	})

	if (!selection || !available) return undefined
	if (!needsTranslation) return selection.candidate
	const selected = selection.candidate
	return refresh.data?.items.find((item) => {
		if (item.kind === 'subject' && selected.kind === 'subject') {
			return item.subjectKey === selected.subjectKey
		}
		return (
			item.kind === 'scope' &&
			selected.kind === 'scope' &&
			item.value === selected.value &&
			item.scopeId === selected.scopeId
		)
	})
}

export function CandidateInput({
	label,
	description,
	placeholder,
	size,
	required = true,
	value,
	filter,
	readOnly,
	withinPortal = true,
	autoFocus = false,
	onChange,
	onPick,
}: {
	readonly label?: string
	readonly description?: string
	readonly placeholder?: string
	readonly size?: 'xs' | 'sm'
	readonly required?: boolean
	readonly value: string
	readonly filter?: CandidateFilter
	readonly readOnly?: boolean
	readonly withinPortal?: boolean
	readonly autoFocus?: boolean
	onChange(value: string): void
	onPick?(selection: PickedCandidate): void
}) {
	const { host } = managerScope.useWorkbench()
	const requestedLocale = host.locale || undefined
	const locale = resolveLocale(requestedLocale)
	const available = accessQuery.useQuery().data?.candidates === true
	const [selection, setSelection] = useState<PickedCandidate>()
	const chosen = useLocalizedCandidate(
		selection && candidateValue(selection.candidate) === value ? selection : undefined,
	)
	const resolvedDescription = chosen
		? [chosen.label, chosen.description].filter(Boolean).join(' · ')
		: description

	if (!available || !filter || readOnly) {
		return (
			<TextInput
				label={label}
				placeholder={placeholder}
				size={size}
				description={resolvedDescription}
				value={value}
				readOnly={readOnly}
				required={required}
				autoFocus={autoFocus}
				style={{ flex: 1, minWidth: 0 }}
				onChange={({ currentTarget }) => onChange(currentTarget.value)}
			/>
		)
	}

	return (
		<LiveCandidateCombobox
			label={label}
			description={resolvedDescription}
			placeholder={
				placeholder ??
				(filter.kind === 'subject'
					? m.search_or_enter_subject({}, { locale })
					: m.search_or_enter_resource({}, { locale }))
			}
			size={size}
			required={required}
			value={value}
			filter={filter}
			requestedLocale={requestedLocale}
			withinPortal={withinPortal}
			autoFocus={autoFocus}
			onChange={onChange}
			onPick={(selected) => {
				setSelection(selected)
				onPick?.(selected)
			}}
		/>
	)
}

function LiveCandidateCombobox({
	label,
	description,
	placeholder,
	size,
	required,
	value,
	filter,
	requestedLocale,
	withinPortal,
	autoFocus,
	onChange,
	onPick,
}: {
	readonly label?: string
	readonly description?: string
	readonly placeholder: string
	readonly size?: 'xs' | 'sm'
	readonly required: boolean
	readonly value: string
	readonly filter: CandidateFilter
	readonly requestedLocale: string | undefined
	readonly withinPortal: boolean
	readonly autoFocus: boolean
	onChange(value: string): void
	onPick(selection: PickedCandidate): void
}) {
	const [opened, setOpened] = useState(false)
	const locale = resolveLocale(requestedLocale)
	const [query, setQuery] = useState(value.trim())

	const combobox = useCombobox({
		onDropdownClose: () => {
			setOpened(false)
			combobox.resetSelectedOption()
		},
		onDropdownOpen: () => {
			setOpened(true)
			setQuery(value.trim())
		},
	})

	useEffect(() => {
		if (!opened) return
		const trimmed = value.trim()
		if (trimmed === '') {
			setQuery('')
			return
		}
		const timer = setTimeout(() => setQuery(trimmed), 120)
		return () => clearTimeout(timer)
	}, [value, opened])

	useEffect(() => {
		if (autoFocus) {
			combobox.openDropdown()
		}
	}, [autoFocus])

	// Query candidates only when dropdown is open (or just focused) so idle inputs do zero RPCs.
	const search = {
		...filter,
		query: opened ? query : '',
		limit: 20,
		...(requestedLocale !== undefined ? { locale: requestedLocale } : {}),
	}
	const results = candidatesQuery.useQuery({ ...search, enabled: opened })

	const items = results.data?.items ?? []
	const hint = results.data?.hint
	const isLoading = results.isFetching && opened

	function selectCandidate(candidate: PermissionCandidateDto) {
		onChange(candidateValue(candidate))
		onPick({ candidate, search })
		combobox.closeDropdown()
	}

	return (
		<Combobox
			store={combobox}
			withinPortal={withinPortal}
			onOptionSubmit={(val) => {
				const found = items.find((item) => candidateValue(item) === val)
				if (found) {
					selectCandidate(found)
				} else {
					onChange(val)
					combobox.closeDropdown()
				}
			}}
		>
			<Combobox.Target>
				<TextInput
					label={label}
					description={description}
					placeholder={placeholder}
					size={size}
					required={required}
					autoFocus={autoFocus}
					value={value}
					style={{ flex: 1, minWidth: 0 }}
					rightSection={isLoading ? <Loader size={12} /> : <Combobox.Chevron size="xs" />}
					rightSectionPointerEvents="none"
					onFocus={() => combobox.openDropdown()}
					onClick={() => combobox.openDropdown()}
					onChange={({ currentTarget }) => {
						onChange(currentTarget.value)
						combobox.openDropdown()
						combobox.updateSelectedOptionIndex()
					}}
					onKeyDown={(event) => {
						if (event.key === 'Escape') {
							combobox.closeDropdown()
						}
					}}
				/>
			</Combobox.Target>

			<Combobox.Dropdown>
				<Combobox.Options>
					<ScrollArea.Autosize mah={220} type="scroll">
						{results.status === 'error' ? (
							<Combobox.Empty>
								<Text size="xs" c="red">
									{errorMessage(results.error, locale)}
								</Text>
							</Combobox.Empty>
						) : items.length === 0 ? (
							<Combobox.Empty>
								<Text size="xs" c="dimmed">
									{isLoading
										? m.searching_candidates({}, { locale })
										: value.trim()
											? m.candidate_no_match({ value1: value.trim() }, { locale })
											: m.no_candidates({}, { locale })}
								</Text>
							</Combobox.Empty>
						) : (
							items.map((candidate) => {
								const val = candidateValue(candidate)
								return (
									<Combobox.Option value={val} key={val}>
										<Group justify="space-between" gap="xs" wrap="nowrap">
											<Stack gap={0} style={{ minWidth: 0, flex: 1 }}>
												<Text size="xs" fw={500} truncate>
													{candidate.label}
												</Text>
												{candidate.description && (
													<Text size="11px" c="dimmed" truncate>
														{candidate.description}
													</Text>
												)}
											</Stack>
											<Code fz="10px" style={{ flexShrink: 0 }}>
												{val}
											</Code>
										</Group>
									</Combobox.Option>
								)
							})
						)}
					</ScrollArea.Autosize>
				</Combobox.Options>
				{hint && (
					<Combobox.Footer>
						<Text size="11px" c="dimmed">
							{hint}
						</Text>
					</Combobox.Footer>
				)}
			</Combobox.Dropdown>
		</Combobox>
	)
}
