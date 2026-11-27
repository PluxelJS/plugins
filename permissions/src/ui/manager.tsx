import { Button, Group, Modal, Stack, Tabs, Text, Title } from '@mantine/core'
import { WorkbenchMantineProvider } from '@pluxel/workbench/mantine'
import { useState } from 'react'
import type { PermissionAction, PermissionScope } from '../contracts.ts'
import { ActionsPanel } from './actions.tsx'
import { ScopePanel } from './by-scope.tsx'
import { PolicyEditor, type PolicyDraft } from './edit-policy.tsx'
import { accessQuery, managerScope, scopesQuery } from './manager.scope.ts'
import { RolesPanel } from './roles.tsx'
import { SubjectsPanel } from './subjects.tsx'
import { definitionLabel, PageStatus } from './support.tsx'
import { TestPermission } from './test-permission.tsx'

const emptyScopes: readonly PermissionScope[] = []
const scrollPanel = {
	minHeight: 0,
	flex: 1,
	overflowY: 'auto',
	paddingTop: 'var(--mantine-spacing-md)',
} as const

function PermissionsManager() {
	const { host } = managerScope.useWorkbench()
	const access = accessQuery.useQuery()
	const writable = access.data?.writable === true
	const [section, setSection] = useState<string | null>('test')
	const [refresh, setRefresh] = useState(0)
	const [draft, setDraft] = useState<PolicyDraft>()
	const [test, setTest] = useState<{ definition: string; action: string; sequence: number }>()
	const scopeCatalog = scopesQuery.useQuery(refresh)
	const scopes = scopeCatalog.data ?? emptyScopes
	const onRefresh = () => setRefresh((value) => value + 1)

	function testAction(action: PermissionAction) {
		setTest((previous) => ({
			definition: definitionLabel(action.definition),
			action: action.action,
			sequence: (previous?.sequence ?? 0) + 1,
		}))
		setSection('test')
	}

	return (
		<WorkbenchMantineProvider colorScheme={host.colorScheme}>
			<Stack p="lg" gap="sm" h="100%" style={{ minHeight: 0 }}>
				<Group justify="space-between">
					<Title order={3}>权限</Title>
					<Group gap="xs">
						{access.data && !writable && (
							<Text size="sm" c="dimmed">
								当前会话只读
							</Text>
						)}
						{access.data && (
							<Button size="xs" variant="default" onClick={onRefresh}>
								刷新
							</Button>
						)}
					</Group>
				</Group>
				<PageStatus query={access} />
				{access.data && (
					<>
						<PageStatus query={scopeCatalog} />
						<Tabs
							value={section}
							onChange={setSection}
							keepMounted={false}
							style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
						>
							<Tabs.List>
								<Tabs.Tab value="test">测试权限</Tabs.Tab>
								<Tabs.Tab value="actions">动作与作用域</Tabs.Tab>
								<Tabs.Tab value="roles">角色</Tabs.Tab>
								<Tabs.Tab value="subjects">主体</Tabs.Tab>
								<Tabs.Tab value="scope">范围管理</Tabs.Tab>
							</Tabs.List>
							<Tabs.Panel value="test" style={scrollPanel}>
								<TestPermission
									key={test?.sequence ?? 0}
									scopes={scopes}
									initial={test}
									refresh={refresh}
									openGrant={(current, revision) =>
										setDraft({ kind: 'grant', owner: current.owner, current, revision })
									}
									openMembership={(current, revision) =>
										setDraft({ kind: 'membership', current, revision })
									}
								/>
							</Tabs.Panel>
							<Tabs.Panel value="actions" style={scrollPanel}>
								<ActionsPanel scopes={scopes} refresh={refresh} onTest={testAction} />
							</Tabs.Panel>
							<Tabs.Panel value="roles" style={scrollPanel}>
								<RolesPanel
									refresh={refresh}
									writable={writable}
									onRefresh={onRefresh}
									open={setDraft}
								/>
							</Tabs.Panel>
							<Tabs.Panel value="subjects" style={scrollPanel}>
								<SubjectsPanel
									scopes={scopes}
									refresh={refresh}
									writable={writable}
									onRefresh={onRefresh}
									open={setDraft}
								/>
							</Tabs.Panel>
							<Tabs.Panel value="scope" style={scrollPanel}>
								<ScopePanel
									scopes={scopes}
									refresh={refresh}
									writable={writable}
									onRefresh={onRefresh}
									open={setDraft}
								/>
							</Tabs.Panel>
						</Tabs>
						<Modal
							opened={draft !== undefined}
							onClose={() => setDraft(undefined)}
							title={
								draft?.kind === 'grant'
									? draft.current
										? `授权 #${draft.current.grantId}`
										: draft.initial?.mute
											? '临时禁言'
											: '新增授权'
									: draft?.current
										? `成员绑定 #${draft.current.membershipId}`
										: '新增角色绑定'
							}
						>
							{draft && (
								<PolicyEditor
									draft={draft}
									scopes={scopes}
									writable={writable}
									onRefresh={onRefresh}
									close={() => setDraft(undefined)}
								/>
							)}
						</Modal>
					</>
				)}
			</Stack>
		</WorkbenchMantineProvider>
	)
}

export default managerScope.render(PermissionsManager)
