import { Alert, Badge, Button, Group, Stack, Table, Text, TextInput } from '@mantine/core'
import { parsePluginDefinitionReference } from '@pluxel/core'
import { useState, type FormEvent } from 'react'
import type {
	PermissionExplanation,
	PermissionGrant,
	PermissionMembership,
	PermissionScope,
	SerializedScopeSelector,
} from '../contracts.ts'
import { managerScope } from './manager.scope.ts'
import { ScopeInput, scopeResources } from './scope-input.tsx'
import { errorMessage, expiryText, scopeText } from './support.tsx'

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

interface TestForm {
	definition: string
	action: string
}
export function TestPermission({
	scopes,
	initial,
	refresh,
	openGrant,
	openMembership,
}: {
	scopes: readonly PermissionScope[]
	initial: TestForm | undefined
	refresh: number
	openGrant(grant: PermissionGrant, revision: number): void
	openMembership(member: PermissionMembership, revision: number): void
}) {
	const { api } = managerScope.useWorkbench()
	const [subjectKey, setSubject] = useState('')
	const [definition, setDefinition] = useState(initial?.definition ?? '')
	const [action, setAction] = useState(initial?.action ?? '')
	const [context, setContext] = useState<SerializedScopeSelector>([])
	const [result, setResult] = useState<{ data: PermissionExplanation; refresh: number }>()
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string>()

	async function submit(event: FormEvent) {
		event.preventDefault()
		setError(undefined)
		setPending(true)
		setResult(undefined)
		try {
			const data = await api.explainDto({
				subjectKey,
				definition: parsePluginDefinitionReference(definition),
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
	return (
		<Stack gap="md">
			<form onSubmit={(event) => void submit(event)}>
				<Stack gap="xs">
					<TextInput
						label="主体键"
						value={subjectKey}
						onChange={({ currentTarget }) => setSubject(currentTarget.value)}
						required
					/>
					<TextInput
						label="声明插件"
						value={definition}
						onChange={({ currentTarget }) => setDefinition(currentTarget.value)}
						required
					/>
					<TextInput
						label="精确动作"
						value={action}
						onChange={({ currentTarget }) => setAction(currentTarget.value)}
						required
					/>
					<ScopeInput value={context} onChange={setContext} scopes={scopes} />
					<Button type="submit" w="fit-content" loading={pending}>
						运行裁决
					</Button>
				</Stack>
			</form>
			{error && (
				<Alert color="red" role="alert">
					{error}
				</Alert>
			)}
			{snapshot && (
				<Stack gap="xs">
					<Group>
						<Badge color={snapshot.allowed ? 'green' : 'red'}>
							实际{snapshot.allowed ? '允许' : '拒绝'}
						</Badge>
						{!snapshot.enforced && <Badge variant="light">预演</Badge>}
						<Text>策略 · {reasons[snapshot.decision.reason]}</Text>
						<Text size="sm" c="dimmed">
							最高等级 {snapshot.maxRank ?? '无'}
						</Text>
						{!snapshot.decision.allowed && snapshot.decision.until !== undefined && (
							<Text size="sm">胜出层拒绝到期 {expiryText(snapshot.decision.until)}</Text>
						)}
						{snapshot.expiresAt !== null && (
							<Text size="sm" c="dimmed">
								重新裁决时间 {expiryText(snapshot.expiresAt)}
							</Text>
						)}
					</Group>
					{result.refresh !== refresh && <Alert color="yellow">策略已刷新，请重新运行裁决。</Alert>}
					{source?.kind === 'grant' && (
						<Group gap="xs">
							<Button
								size="xs"
								variant="light"
								onClick={() => openGrant(source.grant, snapshot.policyRevision)}
							>
								打开授权 #{source.grant.grantId}
							</Button>
							{source.membership && (
								<Button
									size="xs"
									variant="light"
									onClick={() => openMembership(source.membership!, snapshot.policyRevision)}
								>
									打开成员绑定 #{source.membership.membershipId}
								</Button>
							)}
						</Group>
					)}
					<Table.ScrollContainer minWidth={500}>
						<Table>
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
														{step.rank !== null ? ` · 等级 ${step.rank}` : ''}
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
														<Button
															size="compact-xs"
															variant="subtle"
															onClick={() => openGrant(step.grant, snapshot.policyRevision)}
														>
															授权 #{step.grant.grantId}
														</Button>
													</Table.Td>
													<Table.Td>
														{effects[step.grant.effect]} · {statuses[step.status]}
													</Table.Td>
													<Table.Td>{scopeText(step.grant.selector)}</Table.Td>
												</Table.Tr>
											)
										case 'membership':
											return (
												<Table.Tr key={index}>
													<Table.Td>
														<Button
															size="compact-xs"
															variant="subtle"
															onClick={() =>
																openMembership(step.membership, snapshot.policyRevision)
															}
														>
															成员绑定 #{step.membership.membershipId}
														</Button>
													</Table.Td>
													<Table.Td>{statuses[step.status]}</Table.Td>
													<Table.Td>{scopeText(step.membership.selector)}</Table.Td>
												</Table.Tr>
											)
									}
								})}
							</Table.Tbody>
						</Table>
					</Table.ScrollContainer>
					{snapshot.truncated && (
						<Text size="sm" c="dimmed">
							更多明细已截断。
						</Text>
					)}
				</Stack>
			)}
		</Stack>
	)
}
