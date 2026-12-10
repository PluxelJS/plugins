import { m } from '#i18n/messages'
import {
	ActionIcon,
	Alert,
	Badge,
	Box,
	Button,
	Group,
	Paper,
	Stack,
	Table,
	Text,
	TextInput,
} from '@mantine/core'
import { useEffect, useMemo, useState } from 'react'
import type {
	PermissionMembership,
	PermissionScope,
	PermissionScopeSelectorDto,
} from '../../contracts.ts'
import { CandidateInput } from '../candidate-input.tsx'
import {
	ExpiryBadgePicker,
	ExpirySelectControl,
	resolveExpirySelection,
} from '../expiry-picker.tsx'
import { ClientPaginationBar } from '../grant-table.tsx'
import { roleMembersQuery, usePermissionLocale } from '../manager.scope.ts'
import { ContextChipsEditor, type RecentContextPreset } from '../scope-input.tsx'
import {
	stageAddMembership,
	stageRemoveAddedMembership,
	stageRevokeMembership,
	stageUpdateAddedMembership,
	stageUpdateMembership,
	undoMembershipChange,
	type ProjectedMembershipRow,
	type ProjectedRole,
	type StagingDraft,
} from '../staging.ts'
import {
	compareNatural,
	errorMessage,
	expiryText,
	IconPlus,
	IconSearch,
	IconTrash,
	IconUndo,
	PageNavigation,
	PageStatus,
	scopeLabelMap,
	scopeText,
	usePageCursor,
} from '../support.tsx'

const MEMBERS_PAGE_SIZE = 50

