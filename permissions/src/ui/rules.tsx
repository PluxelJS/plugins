import {
	Alert,
	Button,
	Checkbox,
	Group,
	Paper,
	SegmentedControl,
	Select,
	Stack,
	Table,
	Text,
	TextInput,
	Title,
} from '@mantine/core'
import { parsePluginDefinitionReference } from '@pluxel/core'
import { useState, type FormEvent } from 'react'
import type {
	PermissionEffect,
	PermissionRuleChange,
	PermissionRuleKey,
	PermissionRuleOwner,
	PermissionRuleQuery,
} from '../contracts.ts'
import { applyRuleChangesMutation, rulesQuery } from './manager.scope.ts'
import {
	definitionLabel,
	EditStatus,
	errorMessage,
	ownerText,
	PageNavigation,
	PageStatus,
	RuleAddress,
	ruleKey,
	scopeText,
	usePageCursor,
	usePolicyEdit,
} from './support.tsx'

export type RuleDraft = Readonly<{
	owner: PermissionRuleOwner
	revision: number
	changes: readonly PermissionRuleChange[]
	needsReadback?: boolean
}>

type Filters = Omit<PermissionRuleQuery, 'owner' | 'cursor'>

function RuleFilters({
	focus,
	initialScope,
	onApply,
}: {
	focus?: PermissionRuleKey
	initialScope?: string | null
	onApply(filters: Filters): void
}) {
	const [definition, setDefinition] = useState(focus ? definitionLabel(focus.definition) : '')
	const [pattern, setPattern] = useState(focus?.pattern ?? '')
	const [effect, setEffect] = useState<string | null>(null)
	const scopeKey = focus ? (focus.scopeKey ?? null) : initialScope
	const [scopeMode, setScopeMode] = useState(
		scopeKey === undefined ? 'all' : scopeKey === null ? 'global' : 'exact',
	)
	const [scope, setScope] = useState(scopeKey ?? '')
	const [error, setError] = useState<string>()

	function submit(event: FormEvent) {
		event.preventDefault()
		try {
			onApply({
				...(definition && { definition: parsePluginDefinitionReference(definition) }),
				...(pattern && { patternPrefix: pattern }),
				...(effect && { effect: effect === 'allow' ? 'allow' : 'deny' }),
				...(scopeMode === 'global' && { scopeKey: null }),
				...(scopeMode === 'exact' && { scopeKey: scope }),
			})
			setError(undefined)
		} catch (caught) {
			setError(errorMessage(caught))
		}
	}

	return (
		<form onSubmit={submit}>
			<Stack gap="xs">
				<Group align="end" gap="xs">
					<TextInput
						size="xs"
						label="按声明插件筛选"
						value={definition}
						onChange={(event) => setDefinition(event.currentTarget.value)}
					/>
					<TextInput
						size="xs"
						label="动作前缀"
						value={pattern}
						onChange={(event) => setPattern(event.currentTarget.value)}
					/>
					<Select
						size="xs"
						label="效果"
						placeholder="全部"
						value={effect}
						onChange={setEffect}
						data={['allow', 'deny']}
						clearable
					/>
					<Select
						size="xs"
						label="规则范围"
						value={scopeMode}
						onChange={(value) => setScopeMode(value ?? 'all')}
						data={[
							{ value: 'all', label: '全部' },
							{ value: 'global', label: '全局' },
							{ value: 'exact', label: '指定范围' },
						]}
						allowDeselect={false}
					/>
					{scopeMode === 'exact' && (
						<TextInput
							size="xs"
							label="范围键"
							value={scope}
							onChange={(event) => setScope(event.currentTarget.value)}
							required
						/>
					)}
					<Button type="submit" size="xs" variant="default">
						筛选
					</Button>
				</Group>
				{error && (
					<Text c="red" size="sm" role="alert">
						{error}
					</Text>
				)}
			</Stack>
		</form>
	)
}

