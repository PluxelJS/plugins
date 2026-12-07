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
import { parseAction } from '../catalog.ts'
import type {
	PermissionAddress,
	PermissionCandidate,
	PermissionCandidateSearchInput,
} from '../contracts.ts'
import { accessQuery, candidatesQuery } from './manager.scope.ts'
import { errorMessage } from './support.tsx'

export type CandidateFilter =
	| Omit<Extract<PermissionCandidateSearchInput, { kind: 'subject' }>, 'query' | 'limit'>
	| Omit<
			Extract<PermissionCandidateSearchInput, { kind: 'scope'; scopeId: string }>,
			'query' | 'limit'
	  >

export function actionAddress(definition: string, action: string): PermissionAddress | undefined {
	try {
		return { definition: parsePluginDefinitionReference(definition), action: parseAction(action) }
	} catch {
		return undefined
	}
}

function candidateValue(candidate: PermissionCandidate): string {
	return candidate.kind === 'subject' ? candidate.subjectKey : candidate.value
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
	onPick?(candidate: PermissionCandidate): void
}) {
	const available = accessQuery.useQuery().data?.candidates === true
	const [selection, setSelection] = useState<PermissionCandidate>()
	const chosen = selection && candidateValue(selection) === value ? selection : undefined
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
				placeholder ?? (filter.kind === 'subject' ? '搜索或输入主体键...' : '搜索或输入资源值...')
			}
			size={size}
			required={required}
			value={value}
			filter={filter}
			withinPortal={withinPortal}
			autoFocus={autoFocus}
			onChange={onChange}
			onPick={(candidate) => {
				setSelection(candidate)
				onPick?.(candidate)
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
	readonly withinPortal: boolean
	readonly autoFocus: boolean
	onChange(value: string): void
	onPick(candidate: PermissionCandidate): void
}) {
	const [opened, setOpened] = useState(false)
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
	const results = candidatesQuery.useQuery({
		...filter,
		query: opened ? query : '',
		limit: 20,
	})

	const items = results.data?.items ?? []
	const hint = results.data?.hint
	const isLoading = results.isFetching && opened

	function selectCandidate(candidate: PermissionCandidate) {
		onChange(candidateValue(candidate))
		onPick(candidate)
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
									{errorMessage(results.error)}
								</Text>
							</Combobox.Empty>
						) : items.length === 0 ? (
							<Combobox.Empty>
								<Text size="xs" c="dimmed">
									{isLoading
										? '正在搜索候选项...'
										: value.trim()
											? `无匹配候选，可直接回车使用「${value.trim()}」`
											: '暂无候选项，可直接输入键值'}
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
