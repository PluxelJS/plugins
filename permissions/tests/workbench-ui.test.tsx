import { MantineProvider } from '@mantine/core'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import type { PermissionScope } from '../src/contracts.ts'

const scopes = [
	{ key: 'discord.guild', codec: 'bigintId' },
	{ key: 'discord.channel', codec: 'integerId' },
] as const satisfies readonly PermissionScope[]

vi.mock('@pluxel/workbench/react', () => ({
	createWorkbenchRenderer: () => ({
		render: (View: unknown) => View,
		useWorkbench: () => ({ host: { colorScheme: 'dark', locale: 'zh-TW', document: null } }),
		query: () => ({ useQuery: () => ({ status: 'success', data: { writable: false } }) }),
		queryFamily: () => ({ useQuery: () => ({ status: 'success', data: scopes }) }),
	}),
}))

import PermissionsManager from '../src/ui/manager.tsx'
import { ScopeInput, scopeResources } from '../src/ui/scope-input.tsx'

it('renders the real Mantine manager with a read-only permission tester', () => {
	const markup = renderToStaticMarkup(<PermissionsManager />)
	for (const text of [
		'当前会话只读',
		'主体键',
		'声明插件',
		'精确动作',
		'测试权限',
		'添加作用域',
		'角色',
		'范围管理',
	])
		expect(markup).toContain(text)
	expect(markup).not.toContain('创建角色')
})

it('renders typed dimensions and passes bigint IDs to server validation without truncation', () => {
	const value = [
		{ key: 'discord.guild', values: ['91023456789012345678901234'] },
		{ key: 'discord.channel', values: ['7'] },
	]
	const markup = renderToStaticMarkup(
		<MantineProvider>
			<ScopeInput value={value} scopes={scopes} onChange={() => {}} />
		</MantineProvider>,
	)
	for (const text of [
		'discord.guild',
		'discord.channel',
		'bigintId',
		'integerId',
		'91023456789012345678901234',
	])
		expect(markup).toContain(text)
	expect(scopeResources(value)).toEqual([
		{ key: 'discord.guild', value: '91023456789012345678901234' },
		{ key: 'discord.channel', value: '7' },
	])
})
