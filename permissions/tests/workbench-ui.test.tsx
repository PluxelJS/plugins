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
		useWorkbench: () => ({ host: { colorScheme: 'dark', document: null } }),
		query: () => ({ useQuery: () => ({ status: 'success', data: { writable: false } }) }),
		queryFamily: () => ({ useQuery: () => ({ status: 'success', data: scopes }) }),
	}),
}))

import PermissionsManager from '../src/ui/manager.tsx'
import { ScopeInput, validateScopeInput } from '../src/ui/scope-input.tsx'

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

it('renders multiple typed dimensions and validates canonical text without truncating bigint IDs', () => {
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
	expect(() => validateScopeInput(value, scopes)).not.toThrow()
	expect(() =>
		validateScopeInput([{ key: 'discord.channel', values: ['9007199254740992'] }], scopes),
	).toThrow(/integerId/)
	expect(() => validateScopeInput([{ key: 'discord.guild', values: ['01'] }], scopes)).toThrow(
		/bigintId/,
	)
})
