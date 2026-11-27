import {
	Button,
	Group,
	NumberInput,
	Select,
	Stack,
	Tabs,
	Text,
	TextInput,
	Title,
} from '@mantine/core'
import { WorkbenchMantineProvider } from '@pluxel/workbench/mantine'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type {
	PermissionAction,
	PermissionRule,
	PermissionRuleKey,
	PermissionRuleOwner,
} from '../contracts.ts'
import { ActionsPanel } from './actions.tsx'
import { GroupsPanel } from './groups.tsx'
import { accessQuery, managerScope } from './manager.scope.ts'
import { RuleEditor, type RuleDraft } from './rules.tsx'
import { SubjectsPanel, type SubjectSelection } from './subjects.tsx'
import { definitionLabel, errorMessage, ownerKey, PageStatus } from './support.tsx'
import { TestPanel, usePermissionTester } from './test-permission.tsx'

type Section = 'test' | 'actions' | 'groups' | 'subjects' | 'rules'

interface RuleDestination {
	readonly owner?: PermissionRuleOwner
	readonly focus?: PermissionRuleKey
	readonly seeds?: readonly PermissionRuleKey[]
	readonly scopeKey?: string | null
}

function RuleOwnerForm({
	initial,
	select,
}: {
	initial?: PermissionRuleOwner
	select(owner: PermissionRuleOwner): void
}) {
	const [kind, setKind] = useState(initial?.kind ?? 'group')
	const [groupId, setGroupId] = useState<number | string>(initial?.groupId ?? '')
	const [subjectKey, setSubjectKey] = useState(initial?.subjectKey ?? '')

	function submit(event: FormEvent) {
		event.preventDefault()
		if (kind === 'subject' && subjectKey) select({ kind, subjectKey })
		if (
			kind === 'group' &&
			typeof groupId === 'number' &&
			Number.isSafeInteger(groupId) &&
			groupId > 0
		) {
			select({ kind, groupId })
		}
	}

	return (
		<form onSubmit={submit}>
			<Group align="end" gap="xs">
				<Select
					size="xs"
					label="规则归属"
					data={[
						{ label: '权限组', value: 'group' },
						{ label: '主体', value: 'subject' },
					]}
					value={kind}
					allowDeselect={false}
					onChange={(value) => setKind(value === 'subject' ? 'subject' : 'group')}
				/>
				{kind === 'group' ? (
					<NumberInput
						size="xs"
						label="权限组 ID"
						min={1}
						allowDecimal={false}
						value={groupId}
						onChange={setGroupId}
						required
					/>
				) : (
					<TextInput
						size="xs"
						label="外部主体键"
						value={subjectKey}
						onChange={(event) => setSubjectKey(event.currentTarget.value)}
						required
					/>
				)}
				<Button type="submit" variant="default" size="xs">
					打开规则
				</Button>
			</Group>
		</form>
	)
}

