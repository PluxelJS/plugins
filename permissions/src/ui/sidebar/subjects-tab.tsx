import { m } from '#i18n/messages'
import { Badge, Box, Group, Stack, Text, UnstyledButton } from '@mantine/core'
import { useMemo } from 'react'
import { policySubjectsQuery, usePermissionLocale } from '../manager.scope.ts'
import { hasSubjectStagedChanges, type EntitySelection, type StagingDraft } from '../staging.ts'
import { PageNavigation, PageStatus, usePageCursor } from '../support.tsx'

export function SubjectsTabList({
	refresh,
	query,
	roleId,
	onlyModified,
	dirtySubjectKeys,
	roleNameMap,
	draft,
	selection,
	onSelect,
}: {
	readonly refresh: number
	readonly query: string
	readonly roleId?: number
	readonly onlyModified: boolean
	readonly dirtySubjectKeys: readonly string[]
	readonly roleNameMap: ReadonlyMap<string, string>
	readonly draft: StagingDraft
	readonly selection: EntitySelection | undefined
	onSelect(selection: EntitySelection): void
}) {
	const locale = usePermissionLocale()
	const subjectPage = usePageCursor(`${query}:${roleId ?? ''}:${refresh}`)
	const subjectsQuery = policySubjectsQuery.useQuery({
		refresh,
		...(query ? { query } : {}),
		...(roleId !== undefined ? { roleId } : {}),
		...(subjectPage.cursor ? { cursor: subjectPage.cursor } : {}),
	})

	const items = useMemo(() => {
		const pageItems = subjectsQuery.data?.items ?? []
		if (!onlyModified) return pageItems
		const lower = query.toLowerCase()
		const byKey = new Map(pageItems.map((s) => [s.subjectKey, s]))
		const merged = pageItems.filter((s) => hasSubjectStagedChanges(draft, s.subjectKey))
		for (const dirtyKey of dirtySubjectKeys) {
			if (byKey.has(dirtyKey)) continue
			if (lower && !dirtyKey.toLowerCase().includes(lower)) continue
			merged.push({ subjectKey: dirtyKey, grantCount: 0, roleIds: [] })
		}
		return merged
	}, [subjectsQuery.data?.items, onlyModified, draft, dirtySubjectKeys, query])

	return (
		<Stack gap={4}>
			<PageStatus query={subjectsQuery} page={subjectPage} />
			{subjectsQuery.data && (
				<Stack gap={3}>
					{items.length === 0 ? (
						<Text size="xs" c="dimmed" px={4}>
							{onlyModified
								? m.no_modified_subjects({}, { locale })
								: query || roleId !== undefined
									? m.no_matching_subject_policies({}, { locale })
									: m.no_subject_policies({}, { locale })}
						</Text>
					) : (
						items.map((subject) => {
							const isSelected =
								selection?.kind === 'subject' && selection.subjectKey === subject.subjectKey
							const isDirty = hasSubjectStagedChanges(draft, subject.subjectKey)
							return (
								<UnstyledButton
									key={subject.subjectKey}
									type="button"
									onClick={() => onSelect({ kind: 'subject', subjectKey: subject.subjectKey })}
									style={{
										padding: '6px 8px',
										borderRadius: 'var(--mantine-radius-sm)',
										background: isSelected ? 'var(--mantine-color-blue-light)' : 'transparent',
										border: isSelected
											? '1px solid var(--mantine-color-blue-outline)'
											: '1px solid transparent',
									}}
								>
									<Stack gap={3}>
										<Group justify="space-between" gap={4} wrap="nowrap">
											<Group gap={5} wrap="nowrap" style={{ minWidth: 0 }}>
												{isDirty && (
													<Box
														w={6}
														h={6}
														style={{
															borderRadius: '50%',
															background: 'var(--mantine-color-orange-6)',
															flexShrink: 0,
														}}
														title={m.has_unsaved_changes({}, { locale })}
													/>
												)}
												<Text size="xs" fw={isSelected ? 600 : 500} truncate>
													{subject.subjectKey}
												</Text>
											</Group>
											{subject.grantCount > 0 && (
												<Badge size="xs" variant="light" color="gray">
													{subject.grantCount}
													{' ' + m.rule_count_suffix({}, { locale })}
												</Badge>
											)}
										</Group>
										{subject.roleIds.length > 0 && (
											<Group gap={4} wrap="wrap">
												{subject.roleIds.slice(0, 4).map((rid) => (
													<Badge
														key={rid}
														size="xs"
														variant="outline"
														color="indigo"
														style={{ textTransform: 'none' }}
													>
														{roleNameMap.get(`role:${rid}`) ??
															m.referenced_role_number({ rid }, { locale })}
													</Badge>
												))}
												{subject.roleIds.length > 4 && (
													<Text size="10px" c="dimmed">
														+{subject.roleIds.length - 4}
													</Text>
												)}
											</Group>
										)}
									</Stack>
								</UnstyledButton>
							)
						})
					)}
					{!onlyModified && (
						<PageNavigation
							page={subjectPage}
							next={subjectsQuery.data.nextCursor}
							busy={subjectsQuery.isFetching}
						/>
					)}
				</Stack>
			)}
		</Stack>
	)
}