function StageRuleForm({
	seed,
	initialScope,
	onStage,
	disabled,
}: {
	seed?: PermissionRuleKey
	initialScope?: string
	onStage(change: PermissionRuleChange): void
	disabled: boolean
}) {
	const [definition, setDefinition] = useState(seed ? definitionLabel(seed.definition) : '')
	const [pattern, setPattern] = useState(seed?.pattern ?? '')
	const [effect, setEffect] = useState<PermissionEffect>('allow')
	const scopeKey = seed ? seed.scopeKey : initialScope
	const [scope, setScope] = useState(scopeKey ?? '')
	const [scoped, setScoped] = useState(scopeKey !== undefined)
	const [error, setError] = useState<string>()

	function submit(event: FormEvent) {
		event.preventDefault()
		if (disabled) return
		try {
			onStage({
				kind: 'set',
				definition: parsePluginDefinitionReference(definition),
				pattern,
				effect,
				...(scoped && { scopeKey: scope }),
			})
			setError(undefined)
		} catch (caught) {
			setError(errorMessage(caught))
		}
	}

	return (
		<Paper withBorder p="sm">
			<form onSubmit={submit}>
				<Stack gap="xs">
					<Group align="end" gap="xs">
						<TextInput
							flex={2}
							miw={200}
							label="声明插件"
							value={definition}
							onChange={(event) => setDefinition(event.currentTarget.value)}
							required
						/>
						<TextInput
							flex={1}
							miw={150}
							label="动作或通配模式"
							value={pattern}
							onChange={(event) => setPattern(event.currentTarget.value)}
							required
						/>
						<SegmentedControl
							aria-label="新规则效果"
							value={effect}
							onChange={(value) => setEffect(value === 'deny' ? 'deny' : 'allow')}
							data={['allow', 'deny']}
						/>
						<Button type="submit" variant="light" disabled={disabled}>
							暂存规则
						</Button>
					</Group>
					<Checkbox
						label="限制规则的适用范围"
						checked={scoped}
						onChange={(event) => setScoped(event.currentTarget.checked)}
					/>
					{scoped && (
						<TextInput
							label="规则范围键"
							value={scope}
							onChange={(event) => setScope(event.currentTarget.value)}
							required
						/>
					)}
					{(pattern === '*' || pattern.endsWith('.*')) && (
						<Text size="sm">此规则也适用于将来声明且匹配该模式的动作。</Text>
					)}
					{error && (
						<Text c="red" size="sm" role="alert">
							{error}
						</Text>
					)}
				</Stack>
			</form>
		</Paper>
	)
}

