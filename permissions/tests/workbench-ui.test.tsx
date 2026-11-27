import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

vi.mock('@pluxel/workbench/react', () => ({
	createWorkbenchRenderer: () => ({
		render: (View: unknown) => View,
		useWorkbench: () => ({ host: { colorScheme: 'dark', document: null } }),
		query: () => ({
			useQuery: () => ({ status: 'success', data: { writable: false } }),
		}),
		queryFamily: () => ({ useQuery: vi.fn() }),
		mutation: () => ({
			useMutation: () => ({ isPending: false, mutateAsync: vi.fn() }),
		}),
	}),
}))

import PermissionsManager from '../src/ui/manager.tsx'

it('renders the read-only permission tester with its own Mantine context', () => {
	const markup = renderToStaticMarkup(createElement(PermissionsManager))
	expect(markup).toContain('当前会话只读')
	expect(markup).toContain('主体键')
	expect(markup).toContain('声明插件')
	expect(markup).toContain('精确动作')
	expect(markup).toContain('测试权限')
	expect(markup).not.toContain('创建组')
})
