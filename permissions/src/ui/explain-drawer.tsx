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
	PermissionAction,
	PermissionExplanation,
	PermissionOwner,
	PermissionScope,
	SerializedScopeSelector,
} from '../contracts.ts'
import { actionAddress, CandidateInput } from './candidate-input.tsx'
import { managerScope } from './manager.scope.ts'
import { ScopeInput, scopeResources, selectedResources } from './scope-input.tsx'
import {
	actionLookupKey,
	errorMessage,
	expiryText,
	ownerText,
	scopeLabelMap,
	scopeText,
	shortDefinitionLabel,
} from './support.tsx'

const reasons = {
	'super-subject': '部署级超级主体',
	rule: '授权规则允许',
	default: '动作默认允许',
	'explicit-deny': '授权规则拒绝',
	'default-deny': '动作默认拒绝',
	undeclared: '动作未声明',
} as const

const tiers = { subject: '主体直接规则', role: '显式角色', base: '常驻基础组' } as const
const statuses = {
	matched: '匹配',
	shadowed: '同桶内较低具体度',
	'scope-mismatch': '范围不匹配',
	'unregistered-scope': '作用域未注册',
	expired: '已到期',
} as const
const effects = { allow: '允许', deny: '拒绝', unset: '未表态' } as const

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
	readonly actions: readonly PermissionAction[]
	readonly scopes: readonly PermissionScope[]
	readonly roleNameMap: ReadonlyMap<string, string>
	readonly refresh: number
	onJumpToOwner(owner: PermissionOwner): void
	readonly withinPortal?: boolean
}) {
	const { api } = managerScope.useWorkbench()
	const [subjectKey, setSubjectKey] = useState(initialSubjectKey ?? '')
	const [selectedActionKey, setSelectedActionKey] = useState<string | null>(null)
	const [manualMode, setManualMode] = useState(false)
	const [manualDefinition, setManualDefinition] = useState('')
	const [manualAction, setManualAction] = useState('')
	const [context, setContext] = useState<SerializedScopeSelector>([])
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
		const map = new Map<string, PermissionAction>()
		for (const item of actions) {
			map.set(actionLookupKey(item.definition, item.action), item)
		}
		return map
	}, [actions])

	const groupedActions = useMemo(() => {
		const groups = new Map<string, { value: string; label: string }[]>()
		for (const item of actions) {
			const groupLabel = shortDefinitionLabel(item.definition)
			let list = groups.get(groupLabel)
			if (!list) {
				list = []
				groups.set(groupLabel, list)
			}
			list.push({
				value: actionLookupKey(item.definition, item.action),
				label: `${item.action} · ${item.description}`,
			})
		}
		return [...groups.entries()]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([group, items]) => ({ group, items }))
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
				throw new TypeError('请选择或填写要模拟测试的动作。')
			}
			const data = await api.explainDto({
				subjectKey: subjectKey.trim(),
				definition,
				action,
				scopes: scopeResources(context),
			})
			setResult({ data, refresh })
		} catch (caught) {
			setError(errorMessage(caught))
		} finally {
			setPending(false)
		}
	}

	const snapshot = result?.data
	const source = snapshot?.source

	function roleLabel(roleId: number): string {
		return roleNameMap.get(`role:${roleId}`) ?? `角色 #${roleId}`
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
			title="模拟测试"
			withinPortal={withinPortal}
		>
			<Stack gap="md">
				<form onSubmit={(event) => void submit(event)}>
					<Stack gap="xs">
						<CandidateInput
							size="xs"
							label="主体键"
							placeholder="输入或查找要测试的主体键"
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
								目标动作
							</Text>
							<Switch
								size="xs"
								label="手动输入未上线动作"
								checked={manualMode}
								onChange={({ currentTarget }) => setManualMode(currentTarget.checked)}
							/>
						</Group>

						{manualMode ? (
							<Group grow gap="xs">
								<TextInput
									size="xs"
									label="声明插件"
									placeholder="package:@acme/reports::Reports"
									value={manualDefinition}
									onChange={({ currentTarget }) => setManualDefinition(currentTarget.value)}
									required
								/>
								<TextInput
									size="xs"
									label="精确动作"
									placeholder="report.export"
									value={manualAction}
									onChange={({ currentTarget }) => setManualAction(currentTarget.value)}
									required
								/>
							</Group>
						) : (
							<Select
								size="xs"
								placeholder="从动作目录搜索选择..."
								aria-label="选择目标动作"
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
								运行裁决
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
								实际{snapshot.allowed ? '允许' : '拒绝'}
							</Badge>
							{!snapshot.enforced && (
								<Badge size="sm" variant="light" color="yellow">
									预演模式
								</Badge>
							)}
							<Text size="sm" fw={500}>
								策略 · {reasons[snapshot.decision.reason]}
							</Text>
						</Group>

						<Group gap="md" wrap="wrap">
							<Text size="xs" c="dimmed">
								最高等级: {snapshot.maxRank ?? '无'}
							</Text>
							<Text size="xs" c="dimmed">
								策略版本: v{snapshot.policyRevision}
							</Text>
							{!snapshot.decision.allowed && snapshot.decision.until !== undefined && (
								<Text size="xs" c="orange">
									胜出层拒绝到期: {expiryText(snapshot.decision.until)}
								</Text>
							)}
							{snapshot.expiresAt !== null && (
								<Text size="xs" c="dimmed">
									下次可能变化: {expiryText(snapshot.expiresAt)}
								</Text>
							)}
						</Group>

						{result.refresh !== refresh && (
							<Alert color="yellow" py={6}>
								<Text size="xs">策略已刷新，请重新运行裁决以获取最新结果。</Text>
							</Alert>
						)}

						{source?.kind === 'grant' && (
							<Group gap="xs">
								<Button size="xs" variant="light" onClick={() => jump(source.grant.owner)}>
									跳到归属编辑（{ownerText(source.grant.owner, roleNameMap)}）
								</Button>
								{source.inheritedFromRoleId !== undefined && (
									<Badge size="sm" variant="outline" color="indigo">
										继承自 {roleLabel(source.inheritedFromRoleId)}
									</Badge>
								)}
							</Group>
						)}

						<Table.ScrollContainer minWidth={480}>
							<Table verticalSpacing={6} horizontalSpacing="xs">
								<Table.Thead>
									<Table.Tr>
										<Table.Th>裁决层或记录</Table.Th>
										<Table.Th>结果</Table.Th>
										<Table.Th>范围</Table.Th>
									</Table.Tr>
								</Table.Thead>
								<Table.Tbody>
									{snapshot.steps.map((step, index) => {
										switch (step.kind) {
											case 'catalog':
												return (
													<Table.Tr key={index}>
														<Table.Td>动作目录</Table.Td>
														<Table.Td>{step.active ? '已声明' : '未声明'}</Table.Td>
														<Table.Td />
													</Table.Tr>
												)
											case 'super-subject':
												return (
													<Table.Tr key={index}>
														<Table.Td>部署级超级主体</Table.Td>
														<Table.Td>{step.matched ? '命中' : '未命中'}</Table.Td>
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
														<Table.Td>动作默认效果</Table.Td>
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
																		{ownerText(step.grant.owner, roleNameMap)}
																	</Button>
																	{step.inheritedFromRoleId !== undefined && (
																		<Badge
																			size="xs"
																			variant="outline"
																			color="indigo"
																			style={{ textTransform: 'none' }}
																		>
																			继承自 {roleLabel(step.inheritedFromRoleId)}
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
														<Table.Td>{scopeText(step.grant.selector, scopeMap)}</Table.Td>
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
																成员绑定 · {roleLabel(step.membership.roleId)}
															</Button>
														</Table.Td>
														<Table.Td>{statuses[step.status]}</Table.Td>
														<Table.Td>{scopeText(step.membership.selector, scopeMap)}</Table.Td>
													</Table.Tr>
												)
										}
									})}
								</Table.Tbody>
							</Table>
						</Table.ScrollContainer>
						{snapshot.truncated && (
							<Text size="xs" c="dimmed">
								更多明细已截断。
							</Text>
						)}
					</Stack>
				)}
			</Stack>
		</Drawer>
	)
}
