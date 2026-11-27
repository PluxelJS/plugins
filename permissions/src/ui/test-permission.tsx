import {
	Alert,
	Badge,
	Button,
	Group,
	Paper,
	SimpleGrid,
	Stack,
	Text,
	TextInput,
	Title,
} from '@mantine/core'
import { parsePluginDefinitionReference } from '@pluxel/core'
import { useRef, useState, type FormEvent } from 'react'
import type {
	PermissionDecisionSource,
	PermissionExplanation,
	PermissionRule,
	PermissionRuleKey,
	PermissionRuleOwner,
} from '../contracts.ts'
import type { PermissionTestInput } from '../workbench.ts'
import { testPermissionMutation } from './manager.scope.ts'
import { definitionLabel, errorMessage, ownerText, RuleAddress, scopeText } from './support.tsx'

interface TestForm {
	readonly definition: string
	readonly action: string
	readonly subjectKey: string
	readonly scopeKey: string
}

interface TestResult {
	input: PermissionTestInput
	outcome: PermissionExplanation
	previous?: PermissionExplanation
	refresh: number
}

function testFields(input: PermissionTestInput): TestForm {
	return {
		definition: definitionLabel(input.definition),
		action: input.action,
		subjectKey: input.subjectKey,
		scopeKey: input.scopeKey ?? '',
	}
}

function testKey(input: TestForm): string {
	return JSON.stringify([input.definition, input.action, input.subjectKey, input.scopeKey])
}

export function usePermissionTester(refresh: number) {
	const mutation = testPermissionMutation.useMutation()
	const active = useRef(false)
	const [form, setForm] = useState<TestForm>({
		definition: '',
		action: '',
		subjectKey: '',
		scopeKey: '',
	})
	const [last, setLast] = useState<TestResult>()
	const [error, setError] = useState<string>()

	async function run(input: PermissionTestInput) {
		if (active.current) return
		active.current = true
		setError(undefined)
		try {
			const outcome = await mutation.mutateAsync(input)
			setLast((prior) => ({
				input,
				outcome,
				refresh,
				previous:
					prior && testKey(testFields(prior.input)) === testKey(testFields(input))
						? prior.outcome
						: undefined,
			}))
		} catch (caught) {
			setError(errorMessage(caught))
		} finally {
			active.current = false
		}
	}

	function submit(event: FormEvent) {
		event.preventDefault()
		try {
			if (form.action.includes('*')) throw new TypeError('请选择具体动作，测试时不能输入通配模式。')
			void run({
				definition: parsePluginDefinitionReference(form.definition),
				action: form.action,
				subjectKey: form.subjectKey,
				...(form.scopeKey && { scopeKey: form.scopeKey }),
			})
		} catch (caught) {
			setError(errorMessage(caught))
		}
	}

	return { form, setForm, submit, last, run, error, pending: mutation.isPending }
}

function sourceText(source: PermissionDecisionSource): string {
	switch (source.kind) {
		case 'subject-rule':
			return `主体规则 ${source.rule.pattern}`
		case 'group-rule':
			return `${ownerText(source.rule.owner)}的规则 ${source.rule.pattern}`
		case 'declared-default':
			return '动作声明的默认效果'
		case 'undeclared-action':
			return '当前未声明'
	}
}

function outcomeText(outcome: PermissionEffectLabel): string {
	switch (outcome) {
		case 'allow':
			return '允许'
		case 'deny':
			return '拒绝'
		case 'unset':
			return '未命中'
		case 'not-checked':
			return '未检查'
	}
}

type PermissionEffectLabel = PermissionExplanation['steps'][number]['outcome']