export function RuleEditor({
	owner,
	focus,
	seeds,
	initialScope,
	draft,
	setDraft,
	refresh,
	onRevision,
	writable,
}: {
	owner: PermissionRuleOwner
	focus?: PermissionRuleKey
	seeds: readonly PermissionRuleKey[]
	initialScope?: string | null
	draft: RuleDraft | undefined
	setDraft(value: RuleDraft | undefined): void
	refresh: number
	onRevision(revision?: number): void
	writable: boolean
}) {
	const [filters, setFilters] = useState<Filters>(
		focus
			? {
					definition: focus.definition,
					scopeKey: focus.scopeKey ?? null,
					patternPrefix: focus.pattern,
				}
			: { scopeKey: initialScope },
	)
	const cursor = usePageCursor(JSON.stringify([filters, refresh]))
	const query = rulesQuery.useQuery({ owner, ...filters, cursor: cursor.cursor, refresh })
	const details = query.status === 'success' ? query.data : undefined
	const mutation = applyRuleChangesMutation.useMutation()
	const edit = usePolicyEdit(onRevision, () => {
		if (draft) setDraft({ ...draft, needsReadback: true })
	})
	const [seedEffect, setSeedEffect] = useState<PermissionEffect>('allow')
	const changes = draft?.changes ?? []
	const changesByKey = new Map(changes.map((change) => [ruleKey(change), change]))
	const mayStage = !!details && !query.isFetching && !edit.pending && writable
	const stale = !!draft && !!details && draft.revision !== details.policyRevision
	const needsReview = stale || draft?.needsReadback

	function stage(items: readonly PermissionRuleChange[]) {
		if (!details || !mayStage) return
		const next = new Map(changesByKey)
		for (const change of items) next.set(ruleKey(change), change)
		setDraft({
			owner,
			revision: draft?.revision ?? details.policyRevision,
			changes: [...next.values()],
			needsReadback: draft?.needsReadback,
		})
	}

	function unstage(key: string) {
		if (!draft) return
		const remaining = changes.filter((change) => ruleKey(change) !== key)
		setDraft(remaining.length > 0 ? { ...draft, changes: remaining } : undefined)
	}

	async function save() {
		if (!draft || !mayStage || needsReview) return
		const saved = await edit.run(() =>
			mutation.mutateAsync({ owner, changes: draft.changes, expectedRevision: draft.revision }),
		)
		if (saved) setDraft(undefined)
	}

	return (
		<Stack gap="md">
			<Group justify="space-between">
				<Title order={4}>{ownerText(owner)}</Title>
				<Button
					size="xs"
					variant="default"
					onClick={() => onRevision()}
					disabled={query.isFetching || edit.pending}
				>
					刷新规则
				</Button>
			</Group>
			<RuleFilters focus={focus} initialScope={initialScope} onApply={setFilters} />
			<PageStatus query={query} page={cursor} />
			{writable && seeds.length > 1 && (
				<Paper withBorder p="sm">
					<Group justify="space-between">
						<Text size="sm">已选 {seeds.length} 个目录动作，只修改这些精确条目。</Text>
						<Group gap="xs">
							<SegmentedControl
								aria-label="所选动作效果"
								value={seedEffect}
								onChange={(value) => setSeedEffect(value === 'deny' ? 'deny' : 'allow')}
								data={['allow', 'deny']}
							/>
							<Button
								variant="light"
								disabled={!mayStage}
								onClick={() =>
									stage(seeds.map((rule) => ({ ...rule, kind: 'set', effect: seedEffect })))
								}
							>
								暂存所选动作
							</Button>
						</Group>
					</Group>
				</Paper>
			)}
			{writable && (
				<StageRuleForm
					seed={seeds.length === 1 ? seeds[0] : focus}
					initialScope={owner.kind === 'subject' ? (initialScope ?? undefined) : undefined}
					disabled={!mayStage}
					onStage={(change) => stage([change])}
				/>
			)}
			{details && (
				<>
					{details.items.length > 0 ? (
						<Table.ScrollContainer minWidth={540}>
							<Table verticalSpacing="xs" highlightOnHover>
								<Table.Thead>
									<Table.Tr>
										<Table.Th>规则</Table.Th>
										<Table.Th>范围</Table.Th>
										<Table.Th>已保存</Table.Th>
										{writable && <Table.Th>编辑</Table.Th>}
									</Table.Tr>
								</Table.Thead>
								<Table.Tbody>
									{details.items.map((rule) => {
										const key = ruleKey(rule)
										const pending = changesByKey.get(key)
										const focused = !!focus && key === ruleKey(focus)
										const address = {
											definition: rule.definition,
											pattern: rule.pattern,
											...(rule.scopeKey !== undefined && { scopeKey: rule.scopeKey }),
										}
										return (
											<Table.Tr
												key={key}
												bg={focused ? 'var(--mantine-primary-color-light)' : undefined}
											>
												<Table.Td>
													<RuleAddress rule={rule} />
												</Table.Td>
												<Table.Td>{scopeText(rule.scopeKey)}</Table.Td>
												<Table.Td>{rule.effect}</Table.Td>
												{writable && (
													<Table.Td>
														{pending ? (
															<Button
																size="compact-xs"
																variant="subtle"
																disabled={edit.pending}
																onClick={() => unstage(key)}
															>
																还原草稿
															</Button>
														) : (
															<Group gap="xs">
																<Button
																	size="compact-xs"
																	variant="subtle"
																	disabled={!mayStage}
																	onClick={() =>
																		stage([
																			{
																				...address,
																				kind: 'set',
																				effect: rule.effect === 'allow' ? 'deny' : 'allow',
																			},
																		])
																	}
																>
																	改为 {rule.effect === 'allow' ? 'deny' : 'allow'}
																</Button>
																<Button
																	size="compact-xs"
																	variant="subtle"
																	color="red"
																	disabled={!mayStage}
																	onClick={() => stage([{ ...address, kind: 'revoke' }])}
																>
																	撤销规则
																</Button>
															</Group>
														)}
													</Table.Td>
												)}
											</Table.Tr>
										)
									})}
								</Table.Tbody>
							</Table>
						</Table.ScrollContainer>
					) : (
						<Text size="sm" c="dimmed">
							没有符合条件的规则。
						</Text>
					)}
					<PageNavigation
						page={cursor}
						next={details.nextCursor}
						busy={query.isFetching || edit.pending}
					/>
				</>
			)}
			{draft && (
				<Paper withBorder p="sm">
					<Stack gap="xs">
						<Title order={5}>待保存的改动</Title>
						{changes.map((change) => (
							<Group key={ruleKey(change)} justify="space-between" wrap="nowrap">
								<div>
									<RuleAddress rule={change} />
								</div>
								<Text component="span" size="sm">
									{scopeText(change.scopeKey)} · {change.kind === 'set' ? change.effect : '撤销'}
								</Text>
								<Button
									size="compact-xs"
									variant="subtle"
									disabled={edit.pending}
									onClick={() => unstage(ruleKey(change))}
								>
									还原
								</Button>
							</Group>
						))}
						{needsReview && (
							<Alert color="yellow" title="核对当前策略后再保存">
								<Button
									size="xs"
									variant="light"
									disabled={!mayStage}
									onClick={() =>
										details &&
										setDraft({ ...draft, revision: details.policyRevision, needsReadback: false })
									}
								>
									采用当前策略版本
								</Button>
							</Alert>
						)}
						<Group gap="xs">
							<Button
								disabled={!mayStage || !!needsReview}
								loading={edit.pending}
								onClick={() => void save()}
							>
								一次保存 {changes.length} 项
							</Button>
							<Button variant="default" disabled={edit.pending} onClick={() => setDraft(undefined)}>
								放弃草稿
							</Button>
						</Group>
					</Stack>
				</Paper>
			)}
			<EditStatus edit={edit} />
		</Stack>
	)
}
