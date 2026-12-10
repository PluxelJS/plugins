import { m } from '#i18n/messages'
import {
	Alert,
	Badge,
	Button,
	Drawer,
	Group,
	Select,
	Stack,
	Switch,
	Table,
	Text,
	TextInput,
} from '@mantine/core'
import { formatPluginDefinitionReference, parsePluginDefinitionReference } from '@pluxel/core'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import type {
	PermissionCatalogAction,
	PermissionExplanation,
	PermissionOwner,
	PermissionScope,
	PermissionScopeSelectorDto,
} from '../contracts.ts'
import { actionAddress, CandidateInput } from './candidate-input.tsx'
import { usePermissionLocale, managerScope } from './manager.scope.ts'
import { ScopeInput, scopeResources, selectedResources } from './scope-input.tsx'
import {
	actionLookupKey,
	compareNatural,
	comparePermissionPattern,
	errorMessage,
	expiryText,
	ownerText,
	scopeLabelMap,
	scopeText,
	shortDefinitionLabel,
} from './support.tsx'

export function ExplainDrawer({
	opened,
	onClose,
	initialSubjectKey,
	actions,
	scopes,
	roleNameMap,
	refresh,
	onJumpToOwner,
	withinPortal = true,
}: {
	readonly opened: boolean
	onClose(): void
	readonly initialSubjectKey?: string
	readonly actions: readonly PermissionCatalogAction[]
	readonly scopes: readonly PermissionScope[]
	readonly roleNameMap: ReadonlyMap<string, string>
	readonly refresh: number
	onJumpToOwner(owner: PermissionOwner): void
	readonly withinPortal?: boolean
}) {
	const locale = usePermissionLocale()
	const reasons = {
		super_subject: m.deployment_super_subject({}, { locale }),
		rule: m.allowed_by_rule({}, { locale }),
		default: m.allowed_by_default({}, { locale }),
		explicit_deny: m.denied_by_rule({}, { locale }),
		default_deny: m.denied_by_default({}, { locale }),
		undeclared: m.undeclared_action({}, { locale }),
	} as const

	const tiers = {
		subject: m.direct_subject_rule({}, { locale }),
		role: m.explicit_role({}, { locale }),
		base: m.always_active_base_role({}, { locale }),
	} as const
	const statuses = {
		matched: m.match({}, { locale }),
		shadowed: m.lower_rule_specificity({}, { locale }),
		'scope-mismatch': m.scope_mismatch({}, { locale }),
		'unregistered-scope': m.scope_unregistered({}, { locale }),
		expired: m.expired({}, { locale }),
	} as const
	const effects = {
		allow: m.allow({}, { locale }),
		deny: m.deny({}, { locale }),
		unset: m.unset({}, { locale }),
	} as const

	const { api } = managerScope.useWorkbench()
	const [subjectKey, setSubjectKey] = useState(initialSubjectKey ?? '')
	const [selectedActionKey, setSelectedActionKey] = useState<string | null>(null)
	const [manualMode, setManualMode] = useState(false)
	const [manualDefinition, setManualDefinition] = useState('')
	const [manualAction, setManualAction] = useState('')
	const [context, setContext] = useState<PermissionScopeSelectorDto>([])
	const [result, setResult] = useState<{ data: PermissionExplanation; refresh: number }>()
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string>()

	useEffect(() => {
		if (opened && initialSubjectKey) {
			setSubjectKey(initialSubjectKey)
		}
	}, [opened, initialSubjectKey])

	const scopeMap = useMemo(() => scopeLabelMap(scopes), [scopes])

	const actionByKey = useMemo(() => {
		const map = new Map<string, PermissionCatalogAction>()
		for (const item of actions) {
			map.set(actionLookupKey(item.definition, item.action), item)
		}
		return map
	}, [actions])

	const groupedActions = useMemo(() => {
		const groups = new Map<string, { value: string; label: string; action: string }[]>()
		for (const item of actions) {
			const groupLabel = shortDefinitionLabel(item.definition)
			let list = groups.get(groupLabel)
			if (!list) {
				list = []
				groups.set(groupLabel, list)
			}
			list.push({
				value: actionLookupKey(item.definition, item.action),
				label: `${item.label ?? item.action} · ${item.description}`,
				action: item.action,
			})
		}
		return [...groups.entries()]
			.sort(([a], [b]) => compareNatural(a, b))
			.map(([group, items]) => ({
				group,
				items: items
					.sort((a, b) => comparePermissionPattern(a.action, b.action))
					.map(({ value, label }) => ({ value, label })),
			}))
	}, [actions])

	const chosenActionMeta = selectedActionKey ? actionByKey.get(selectedActionKey) : undefined
	const testedAction = manualMode
		? actionAddress(manualDefinition, manualAction)
		: chosenActionMeta
			? { definition: chosenActionMeta.definition, action: chosenActionMeta.action }
			: undefined

	async function submit(event: FormEvent) {
		event.preventDefault()
		setError(undefined)
		setResult(undefined)
		setPending(true)
		try {
			const definition = manualMode
				? parsePluginDefinitionReference(manualDefinition)
				: chosenActionMeta?.definition
			const action = manualMode ? manualAction.trim() : chosenActionMeta?.action
			if (!definition || !action) {
				throw new TypeError(m.select_simulation_action({}, { locale }))
			}
			const data = await api.explainDto({
				subjectKey: subjectKey.trim(),
				definition,
				action,
				scopes: scopeResources(context),
			})
			setResult({ data, refresh })
		} catch (caught) {
			setError(errorMessage(caught, locale))
		} finally {
			setPending(false)
		}
	}

	const snapshot = result?.data
	const source = snapshot?.source

	function roleLabel(roleId: number): string {
		return roleNameMap.get(`role:${roleId}`) ?? m.role_number({ roleId }, { locale })
	}

	function jump(owner: PermissionOwner) {
		onJumpToOwner(owner)
		onClose()
	}

	return (
		<Drawer
			opened={opened}
			onClose={onClose}
			position="right"
			size="lg"
			title={m.simulate({}, { locale })}
			withinPortal={withinPortal}
		>
			<Stack gap="md">
				<form onSubmit={(event) => void submit(event)}>
					<Stack gap="xs">
						<CandidateInput
							size="xs"
							label={m.subject_key({}, { locale })}
							placeholder={m.search_simulation_subject({}, { locale })}
							value={subjectKey}
							filter={{
								kind: 'subject',
								action: testedAction,
								scopes: selectedResources(context),
							}}
							onChange={setSubjectKey}
						/>

						<Group justify="space-between" align="center">
							<Text size="xs" fw={500}>
								{m.target_action({}, { locale })}
							</Text>
							<Switch
								size="xs"
								label={m.enter_offline_action({}, { locale })}
								checked={manualMode}
								onChange={({ currentTarget }) => setManualMode(currentTarget.checked)}
							/>
						</Group>

						{manualMode ? (
							<Group grow gap="xs">
								<TextInput
									size="xs"
									label={m.defining_plugin({}, { locale })}
									placeholder="package:@acme/reports::Reports"
									value={manualDefinition}
									onChange={({ currentTarget }) => setManualDefinition(currentTarget.value)}
									required
								/>
								<TextInput
									size="xs"
									label={m.exact_action({}, { locale })}
									placeholder="report.export"
									value={manualAction}
									onChange={({ currentTarget }) => setManualAction(currentTarget.value)}
									required
								/>
							</Group>
						) : (
							<Select
								size="xs"
								placeholder={m.search_action_catalog({}, { locale })}
								aria-label={m.select_target_action({}, { locale })}
								searchable
								data={groupedActions}
								value={selectedActionKey}
								onChange={setSelectedActionKey}
								required
							/>
						)}

						<ScopeInput
							value={context}
							onChange={setContext}
							scopes={scopes}
							action={testedAction}
							recommendedScopes={chosenActionMeta?.scopes}
						/>

						<Group justify="flex-end" mt="xs">
							<Button type="submit" size="xs" loading={pending}>
								{m.run_decision({}, { locale })}
							</Button>
						</Group>
					</Stack>
				</form>

				{error && (
					<Alert color="red" role="alert">
						{error}
					</Alert>
				)}

				{snapshot && (
					<Stack gap="xs">
						<Group gap="xs" wrap="wrap">
							<Badge size="md" color={snapshot.allowed ? 'green' : 'red'}>
								{m.actual({}, { locale })}
								{snapshot.allowed ? m.allow({}, { locale }) : m.deny({}, { locale })}
							</Badge>
							{!snapshot.enforced && (
								<Badge size="sm" variant="light" color="yellow">
									{m.preview_mode({}, { locale })}
								</Badge>
							)}
							<Text size="sm" fw={500}>
								{m.policy_heading({}, { locale }) + ' '}
								{reasons[snapshot.decision.reason]}
							</Text>
						</Group>

						<Group gap="md" wrap="wrap">
							<Text size="xs" c="dimmed">
								{m.highest_rank({}, { locale }) + ' '}
								{snapshot.maxRank ?? m.none({}, { locale })}
							</Text>
							<Text size="xs" c="dimmed">
								{m.policy_revision({}, { locale })}
								{snapshot.policyRevision}
							</Text>
							{!snapshot.decision.allowed && snapshot.decision.until !== undefined && (
								<Text size="xs" c="orange">
									{m.winning_deny_expires({}, { locale }) + ' '}
									{expiryText(snapshot.decision.until, locale)}
								</Text>
							)}
							{snapshot.expiresAt !== null && (
								<Text size="xs" c="dimmed">
									{m.next_possible_change({}, { locale }) + ' '}
									{expiryText(snapshot.expiresAt, locale)}
								</Text>
							)}
						</Group>

						{result.refresh !== refresh && (
							<Alert color="yellow" py={6}>
								<Text size="xs">{m.simulation_policy_refreshed({}, { locale })}</Text>
							</Alert>
						)}

						{source?.kind === 'grant' && (
							<Group gap="xs">
								<Button size="xs" variant="light" onClick={() => jump(source.grant.owner)}>
									{m.edit_rule_owner(
										{ owner: ownerText(source.grant.owner, roleNameMap, locale) },
										{ locale },
									)}
								</Button>
								{source.inheritedFromRoleId !== undefined && (
									<Badge size="sm" variant="outline" color="indigo">
										{m.inherited_from({}, { locale }) + ' '}
										{roleLabel(source.inheritedFromRoleId)}
									</Badge>
								)}
							</Group>
						)}

						<Table.ScrollContainer minWidth={480}>
							<Table verticalSpacing={6} horizontalSpacing="xs">
								<Table.Thead>
									<Table.Tr>
										<Table.Th>{m.layer_or_record({}, { locale })}</Table.Th>
										<Table.Th>{m.result({}, { locale })}</Table.Th>
										<Table.Th>{m.scope({}, { locale })}</Table.Th>
									</Table.Tr>
								</Table.Thead>
								<Table.Tbody>
									{snapshot.steps.map((step, index) => {
										switch (step.kind) {
											case 'catalog':
												return (
													<Table.Tr key={index}>
														<Table.Td>{m.action_catalog({}, { locale })}</Table.Td>
														<Table.Td>
															{step.active
																? m.declared({}, { locale })
																: m.undeclared({}, { locale })}
														</Table.Td>
														<Table.Td />
													</Table.Tr>
												)
											case 'super-subject':
												return (
													<Table.Tr key={index}>
														<Table.Td>{m.deployment_super_subject({}, { locale })}</Table.Td>
														<Table.Td>
															{step.matched
																? m.matched({}, { locale })
																: m.not_matched({}, { locale })}
														</Table.Td>
														<Table.Td />
													</Table.Tr>
												)
											case 'tier':
												return (
													<Table.Tr key={index}>
														<Table.Td>
															{tiers[step.tier]}
															{step.rank !== null ? ` · Rank ${step.rank}` : ''}
														</Table.Td>
														<Table.Td>{effects[step.effect]}</Table.Td>
														<Table.Td />
													</Table.Tr>
												)
											case 'default':
												return (
													<Table.Tr key={index}>
														<Table.Td>{m.default_action_effect({}, { locale })}</Table.Td>
														<Table.Td>{effects[step.effect]}</Table.Td>
														<Table.Td />
													</Table.Tr>
												)
											case 'grant':
												return (
													<Table.Tr key={index}>
														<Table.Td>
															<Stack gap={2}>
																<Group gap={4} wrap="wrap">
																	<Button
																		size="compact-xs"
																		variant="subtle"
																		px={4}
																		onClick={() => jump(step.grant.owner)}
																	>
																		{ownerText(step.grant.owner, roleNameMap, locale)}
																	</Button>
																	{step.inheritedFromRoleId !== undefined && (
																		<Badge
																			size="xs"
																			variant="outline"
																			color="indigo"
																			style={{ textTransform: 'none' }}
																		>
																			{m.inherited_from({}, { locale }) + ' '}
																			{roleLabel(step.inheritedFromRoleId)}
																		</Badge>
																	)}
																</Group>
																<Text size="11px" c="dimmed">
																	{step.grant.pattern} ·{' '}
																	{formatPluginDefinitionReference(step.grant.definition)}
																</Text>
															</Stack>
														</Table.Td>
														<Table.Td>
															{effects[step.grant.effect]} · {statuses[step.status]}
														</Table.Td>
														<Table.Td>{scopeText(step.grant.selector, scopeMap, locale)}</Table.Td>
													</Table.Tr>
												)
											case 'membership':
												return (
													<Table.Tr key={index}>
														<Table.Td>
															<Button
																size="compact-xs"
																variant="subtle"
																px={4}
																onClick={() =>
																	jump({ kind: 'role', roleId: step.membership.roleId })
																}
															>
																{m.memberships_trace({}, { locale }) + ' '}
																{roleLabel(step.membership.roleId)}
															</Button>
														</Table.Td>
														<Table.Td>{statuses[step.status]}</Table.Td>
														<Table.Td>
															{scopeText(step.membership.selector, scopeMap, locale)}
														</Table.Td>
													</Table.Tr>
												)
										}
									})}
								</Table.Tbody>
							</Table>
						</Table.ScrollContainer>
						{snapshot.truncated && (
							<Text size="xs" c="dimmed">
								{m.trace_truncated({}, { locale })}
							</Text>
						)}
					</Stack>
				)}
			</Stack>
		</Drawer>
	)
}
