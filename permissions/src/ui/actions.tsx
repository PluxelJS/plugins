import { Button, Checkbox, Code, Group, Stack, Table, Text, TextInput } from '@mantine/core'
import { parsePluginDefinitionReference } from '@pluxel/core'
import { useEffect, useState, type FormEvent } from 'react'
import type { PermissionAction, PermissionActionQuery, PermissionRuleKey } from '../contracts.ts'
import { actionsQuery } from './manager.scope.ts'
import {
	definitionLabel,
	errorMessage,
	PageNavigation,
	PageStatus,
	ruleKey,
	usePageCursor,
} from './support.tsx'

export function ActionsPanel({
	writable,
	onTest,
	onEdit,
	onRevision,
}: {
	writable: boolean
	onTest(action: PermissionAction): void
	onEdit(actions: readonly PermissionRuleKey[]): void
	onRevision(revision: number): void
}) {
	const [filter, setFilter] = useState<PermissionActionQuery>({})
	const [search, setSearch] = useState('')
	const [definition, setDefinition] = useState('')
	const [refresh, setRefresh] = useState(0)
	const [error, setError] = useState<string>()
	const page = usePageCursor(JSON.stringify([filter, refresh]))
	const actions = actionsQuery.useQuery({ ...filter, cursor: page.cursor, refresh })
	const data = actions.status === 'success' ? actions.data : undefined
	const revision = data?.catalogRevision
	const [selected, setSelected] = useState<readonly string[]>([])
	const selectionKey = JSON.stringify([page.cursor, filter, revision, refresh])
	useEffect(() => setSelected([]), [selectionKey])
	useEffect(() => {
		if (revision !== undefined) onRevision(revision)
	}, [revision, onRevision])

	function submit(event: FormEvent) {
		event.preventDefault()
		try {
			setFilter({
				...(definition && { definition: parsePluginDefinitionReference(definition) }),
				...(search && { query: search }),
			})
			setError(undefined)
		} catch (caught) {
			setError(errorMessage(caught))
		}
	}

	function address(action: PermissionAction): PermissionRuleKey {
		return { definition: action.definition, pattern: action.action }
	}

	const visible = data?.items.map(address) ?? []
	const chosen = visible.filter((item) => selected.includes(ruleKey(item)))

	return (
		<Stack gap="md">
			<form onSubmit={submit}>
				<Group align="end" gap="xs">
					<TextInput
						size="xs"
						flex={1}
						miw={160}
						label="搜索动作"
						value={search}
						onChange={(event) => setSearch(event.currentTarget.value)}
					/>
					<TextInput
						size="xs"
						flex={1}
						miw={160}
						label="声明插件"
						placeholder="全部插件"
						value={definition}
						onChange={(event) => setDefinition(event.currentTarget.value)}
					/>
					<Button type="submit" size="xs">
						搜索
					</Button>
					<Button
						size="xs"
						variant="default"
						disabled={actions.isFetching}
						onClick={() => setRefresh((value) => value + 1)}
					>
						刷新目录
					</Button>
				</Group>
			</form>
			{error && (
				<Text role="alert" c="red" size="sm">
					{error}
				</Text>
			)}
			<PageStatus query={actions} page={page} />
			{data && (
				<>
					{data.items.length === 0 ? (
						<Text c="dimmed" size="sm">
							没有符合条件的在线动作。
						</Text>
					) : (
						<>
							{writable && (
								<Group justify="space-between">
									<Checkbox
										size="xs"
										label="选择本页"
										disabled={actions.isFetching}
										checked={chosen.length === visible.length}
										indeterminate={chosen.length > 0 && chosen.length < visible.length}
										onChange={(event) =>
											setSelected(event.currentTarget.checked ? visible.map(ruleKey) : [])
										}
									/>
									<Button
										size="xs"
										variant="light"
										disabled={actions.isFetching || chosen.length === 0}
										onClick={() => onEdit(chosen)}
									>
										为所选动作添加规则{chosen.length > 0 && `（${chosen.length}）`}
									</Button>
								</Group>
							)}
							<Table.ScrollContainer minWidth={450}>
								<Table verticalSpacing="xs" highlightOnHover>
									<Table.Thead>
										<Table.Tr>
											<Table.Th>动作</Table.Th>
											<Table.Th>声明默认</Table.Th>
											<Table.Th>操作</Table.Th>
										</Table.Tr>
									</Table.Thead>
									<Table.Tbody>
										{data.items.map((action) => {
											const key = ruleKey(address(action))
											return (
												<Table.Tr key={key}>
													<Table.Td>
														<Group gap="xs" wrap="nowrap">
															{writable && (
																<Checkbox
																	size="xs"
																	aria-label={`选择 ${action.action}，${definitionLabel(action.definition)}`}
																	checked={selected.includes(key)}
																	onChange={(event) =>
																		setSelected(
																			event.currentTarget.checked
																				? [...selected, key]
																				: selected.filter((value) => value !== key),
																		)
																	}
																/>
															)}
															<div>
																<Code>{action.action}</Code>
																<Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
																	{definitionLabel(action.definition)}
																</Text>
															</div>
														</Group>
													</Table.Td>
													<Table.Td>{action.defaultEffect}</Table.Td>
													<Table.Td>
														<Group gap="xs">
															<Button
																size="compact-xs"
																variant="subtle"
																onClick={() => onTest(action)}
															>
																测试权限
															</Button>
															{writable && (
																<Button
																	size="compact-xs"
																	variant="subtle"
																	onClick={() => onEdit([address(action)])}
																>
																	添加规则
																</Button>
															)}
														</Group>
													</Table.Td>
												</Table.Tr>
											)
										})}
									</Table.Tbody>
								</Table>
							</Table.ScrollContainer>
						</>
					)}
					<PageNavigation page={page} next={data.nextCursor} busy={actions.isFetching} />
				</>
			)}
		</Stack>
	)
}
