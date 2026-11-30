import { Button, Group, Stack, Table, Text, TextInput } from '@mantine/core'
import { useState, type FormEvent } from 'react'
import type { PermissionAction, PermissionScope } from '../contracts.ts'
import { actionsQuery, managerScope } from './manager.scope.ts'
import { definitionLabel, PageNavigation, PageStatus, usePageCursor } from './support.tsx'

export function ActionsPanel({
	scopes,
	refresh,
	onTest,
}: {
	scopes: readonly PermissionScope[]
	refresh: number
	onTest(action: PermissionAction): void
}) {
	const [input, setInput] = useState('')
	const [search, setSearch] = useState('')
	const { host } = managerScope.useWorkbench()
	const locale = host.locale
	const page = usePageCursor(`${locale}:${search}:${refresh}`)
	const actions = actionsQuery.useQuery({
		refresh,
		query: search,
		locale,
		...(page.cursor ? { cursor: page.cursor } : {}),
	})

	function filter(event: FormEvent) {
		event.preventDefault()
		setSearch(input)
	}

	return (
		<Stack gap="md">
			<form onSubmit={filter}>
				<Group align="end" gap="xs">
					<TextInput
						label="查找动作"
						value={input}
						onChange={({ currentTarget }) => setInput(currentTarget.value)}
					/>
					<Button type="submit" variant="default">
						查找
					</Button>
				</Group>
			</form>
			<PageStatus query={actions} page={page} />
			{actions.data && (
				<>
					{actions.data.items.length === 0 && (
						<Text size="sm" c="dimmed">
							没有匹配的动作。
						</Text>
					)}
					<Table.ScrollContainer minWidth={520}>
						<Table>
							<Table.Thead>
								<Table.Tr>
									<Table.Th>动作</Table.Th>
									<Table.Th>声明插件</Table.Th>
									<Table.Th>默认效果</Table.Th>
									<Table.Th />
								</Table.Tr>
							</Table.Thead>
							<Table.Tbody>
								{actions.data.items.map((action) => (
									<Table.Tr key={JSON.stringify([action.definition, action.action])}>
										<Table.Td>
											{action.action}
											<Text size="sm" c="dimmed">
												{action.description}
											</Text>
										</Table.Td>
										<Table.Td style={{ overflowWrap: 'anywhere' }}>
											{definitionLabel(action.definition)}
										</Table.Td>
										<Table.Td>{action.defaultEffect === 'allow' ? '允许' : '拒绝'}</Table.Td>
										<Table.Td>
											<Button size="compact-xs" variant="subtle" onClick={() => onTest(action)}>
												测试
											</Button>
										</Table.Td>
									</Table.Tr>
								))}
							</Table.Tbody>
						</Table>
					</Table.ScrollContainer>
					<PageNavigation page={page} next={actions.data.nextCursor} busy={actions.isFetching} />
				</>
			)}
			<Text fw={600}>已注册作用域</Text>
			<Table>
				<Table.Thead>
					<Table.Tr>
						<Table.Th>键</Table.Th>
						<Table.Th>Codec</Table.Th>
					</Table.Tr>
				</Table.Thead>
				<Table.Tbody>
					{scopes.map((scope) => (
						<Table.Tr key={scope.key}>
							<Table.Td>{scope.key}</Table.Td>
							<Table.Td>{scope.codec}</Table.Td>
						</Table.Tr>
					))}
				</Table.Tbody>
			</Table>
		</Stack>
	)
}
