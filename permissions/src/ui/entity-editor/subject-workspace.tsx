import { m } from '#i18n/messages'
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Code,
	Divider,
	Group,
	NumberInput,
	Paper,
	Popover,
	Select,
	Stack,
	Text,
} from '@mantine/core'
import { useEffect, useMemo, useState } from 'react'
import type {
	PermissionCatalogAction,
	PermissionOwnerPolicy,
	PermissionScope,
	PermissionScopeSelectorDto,
} from '../../contracts.ts'
import { ExpirySelectControl, resolveExpirySelection } from '../expiry-picker.tsx'
import { GrantTable } from '../grant-table.tsx'
import { managerScope, type ownerPolicyQuery, usePermissionLocale } from '../manager.scope.ts'
import { QuickAddBar } from '../quick-add-bar.tsx'
import { ScopeInput, type RecentContextPreset } from '../scope-input.tsx'
import {
	applyDraftToOwnerPolicy,
	normalizeSelector,
	roleRefKey,
	stageAddGrant,
	stageAddMembership,
	stageRemoveAddedMembership,
	stageRevokeMembership,
	stageUpdateAddedMembership,
	stageUpdateMembership,
	undoMembershipChange,
	type EntitySelection,
	type ProjectedMembershipRow,
	type ProjectedRole,
	type StagingDraft,
} from '../staging.ts'
import {
	actionLookupKey,
	compareNatural,
	comparePermissionPattern,
	EditStatus,
	errorMessage,
	expiryText,
	formatRemaining,
	IconFlask,
	IconPlus,
	IconUndo,
	IconX,
	PageStatus,
	scopeLabelMap,
	scopeText,
	shortDefinitionLabel,
	usePolicyEdit,
} from '../support.tsx'