export function RoleMembersSection({
	role,
	memberships,
	scopes,
	draft,
	writable,
	refresh,
	truncated,
	recentContexts,
	onUseContext,
	onDraftChange,
	onSelectSubject,
}: {
	readonly role: ProjectedRole
	readonly memberships: readonly ProjectedMembershipRow[]
	readonly scopes: readonly PermissionScope[]
	readonly draft: StagingDraft
	readonly writable: boolean
	readonly refresh: number
	readonly truncated: boolean
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: PermissionScopeSelectorDto, label: string): void
	onDraftChange(next: StagingDraft): void
	onSelectSubject(subjectKey: string): void
}) {
	const locale = usePermissionLocale()
	const [subjectKey, setSubjectKey] = useState('')
	const [selector, setSelector] = useState<PermissionScopeSelectorDto>([])
	const [expiryPreset, setExpiryPreset] = useState('permanent')
	const [customMinutes, setCustomMinutes] = useState<number | string>(60)
	const [error, setError] = useState<string>()
	const [now, setNow] = useState(Date.now)
	const [search, setSearch] = useState('')
	const [page, setPage] = useState(1)
	const [showAll, setShowAll] = useState(false)
	const [serverMembersOpen, setServerMembersOpen] = useState(false)

	const scopeMap = useMemo(() => scopeLabelMap(scopes), [scopes])

	const hasTemporary = memberships.some((membership) => membership.expiresAt !== null)
	useEffect(() => {
		if (!hasTemporary) return
		const timer = setInterval(() => setNow(Date.now()), 5_000)
		return () => clearInterval(timer)
	}, [hasTemporary])

	const needle = search.trim().toLowerCase()
	useEffect(() => {
		setPage(1)
	}, [needle, role.key])

	const filteredMemberships = useMemo(() => {
		const matched = needle
			? memberships.filter((row) => {
					if (row.subjectKey.toLowerCase().includes(needle)) return true
					return row.selector.some(
						(term) =>
							term.key.toLowerCase().includes(needle) ||
							scopeText([term], scopeMap, locale).toLowerCase().includes(needle) ||
							term.values.some((val) => val.toLowerCase().includes(needle)),
					)
				})
			: [...memberships]
		return matched.sort(
			(a, b) =>
				compareNatural(a.subjectKey, b.subjectKey) ||
				(a.selector.length > 0 ? 1 : 0) - (b.selector.length > 0 ? 1 : 0) ||
				compareNatural(
					scopeText(a.selector, scopeMap, locale),
					scopeText(b.selector, scopeMap, locale),
				) ||
				compareNatural(a.rowKey, b.rowKey),
		)
	}, [memberships, needle, scopeMap, locale])

	const totalPages = Math.max(1, Math.ceil(filteredMemberships.length / MEMBERS_PAGE_SIZE))
	const safePage = Math.min(page, totalPages)
	const visibleMemberships = useMemo(() => {
		if (showAll || filteredMemberships.length <= MEMBERS_PAGE_SIZE) return filteredMemberships
		const start = (safePage - 1) * MEMBERS_PAGE_SIZE
		return filteredMemberships.slice(start, start + MEMBERS_PAGE_SIZE)
	}, [filteredMemberships, showAll, safePage])

	function addMember() {
		setError(undefined)
		const trimmed = subjectKey.trim()
		if (!trimmed) return
		try {
			const expiresAt = resolveExpirySelection(expiryPreset, customMinutes, locale)
			onDraftChange(
				stageAddMembership(draft, {
					subjectKey: trimmed,
					role: role.ref,
					selector,
					expiresAt,
				}),
			)
			setSubjectKey('')
			setSelector([])
		} catch (caught) {
			setError(errorMessage(caught, locale))
		}
	}

	function updateMember(
		row: ProjectedMembershipRow,
		patch: { readonly selector?: PermissionScopeSelectorDto; readonly expiresAt?: number | null },
	) {
		if (row.localId) {
			onDraftChange(stageUpdateAddedMembership(draft, row.localId, patch))
		} else if (row.baseline) {
			onDraftChange(stageUpdateMembership(draft, row.baseline, patch))
		}
	}

	function revokeOrUndo(row: ProjectedMembershipRow) {
		if (row.localId) {
			onDraftChange(stageRemoveAddedMembership(draft, row.localId))
		} else if (row.baseline) {
			if (row.status === 'removed') {
				onDraftChange(undoMembershipChange(draft, row.baseline.membershipId))
			} else {
				onDraftChange(stageRevokeMembership(draft, row.baseline))
			}
		}
	}

	return (
		<Stack gap="xs" style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
			{truncated && role.roleId !== null && (
				<Alert color="yellow" py={6} px="xs" style={{ flexShrink: 0 }}>
					<Stack gap={6}>
						<Group justify="space-between" align="center" gap="xs" wrap="wrap">
							<Text size="xs">{m.members_snapshot_truncated({}, { locale })}</Text>
							<Button
								size="compact-xs"
								variant={serverMembersOpen ? 'filled' : 'light'}
								color="yellow"
								onClick={() => setServerMembersOpen((v) => !v)}
							>
								{serverMembersOpen
									? m.close_server_pagination({}, { locale })
									: m.server_pagination({}, { locale })}
							</Button>
						</Group>
						{serverMembersOpen && (
							<TruncatedRoleMembersBrowser
								roleId={role.roleId}
								scopes={scopes}
								draft={draft}
								writable={writable}
								refresh={refresh}
								onDraftChange={onDraftChange}
								onSelectSubject={onSelectSubject}
							/>
						)}
					</Stack>
				</Alert>
			)}

			{writable && (
				<Paper withBorder p="xs" radius="sm" style={{ flexShrink: 0 }}>
					<Stack gap="xs">
						<Text size="xs" fw={600}>
							{m.add_members_to_role({}, { locale })}
						</Text>
						<Group align="start" gap="xs" wrap="wrap">
							<Box style={{ flex: 1, minWidth: 220 }}>
								<CandidateInput
									size="xs"
									placeholder={m.search_subject_key({}, { locale })}
									required={false}
									value={subjectKey}
									filter={{ kind: 'subject' }}
									onChange={setSubjectKey}
									onPick={({ candidate: c }) => {
										if (c.kind === 'subject') setSubjectKey(c.subjectKey)
									}}
								/>
							</Box>
							<ExpirySelectControl
								preset={expiryPreset}
								customMinutes={customMinutes}
								onPresetChange={setExpiryPreset}
								onCustomMinutesChange={setCustomMinutes}
							/>
							<Button
								size="xs"
								leftSection={<IconPlus size={12} />}
								disabled={!subjectKey.trim()}
								onClick={addMember}
							>
								{m.bind_member({}, { locale })}
							</Button>
						</Group>
						<Group gap="xs" align="center">
							<Text size="xs" c="dimmed">
								{m.restrict_context({}, { locale })}
							</Text>
							<ContextChipsEditor
								value={selector}
								scopes={scopes}
								recentContexts={recentContexts}
								onUseContext={onUseContext}
								onChange={setSelector}
							/>
						</Group>
						{error && (
							<Alert color="red" py={4} px="xs">
								<Text size="xs">{error}</Text>
							</Alert>
						)}
					</Stack>
				</Paper>
			)}

			{/* Members Search Bar */}
			<Group
				justify="space-between"
				align="center"
				gap="xs"
				wrap="wrap"
				data-testid="members-search-bar"
				style={{ flexShrink: 0 }}
			>
				<TextInput
					size="xs"
					type="search"
					placeholder={m.filter_subject_or_context({}, { locale })}
					leftSection={<IconSearch size={13} />}
					value={search}
					onChange={({ currentTarget }) => setSearch(currentTarget.value)}
					style={{ flex: 1, minWidth: 200, maxWidth: 320 }}
				/>
				<Text size="xs" c="dimmed">
					{m.membership_result_count({ count: filteredMemberships.length }, { locale })}
					{needle ? m.total_unfiltered_bindings({ length: memberships.length }, { locale }) : ''}
				</Text>
			</Group>

			<Box
				data-testid="members-table-scroll"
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
					style={{ minWidth: 560, borderCollapse: 'separate', borderSpacing: 0 }}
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
							<Table.Th>{m.subject({}, { locale })}</Table.Th>
							<Table.Th>{m.context({}, { locale })}</Table.Th>
							<Table.Th w={130}>{m.expiration({}, { locale })}</Table.Th>
							<Table.Th w={90} ta="right">
								{m.actions({}, { locale })}
							</Table.Th>
						</Table.Tr>
					</Table.Thead>
					<Table.Tbody>
						{visibleMemberships.length === 0 ? (
							<Table.Tr>
								<Table.Td colSpan={4}>
									<Text size="sm" c="dimmed" ta="center" py="md">
										{memberships.length === 0
											? m.no_explicit_memberships({}, { locale })
											: m.no_matching_memberships({}, { locale })}
									</Text>
								</Table.Td>
							</Table.Tr>
						) : (
							visibleMemberships.map((row) => {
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
										style={{ background: rowBg, opacity: isRemoved ? 0.6 : 1 }}
									>
										<Table.Td>
											<Group gap={6} wrap="nowrap">
												<Button
													size="compact-xs"
													variant="subtle"
													px={4}
													onClick={() => onSelectSubject(row.subjectKey)}
												>
													{row.subjectKey}
												</Button>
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
										</Table.Td>
										<Table.Td>
											<ContextChipsEditor
												value={row.selector}
												scopes={scopes}
												maxVisibleChips={2}
												recentContexts={recentContexts}
												onUseContext={onUseContext}
												writable={writable && !isRemoved}
												onChange={(nextSelector) => updateMember(row, { selector: nextSelector })}
											/>
										</Table.Td>
										<Table.Td>
											<ExpiryBadgePicker
												expiresAt={row.expiresAt}
												now={now}
												writable={writable && !isRemoved}
												onChange={(expiresAt) => updateMember(row, { expiresAt })}
											/>
										</Table.Td>
										<Table.Td ta="right">
											{writable && (
												<Group gap={4} justify="flex-end" wrap="nowrap">
													{row.status === 'modified' && row.membershipId !== null && (
														<ActionIcon
															size="xs"
															variant="subtle"
															color="orange"
															title={m.undo_membership_edit({}, { locale })}
															aria-label={m.undo_membership_edit({}, { locale })}
															onClick={() =>
																onDraftChange(undoMembershipChange(draft, row.membershipId!))
															}
														>
															<IconUndo size={12} />
														</ActionIcon>
													)}
													<ActionIcon
														size="xs"
														variant="subtle"
														color={isRemoved ? 'blue' : 'red'}
														title={
															isRemoved
																? m.restore_membership({}, { locale })
																: m.revoke_membership({}, { locale })
														}
														aria-label={
															isRemoved
																? m.restore_membership({}, { locale })
																: m.revoke_membership({}, { locale })
														}
														onClick={() => revokeOrUndo(row)}
													>
														{isRemoved ? <IconUndo size={12} /> : <IconTrash size={12} />}
													</ActionIcon>
												</Group>
											)}
										</Table.Td>
									</Table.Tr>
								)
							})
						)}
						{filteredMemberships.length > MEMBERS_PAGE_SIZE && (
							<Table.Tr bg="var(--mantine-color-default-hover)">
								<Table.Td colSpan={4}>
									<ClientPaginationBar
										label={m.memberships({}, { locale })}
										page={safePage}
										totalPages={totalPages}
										totalItems={filteredMemberships.length}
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

function TruncatedRoleMembersBrowser({
	roleId,
	scopes,
	draft,
	writable,
	refresh,
	onDraftChange,
	onSelectSubject,
}: {
	readonly roleId: number
	readonly scopes: readonly PermissionScope[]
	readonly draft: StagingDraft
	readonly writable: boolean
	readonly refresh: number
	onDraftChange(next: StagingDraft): void
	onSelectSubject(subjectKey: string): void
}) {
	const locale = usePermissionLocale()
	const page = usePageCursor(`role-members:${roleId}:${refresh}`)
	const query = roleMembersQuery.useQuery({
		refresh,
		roleId,
		...(page.cursor ? { cursor: page.cursor } : {}),
	})
	const scopeMap = useMemo(() => scopeLabelMap(scopes), [scopes])

	function toggleRevoke(membership: PermissionMembership) {
		if (membership.membershipId in draft.revokedMemberships) {
			onDraftChange(undoMembershipChange(draft, membership.membershipId))
		} else {
			onDraftChange(stageRevokeMembership(draft, membership))
		}
	}

	return (
		<Paper withBorder p="xs" radius="xs">
			<Stack gap="xs">
				<PageStatus query={query} page={page} />
				{query.data && (
					<Stack gap={4}>
						{query.data.items.length === 0 ? (
							<Text size="xs" c="dimmed">
								{m.no_server_memberships({}, { locale })}
							</Text>
						) : (
							query.data.items.map((membership) => {
								const revoked = membership.membershipId in draft.revokedMemberships
								return (
									<Group
										key={membership.membershipId}
										justify="space-between"
										align="center"
										gap="xs"
										wrap="nowrap"
									>
										<Group gap={6} wrap="wrap" style={{ minWidth: 0, flex: 1 }}>
											<Button
												size="compact-xs"
												variant="subtle"
												px={4}
												td={revoked ? 'line-through' : undefined}
												onClick={() => onSelectSubject(membership.subjectKey)}
											>
												{membership.subjectKey}
											</Button>
											<Text size="xs" c="dimmed" truncate>
												{scopeText(membership.selector, scopeMap, locale)} ·{' '}
												{expiryText(membership.expiresAt, locale)}
											</Text>
										</Group>
										{writable && (
											<Button
												size="compact-xs"
												variant="subtle"
												color={revoked ? 'blue' : 'red'}
												onClick={() => toggleRevoke(membership)}
											>
												{revoked
													? m.restore_membership({}, { locale })
													: m.mark_for_revocation({}, { locale })}
											</Button>
										)}
									</Group>
								)
							})
						)}
						<PageNavigation page={page} next={query.data.nextCursor} busy={query.isFetching} />
					</Stack>
				)}
			</Stack>
		</Paper>
	)
}