function PermissionTestResult({
	last,
	openRule,
	addRule,
	writable,
}: {
	last: TestResult
	openRule(rule: PermissionRule): void
	addRule(owner: PermissionRuleOwner, rule: PermissionRuleKey): void
	writable: boolean
}) {
	const { input, outcome, previous } = last
	const source = outcome.source

	return (
		<Paper withBorder p="md" aria-label="权限测试结果">
			<Stack gap="sm">
				<Group justify="space-between" align="flex-start">
					<div>
						<Title order={4}>{input.action}</Title>
						<Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
							{definitionLabel(input.definition)}
						</Text>
					</div>
					<Badge size="lg" color={outcome.effect === 'allow' ? 'green' : 'red'}>
						{outcomeText(outcome.effect)}
					</Badge>
				</Group>
				<Text size="sm">
					{input.subjectKey} · {scopeText(input.scopeKey)} · 策略版本 {outcome.policyRevision} ·
					目录版本 {outcome.catalogRevision}
				</Text>
				<Group justify="space-between" align="start">
					<Stack gap={3}>
						<Text fw={600}>{sourceText(source)}</Text>
						{'rule' in source && <Text size="sm">规则范围：{scopeText(source.rule.scopeKey)}</Text>}
						{source.kind === 'group-rule' && (
							<Text size="sm">
								{source.group.implicit
									? '默认组回退'
									: `绑定范围：${scopeText(source.group.bindingScopeKey)}`}
								{' · '}Rank {source.group.rank}
								{' · '}继承路径 {source.inheritance.map((groupId) => `#${groupId}`).join(' → ')}
							</Text>
						)}
					</Stack>
					<Group gap="xs">
						{'rule' in source && (
							<Button size="xs" variant="light" onClick={() => openRule(source.rule)}>
								查看命中规则
							</Button>
						)}
						{writable && source.kind !== 'undeclared-action' && (
							<Button
								size="xs"
								variant="subtle"
								onClick={() =>
									addRule(
										{ kind: 'subject', subjectKey: input.subjectKey },
										{
											definition: input.definition,
											pattern: input.action,
											...(input.scopeKey !== undefined && { scopeKey: input.scopeKey }),
										},
									)
								}
							>
								编辑主体例外
							</Button>
						)}
					</Group>
				</Group>
				{previous && (
					<Text size="sm" c="dimmed">
						上次：{outcomeText(previous.effect)} · {sourceText(previous.source)} · 版本{' '}
						{previous.policyRevision}
					</Text>
				)}
				{outcome.steps.length > 0 && (
					<details>
						<summary>查看判定过程</summary>
						<ol>
							{outcome.steps.map((step) => (
								<li key={step.kind === 'subject' ? 'subject' : step.group.groupId}>
									<Text size="sm">
										{step.kind === 'subject'
											? '主体直接规则'
											: `组 #${step.group.groupId}（${step.group.implicit ? '默认回退' : scopeText(step.group.bindingScopeKey)}，Rank ${step.group.rank}）`}
										{' · '}
										{outcomeText(step.outcome)}
									</Text>
								</li>
							))}
						</ol>
						{outcome.truncated && (
							<Text size="sm" c="dimmed">
								还有其他步骤未显示。
							</Text>
						)}
					</details>
				)}
				{'rule' in source && <RuleAddress rule={source.rule} />}
			</Stack>
		</Paper>
	)
}

export function TestPanel({
	tester,
	policyRevision,
	catalogRevision,
	stale,
	openRule,
	addRule,
	writable,
}: {
	tester: ReturnType<typeof usePermissionTester>
	policyRevision?: number
	catalogRevision: number
	stale: boolean
	openRule(rule: PermissionRule): void
	addRule(owner: PermissionRuleOwner, rule: PermissionRuleKey): void
	writable: boolean
}) {
	const { form, setForm, last, pending } = tester
	const inputsChanged = last && testKey(testFields(last.input)) !== testKey(form)
	const outdated =
		last &&
		(stale ||
			(policyRevision ?? 0) > last.outcome.policyRevision ||
			catalogRevision > last.outcome.catalogRevision)

	return (
		<Stack gap="md">
			<form onSubmit={tester.submit}>
				<Stack gap="sm">
					<SimpleGrid cols={{ base: 1, sm: 2 }}>
						<TextInput
							label="主体键"
							placeholder="chatbot:42"
							value={form.subjectKey}
							onChange={(event) => setForm({ ...form, subjectKey: event.currentTarget.value })}
							required
						/>
						<TextInput
							label="范围键"
							placeholder="留空测试全局"
							value={form.scopeKey}
							onChange={(event) => setForm({ ...form, scopeKey: event.currentTarget.value })}
						/>
						<TextInput
							label="声明插件"
							value={form.definition}
							onChange={(event) => setForm({ ...form, definition: event.currentTarget.value })}
							required
						/>
						<TextInput
							label="精确动作"
							placeholder="report.export"
							value={form.action}
							onChange={(event) => setForm({ ...form, action: event.currentTarget.value })}
							required
						/>
					</SimpleGrid>
					<Group gap="xs">
						<Button type="submit" loading={pending}>
							测试权限
						</Button>
						{last && (
							<Button
								variant="default"
								disabled={pending}
								onClick={() => {
									setForm(testFields(last.input))
									void tester.run(last.input)
								}}
							>
								按原输入复测
							</Button>
						)}
					</Group>
				</Stack>
			</form>
			{tester.error && (
				<Alert color="red" role="alert" title="权限测试失败">
					{tester.error}
				</Alert>
			)}
			{inputsChanged && (
				<Text size="sm" c="dimmed">
					下方仍显示上次提交的输入。
				</Text>
			)}
			{outdated && (
				<Text size="sm" c="dimmed">
					策略或目录版本已变化。复测可取得当前结果。
				</Text>
			)}
			{last && (
				<PermissionTestResult
					last={last}
					openRule={openRule}
					addRule={addRule}
					writable={writable}
				/>
			)}
		</Stack>
	)
}