export function SubjectWorkspace({
	subjectKey,
	subjectLabel,
	baselinePolicy,
	policyQuery,
	roles,
	roleNameMap,
	actions,
	scopes,
	draft,
	writable,
	refresh,
	policyRevision,
	recentContexts,
	onUseContext,
	onDraftChange,
	onSelect,
	onRefresh,
	onOpenExplain,
}: {
	readonly subjectKey: string
	readonly subjectLabel?: string
	readonly baselinePolicy: PermissionOwnerPolicy | undefined
	readonly policyQuery: ReturnType<typeof ownerPolicyQuery.useQuery>
	readonly roles: readonly ProjectedRole[]
	readonly roleNameMap: ReadonlyMap<string, string>
	readonly actions: readonly PermissionCatalogAction[]
	readonly scopes: readonly PermissionScope[]
	readonly draft: StagingDraft
	readonly writable: boolean
	readonly refresh: number
	readonly policyRevision: number
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: PermissionScopeSelectorDto, label: string): void
	onDraftChange(next: StagingDraft): void
	onSelect(selection: EntitySelection): void
	onRefresh(): void
	onOpenExplain(subjectKey: string): void
}) {
	const locale = usePermissionLocale()
	const { api, host } = managerScope.useWorkbench()
	const edit = usePolicyEdit(onRefresh)
	const [clearError, setClearError] = useState<string>()
	const [now, setNow] = useState(Date.now)

	// Bind Role popover
	const [bindOpen, setBindOpen] = useState(false)
	const [bindRoleKey, setBindRoleKey] = useState<string | null>(null)
	const [bindSelector, setBindSelector] = useState<PermissionScopeSelectorDto>([])
	const [bindExpiryPreset, setBindExpiryPreset] = useState('permanent')
	const [bindCustomMinutes, setBindCustomMinutes] = useState<number | string>(60)

	// Temporary Mute preset popover
	const [muteOpen, setMuteOpen] = useState(false)
	const [muteActionKey, setMuteActionKey] = useState<string | null>(null)
	const [muteSelector, setMuteSelector] = useState<PermissionScopeSelectorDto>([])
	const [muteMinutes, setMuteMinutes] = useState<number | string>(15)

	const selection: EntitySelection = { kind: 'subject', subjectKey }
	const projected = useMemo(
		() => applyDraftToOwnerPolicy(selection, baselinePolicy, draft),
		[subjectKey, baselinePolicy, draft],
	)

	const hasTemporary = projected.memberships.some((membership) => membership.expiresAt !== null)
	useEffect(() => {
		if (!hasTemporary) return
		const timer = setInterval(() => setNow(Date.now()), 5_000)
		return () => clearInterval(timer)
	}, [hasTemporary])

	const scopeMap = useMemo(() => scopeLabelMap(scopes), [scopes])

	const bindableRoles = useMemo(
		() =>
			roles
				.filter((r) => !r.isBase && r.status !== 'removed')
				.sort((a, b) => (b.rank ?? -1) - (a.rank ?? -1) || compareNatural(a.name, b.name))
				.map((r) => ({
					value: r.key,
					label: r.rank !== null ? `${r.name} (R${r.rank})` : r.name,
				})),
		[roles],
	)

	const muteActionOptions = useMemo(
		() =>
			[...actions]
				.sort(
					(a, b) =>
						compareNatural(
							shortDefinitionLabel(a.definition),
							shortDefinitionLabel(b.definition),
						) || comparePermissionPattern(a.action, b.action),
				)
				.map((a) => ({
					value: actionLookupKey(a.definition, a.action),
					label: `${a.label ?? a.action} · ${a.description} (${shortDefinitionLabel(a.definition)})`,
				})),
		[actions],
	)

	const sortedMemberships = useMemo(
		() =>
			[...projected.memberships].sort((a, b) => {
				const nameA = roleNameMap.get(roleRefKey(a.role)) ?? roleRefKey(a.role)
				const nameB = roleNameMap.get(roleRefKey(b.role)) ?? roleRefKey(b.role)
				return (
					compareNatural(nameA, nameB) ||
					compareNatural(
						scopeText(a.selector, scopeMap, locale),
						scopeText(b.selector, scopeMap, locale),
					)
				)
			}),
		[projected.memberships, roleNameMap, scopeMap, locale],
	)

	function submitBindRole() {
		if (!bindRoleKey) return
		const target = roles.find((r) => r.key === bindRoleKey)
		if (!target) return
		const expiresAt = resolveExpirySelection(bindExpiryPreset, bindCustomMinutes, locale)
		onDraftChange(
			stageAddMembership(draft, {
				subjectKey,
				role: target.ref,
				selector: normalizeSelector(bindSelector),
				expiresAt,
			}),
		)
		setBindOpen(false)
		setBindRoleKey(null)
		setBindSelector([])
		setBindExpiryPreset('permanent')
	}

	function submitTempMute() {
		if (!muteActionKey) return
		const meta = actions.find((a) => actionLookupKey(a.definition, a.action) === muteActionKey)
		if (!meta) return
		const mins = typeof muteMinutes === 'number' && muteMinutes > 0 ? muteMinutes : 15
		onDraftChange(
			stageAddGrant(draft, {
				owner: { kind: 'subject', subjectKey },
				definition: meta.definition,
				pattern: meta.action,
				selector: normalizeSelector(muteSelector),
				effect: 'deny',
				expiresAt: Date.now() + mins * 60_000,
			}),
		)
		setMuteOpen(false)
		setMuteActionKey(null)
		setMuteSelector([])
	}

	async function clearSubject() {
		setClearError(undefined)
		if (
			await host.confirm({
				title: m.clear_subject_confirm({ subjectKey }, { locale }),
				message: m.clear_subject_explanation({}, { locale }),
				confirmLabel: m.clear_subject_policy({}, { locale }),
				tone: 'danger',
			})
		) {
			await edit.run(() =>
				api.clearSubjectPolicyDto({ subjectKey, expectedRevision: policyRevision }),
			)
		}
	}

	return (
		<Stack gap="xs" style={{ flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden' }}>
			{/* Subject Header */}
			<Paper withBorder p="xs" radius="sm" style={{ flexShrink: 0 }}>
				<Stack gap={6}>
					<Group justify="space-between" align="center" wrap="wrap" gap="xs">
						<Group gap="xs" align="center" wrap="wrap">
							<Text fw={700} size="sm">
								{subjectLabel ?? subjectKey}
							</Text>
							<Code fz="xs">{subjectKey}</Code>
							{baselinePolicy?.isSuperSubject && (
								<Badge size="sm" color="violet" variant="filled">
									{m.super_subject({}, { locale })}
								</Badge>
							)}
						</Group>

						<Group gap="xs" wrap="wrap">
							<Button
								size="xs"
								variant="light"
								leftSection={<IconFlask size={13} />}
								onClick={() => onOpenExplain(subjectKey)}
							>
								{m.simulate({}, { locale })}
							</Button>

							{writable && (
								<>
									<Popover
										opened={muteOpen}
										onChange={setMuteOpen}
										position="bottom-end"
										withArrow
										shadow="md"
										width={380}
									>
										<Popover.Target>
											<Button
												size="xs"
												variant="light"
												color="orange"
												onClick={() => setMuteOpen((v) => !v)}
											>
												{m.temporary_mute({}, { locale })}
											</Button>
										</Popover.Target>
										<Popover.Dropdown>
											<Stack gap="xs">
												<Text size="xs" fw={600}>
													{m.temporary_deny_description({}, { locale })}
												</Text>
												<Select
													size="xs"
													label={m.target_action({}, { locale })}
													placeholder={m.search_action_to_deny({}, { locale })}
													searchable
													comboboxProps={{ withinPortal: false }}
													data={muteActionOptions}
													value={muteActionKey}
													onChange={setMuteActionKey}
												/>
												<NumberInput
													size="xs"
													label={m.duration_minutes({}, { locale })}
													min={1}
													allowDecimal={false}
													value={muteMinutes}
													onChange={setMuteMinutes}
												/>
												<ScopeInput
													value={muteSelector}
													onChange={setMuteSelector}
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
														onClick={() => setMuteOpen(false)}
													>
														{m.cancel({}, { locale })}
													</Button>
													<Button
														size="compact-xs"
														color="orange"
														disabled={!muteActionKey}
														onClick={submitTempMute}
													>
														{m.add_deny_rule({}, { locale })}
													</Button>
												</Group>
											</Stack>
										</Popover.Dropdown>
									</Popover>

									<Button
										size="xs"
										variant="subtle"
										color="red"
										loading={edit.pending}
										onClick={() =>
											void clearSubject().catch((caught: unknown) =>
												setClearError(errorMessage(caught, locale)),
											)
										}
									>
										{m.clear_subject_policy({}, { locale })}
									</Button>
								</>
							)}
						</Group>
					</Group>

					<Divider />

					{/* Role Memberships Chips */}
					<Group gap={6} align="center" wrap="wrap">
						<Text size="xs" c="dimmed" fw={500}>
							{m.role_membership_label({}, { locale })}
						</Text>
						{sortedMemberships.length === 0 ? (
							<Text size="xs" c="dimmed">
								{m.only_everyone({}, { locale })}
							</Text>
						) : (
							sortedMemberships.map((membership) => (
								<SubjectMembershipChip
									key={membership.rowKey}
									membership={membership}
									roleNameMap={roleNameMap}
									scopes={scopes}
									scopeMap={scopeMap}
									now={now}
									writable={writable}
									draft={draft}
									recentContexts={recentContexts}
									onUseContext={onUseContext}
									onDraftChange={onDraftChange}
									onJumpToRole={() => onSelect(membership.role)}
								/>
							))
						)}

						{writable && bindableRoles.length > 0 && (
							<Popover
								opened={bindOpen}
								onChange={setBindOpen}
								position="bottom-start"
								withArrow
								shadow="md"
								width={380}
							>
								<Popover.Target>
									<Button
										size="compact-xs"
										variant="light"
										leftSection={<IconPlus size={11} />}
										onClick={() => setBindOpen((v) => !v)}
									>
										{m.bind_role({}, { locale })}
									</Button>
								</Popover.Target>
								<Popover.Dropdown>
									<Stack gap="xs">
										<Text size="xs" fw={600}>
											{m.assign_role_to_subject({}, { locale })}
										</Text>
										<Select
											size="xs"
											label={m.role({}, { locale })}
											placeholder={m.select_role_by_name({}, { locale })}
											searchable
											comboboxProps={{ withinPortal: false }}
											data={bindableRoles}
											value={bindRoleKey}
											onChange={setBindRoleKey}
										/>
										<ScopeInput
											value={bindSelector}
											onChange={setBindSelector}
											scopes={scopes}
											recentContexts={recentContexts}
											onUseContext={onUseContext}
											multiple
											withinPortal={false}
										/>
										<Group gap="xs" align="center">
											<Text size="xs" c="dimmed">
												{m.expiration_label({}, { locale })}
											</Text>
											<ExpirySelectControl
												preset={bindExpiryPreset}
												customMinutes={bindCustomMinutes}
												onPresetChange={setBindExpiryPreset}
												onCustomMinutesChange={setBindCustomMinutes}
												withinPortal={false}
											/>
										</Group>
										<Group justify="flex-end" gap="xs">
											<Button
												size="compact-xs"
												variant="default"
												onClick={() => setBindOpen(false)}
											>
												{m.cancel({}, { locale })}
											</Button>
											<Button size="compact-xs" disabled={!bindRoleKey} onClick={submitBindRole}>
												{m.add_membership({}, { locale })}
											</Button>
										</Group>
									</Stack>
								</Popover.Dropdown>
							</Popover>
						)}
					</Group>

					{clearError && (
						<Alert color="red" py={4} px="xs" role="alert">
							<Text size="xs">{clearError}</Text>
						</Alert>
					)}
					<EditStatus edit={edit} />
				</Stack>
			</Paper>

			<PageStatus query={policyQuery} />

			<GrantTable
				owner={{ kind: 'subject', subjectKey }}
				directGrants={projected.directGrants}
				inheritedGrants={projected.inheritedGrants}
				actions={actions}
				scopes={scopes}
				roles={roles}
				roleNameMap={roleNameMap}
				draft={draft}
				writable={writable}
				refresh={refresh}
				truncated={baselinePolicy?.truncated === true}
				recentContexts={recentContexts}
				onUseContext={onUseContext}
				onDraftChange={onDraftChange}
				onJumpToRole={onSelect}
			/>

			{writable && (
				<QuickAddBar
					owner={{ kind: 'subject', subjectKey }}
					actions={actions}
					scopes={scopes}
					draft={draft}
					recentContexts={recentContexts}
					onUseContext={onUseContext}
					onDraftChange={onDraftChange}
				/>
			)}
		</Stack>
	)
}

function SubjectMembershipChip({
	membership,
	roleNameMap,
	scopes,
	scopeMap,
	now,
	writable,
	draft,
	recentContexts,
	onUseContext,
	onDraftChange,
	onJumpToRole,
}: {
	readonly membership: ProjectedMembershipRow
	readonly roleNameMap: ReadonlyMap<string, string>
	readonly scopes: readonly PermissionScope[]
	readonly scopeMap: ReadonlyMap<string, PermissionScope>
	readonly now: number
	readonly writable: boolean
	readonly draft: StagingDraft
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: PermissionScopeSelectorDto, label: string): void
	onDraftChange(next: StagingDraft): void
	onJumpToRole(): void
}) {
	const locale = usePermissionLocale()
	const [opened, setOpened] = useState(false)
	const rk = roleRefKey(membership.role)
	const roleName =
		roleNameMap.get(rk) ??
		(membership.role.kind === 'role'
			? m.role_number({ roleId: membership.role.roleId }, { locale })
			: membership.role.ref)
	const isRemoved = membership.status === 'removed'
	const scopeSummary =
		membership.selector.length > 0 ? ` · ${scopeText(membership.selector, scopeMap, locale)}` : ''
	const expirySummary =
		membership.expiresAt !== null ? ` · ${formatRemaining(membership.expiresAt, now, locale)}` : ''

	const color =
		membership.status === 'added'
			? 'green'
			: membership.status === 'modified'
				? 'orange'
				: membership.status === 'removed'
					? 'red'
					: 'indigo'

	function update(patch: {
		readonly selector?: PermissionScopeSelectorDto
		readonly expiresAt?: number | null
	}) {
		if (membership.localId) {
			onDraftChange(stageUpdateAddedMembership(draft, membership.localId, patch))
		} else if (membership.baseline) {
			onDraftChange(stageUpdateMembership(draft, membership.baseline, patch))
		}
	}

	function removeOrUndo() {
		if (membership.localId) {
			onDraftChange(stageRemoveAddedMembership(draft, membership.localId))
		} else if (membership.baseline) {
			if (isRemoved) {
				onDraftChange(undoMembershipChange(draft, membership.baseline.membershipId))
			} else {
				onDraftChange(stageRevokeMembership(draft, membership.baseline))
			}
		}
	}

	const badge = (
		<Badge
			size="md"
			variant={isRemoved ? 'outline' : 'light'}
			color={color}
			style={{
				textTransform: 'none',
				cursor: 'pointer',
				textDecoration: isRemoved ? 'line-through' : undefined,
			}}
			title={`${roleName}${scopeSummary} · ${expiryText(membership.expiresAt, locale)}`}
			onClick={() => setOpened((v) => !v)}
			rightSection={
				writable ? (
					<ActionIcon
						size={14}
						variant="transparent"
						color={color}
						title={
							isRemoved ? m.restore_membership({}, { locale }) : m.revoke_membership({}, { locale })
						}
						aria-label={
							isRemoved
								? m.restore_role_membership({ roleName }, { locale })
								: m.revoke_role_membership({ roleName }, { locale })
						}
						onClick={(event) => {
							event.stopPropagation()
							removeOrUndo()
						}}
					>
						{isRemoved ? <IconUndo size={10} /> : <IconX size={10} />}
					</ActionIcon>
				) : undefined
			}
		>
			{roleName}
			{scopeSummary}
			{expirySummary}
		</Badge>
	)

	if (!opened) return badge

	return (
		<Popover opened onChange={setOpened} position="bottom-start" withArrow shadow="md" width={380}>
			<Popover.Target>{badge}</Popover.Target>
			<Popover.Dropdown>
				<SubjectMembershipPopoverBody
					roleName={roleName}
					membership={membership}
					scopes={scopes}
					recentContexts={recentContexts}
					onUseContext={onUseContext}
					writable={writable && !isRemoved}
					onUpdate={update}
					onClose={() => setOpened(false)}
					onJumpToRole={() => {
						setOpened(false)
						onJumpToRole()
					}}
				/>
			</Popover.Dropdown>
		</Popover>
	)
}

function SubjectMembershipPopoverBody({
	roleName,
	membership,
	scopes,
	recentContexts,
	onUseContext,
	writable,
	onUpdate,
	onClose,
	onJumpToRole,
}: {
	readonly roleName: string
	readonly membership: ProjectedMembershipRow
	readonly scopes: readonly PermissionScope[]
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: PermissionScopeSelectorDto, label: string): void
	readonly writable: boolean
	onUpdate(patch: {
		readonly selector?: PermissionScopeSelectorDto
		readonly expiresAt?: number | null
	}): void
	onClose(): void
	onJumpToRole(): void
}) {
	const locale = usePermissionLocale()
	const [selectorDraft, setSelectorDraft] = useState<PermissionScopeSelectorDto>(
		membership.selector,
	)
	const [expiryPreset, setExpiryPreset] = useState(
		membership.expiresAt === null ? 'permanent' : 'keep',
	)
	const [customMinutes, setCustomMinutes] = useState<number | string>(60)
	const scopeMap = useMemo(() => scopeLabelMap(scopes), [scopes])

	function apply() {
		const nextSelector = normalizeSelector(selectorDraft)
		if (nextSelector.length > 0) {
			onUseContext?.(nextSelector, scopeText(nextSelector, scopeMap, locale))
		}
		const nextExpiry =
			expiryPreset === 'keep'
				? membership.expiresAt
				: resolveExpirySelection(expiryPreset, customMinutes, locale)
		onUpdate({ selector: nextSelector, expiresAt: nextExpiry })
		onClose()
	}

	return (
		<Stack gap="xs">
			<Group justify="space-between" align="center">
				<Text size="xs" fw={600}>
					{m.role_membership_heading({}, { locale })}
					{roleName}
				</Text>
				<Button size="compact-xs" variant="subtle" onClick={onJumpToRole}>
					{m.open_role_editor({}, { locale })}
				</Button>
			</Group>
			{writable ? (
				<>
					<ScopeInput
						value={selectorDraft}
						onChange={setSelectorDraft}
						scopes={scopes}
						recentContexts={recentContexts}
						onUseContext={onUseContext}
						multiple
						withinPortal={false}
					/>
					<Group gap="xs" align="center">
						<Text size="xs" c="dimmed">
							{m.expiration_label({}, { locale })}
						</Text>
						{expiryPreset === 'keep' ? (
							<Group gap={4}>
								<Text size="xs">{expiryText(membership.expiresAt, locale)}</Text>
								<Button
									size="compact-xs"
									variant="subtle"
									onClick={() => setExpiryPreset('permanent')}
								>
									{m.edit({}, { locale })}
								</Button>
							</Group>
						) : (
							<ExpirySelectControl
								preset={expiryPreset}
								customMinutes={customMinutes}
								onPresetChange={setExpiryPreset}
								onCustomMinutesChange={setCustomMinutes}
								withinPortal={false}
							/>
						)}
					</Group>
					<Group justify="flex-end" gap="xs">
						<Button size="compact-xs" variant="default" onClick={onClose}>
							{m.cancel({}, { locale })}
						</Button>
						<Button size="compact-xs" onClick={apply}>
							{m.apply({}, { locale })}
						</Button>
					</Group>
				</>
			) : (
				<Text size="xs" c="dimmed">
					{m.expires_label({}, { locale })}
					{expiryText(membership.expiresAt, locale)}
				</Text>
			)}
		</Stack>
	)
}
