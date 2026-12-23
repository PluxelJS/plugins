import type { Perm } from '@pluxel/services/permissions'
import { m } from '#i18n/messages'
import { Badge, Button, Code, Group, Paper, Select, Stack, Text, TextInput } from '@mantine/core'
import { formatPluginDefinitionReference, parsePluginDefinitionReference } from '@pluxel/core'
import { useMemo, useState, type FormEvent } from 'react'
import type {
	PermissionCatalogAction,
	PermissionGrant,
	PermissionOwner,
	PermissionScope,
} from '../../contracts.ts'
import { grantsQuery, usePermissionLocale } from '../manager.scope.ts'
import { ownerRefKey, stageRevokeGrant, undoGrantChange, type StagingDraft } from '../staging.ts'
import {
	PageNavigation,
	PageStatus,
	scopeLabelMap,
	scopeText,
	shortDefinitionLabel,
	usePageCursor,
} from '../support.tsx'

export const CLIENT_PAGE_SIZE = 50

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
	const labelPrefix = label ? (locale.startsWith('zh') ? `${label}：` : `${label}: `) : ''
	return (
		<Group justify="space-between" align="center" gap="xs" wrap="wrap">
			<Text size="xs" c="dimmed">
				{labelPrefix}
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

export function TruncatedServerGrantsLookup({
	owner,
	actions,
	scopes,
	draft,
	writable,
	refresh,
	onDraftChange,
}: {
	readonly owner: PermissionOwner
	readonly actions: readonly PermissionCatalogAction[]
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
		readonly effect?: Perm.ActionEffect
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
		...(definitionAddr ? { plugin: definitionAddr } : {}),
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
												{shortDefinitionLabel(grant.definition, locale)}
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