function PermissionsManager() {
	const { host } = managerScope.useWorkbench()
	const access = accessQuery.useQuery()
	const writable = access.data?.writable === true
	const [section, setSection] = useState<Section>('test')
	const [ruleView, setRuleView] = useState<RuleDestination & { visit: number }>({ visit: 0 })
	const [draft, setDraft] = useState<RuleDraft>()
	const [subject, setSubject] = useState<SubjectSelection>()
	const [subjectVisit, setSubjectVisit] = useState(0)
	const [refresh, setRefresh] = useState(0)
	const tester = usePermissionTester(refresh)
	const [catalogRevision, setCatalogRevision] = useState(0)
	const [policyRevision, setPolicyRevision] = useState<number>()
	const [error, setError] = useState<string>()

	const onCatalogRevision = useCallback((revision: number) => {
		setCatalogRevision((previous) => Math.max(previous, revision))
	}, [])

	function onRevision(revision?: number) {
		setRefresh((value) => value + 1)
		if (revision !== undefined) setPolicyRevision((value) => Math.max(value ?? 0, revision))
	}

	useEffect(() => {
		const document = host.document
		const dirty = !!draft?.changes.length
		document?.setDirty(dirty)
		return () => document?.setDirty(false)
	}, [host.document, draft?.changes.length])

	function openSubject(subjectKey: string, scopeKey?: string) {
		setSubject({ subjectKey, ...(scopeKey !== undefined && { scopeKey }) })
		setSubjectVisit((value) => value + 1)
		setSection('subjects')
	}

	function testAction(action: PermissionAction) {
		tester.setForm({
			...tester.form,
			definition: definitionLabel(action.definition),
			action: action.action,
		})
		setSection('test')
	}

	async function openRules(destination: RuleDestination) {
		setError(undefined)
		const { owner } = destination
		const discard = draft && (!owner || ownerKey(draft.owner) !== ownerKey(owner))
		if (discard) {
			if (
				!(await host.confirm({
					title: '放弃当前规则草稿？',
					message: '规则草稿只属于当前主体或权限组，切换后将丢弃尚未保存的改动。',
					confirmLabel: '放弃并切换',
					tone: 'danger',
				}))
			)
				return
			setDraft((current) => (current === draft ? undefined : current))
		}
		setRuleView((previous) => ({ ...destination, visit: previous.visit + 1 }))
		setSection('rules')
	}

	function showRules(destination: RuleDestination) {
		void openRules(destination).catch((caught: unknown) => setError(errorMessage(caught)))
	}

	function setActive(value: string | null) {
		if (
			value === 'test' ||
			value === 'actions' ||
			value === 'groups' ||
			value === 'subjects' ||
			value === 'rules'
		)
			setSection(value)
	}

	const panelStyle = {
		minHeight: 0,
		overflowY: 'auto',
		flex: 1,
		paddingTop: 'var(--mantine-spacing-md)',
	} as const
	const focusRule = (rule: PermissionRule) => showRules({ owner: rule.owner, focus: rule })
	const activeDraft =
		draft && ruleView.owner && ownerKey(draft.owner) === ownerKey(ruleView.owner)
			? draft
			: undefined

	return (
		<WorkbenchMantineProvider colorScheme={host.colorScheme}>
			<Stack p="lg" gap="sm" h="100%" style={{ minHeight: 0 }}>
				<Group justify="space-between">
					<Title order={3}>权限</Title>
					{access.data && !writable && (
						<Text size="sm" c="dimmed">
							当前会话只读
						</Text>
					)}
				</Group>
				{error && (
					<Text role="alert" c="red" size="sm">
						{error}
					</Text>
				)}
				<PageStatus query={access} />
				{access.status === 'success' && (
					<Tabs
						value={section}
						onChange={setActive}
						keepMounted={false}
						style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
					>
						<Tabs.List>
							<Tabs.Tab value="test">测试权限</Tabs.Tab>
							<Tabs.Tab value="actions">动作目录</Tabs.Tab>
							<Tabs.Tab value="groups">权限组</Tabs.Tab>
							<Tabs.Tab value="subjects">主体</Tabs.Tab>
							<Tabs.Tab value="rules">
								{draft ? `规则（${draft.changes.length} 项待保存）` : '规则'}
							</Tabs.Tab>
						</Tabs.List>
						<Tabs.Panel value="test" style={panelStyle}>
							<TestPanel
								tester={tester}
								policyRevision={policyRevision}
								catalogRevision={catalogRevision}
								stale={tester.last?.refresh !== refresh}
								openRule={focusRule}
								addRule={(owner, rule) => showRules({ owner, seeds: [rule] })}
								writable={writable}
							/>
						</Tabs.Panel>
						<Tabs.Panel value="actions" style={panelStyle}>
							<ActionsPanel
								writable={writable}
								onTest={testAction}
								onEdit={(seeds) => showRules({ owner: ruleView.owner, seeds })}
								onRevision={onCatalogRevision}
							/>
						</Tabs.Panel>
						<Tabs.Panel value="groups" style={panelStyle}>
							<GroupsPanel
								writable={writable}
								refresh={refresh}
								onRevision={onRevision}
								openRules={(owner) => showRules({ owner })}
								openSubject={openSubject}
							/>
						</Tabs.Panel>
						<Tabs.Panel value="subjects" style={panelStyle}>
							<SubjectsPanel
								key={subjectVisit}
								writable={writable}
								refresh={refresh}
								onRevision={onRevision}
								openRules={(owner, scopeKey) => showRules({ owner, scopeKey })}
								selection={subject}
								select={setSubject}
							/>
						</Tabs.Panel>
						<Tabs.Panel value="rules" style={panelStyle}>
							<Stack gap="md">
								<RuleOwnerForm
									key={ruleView.visit}
									initial={ruleView.owner}
									select={(owner) => showRules({ owner, seeds: ruleView.seeds })}
								/>
								{ruleView.owner && (
									<RuleEditor
										key={ruleView.visit}
										owner={ruleView.owner}
										focus={ruleView.focus}
										seeds={ruleView.seeds ?? []}
										initialScope={ruleView.scopeKey}
										draft={activeDraft}
										setDraft={(next) =>
											setDraft((current) => (current === activeDraft ? next : current))
										}
										refresh={refresh}
										onRevision={onRevision}
										writable={writable}
									/>
								)}
							</Stack>
						</Tabs.Panel>
					</Tabs>
				)}
			</Stack>
		</WorkbenchMantineProvider>
	)
}

export default managerScope.render(PermissionsManager)
