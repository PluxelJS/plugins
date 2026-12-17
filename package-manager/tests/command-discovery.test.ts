import { createCommandGateway, defineCommandApi } from '@pluxel/commands/pluxel'
import { packageManagerCommands } from '@pluxel/plugin-package-manager/commands'
import { expect, it } from 'vitest'

it('distinguishes preview, confirmation, installation and removal in both languages', async () => {
	const api = defineCommandApi({ packages: packageManagerCommands })
	const { catalog } = await createCommandGateway(api, { catalog: true })
	const first = (query: string) => catalog.search({ query, limit: 1 }).items[0]?.path

	expect(first('安装插件')).toBe('packages.install')
	expect(first('准备安装插件')).toBe('packages.prepare')
	expect(first('确认安装插件')).toBe('packages.confirm')
	expect(first('卸载插件')).toBe('packages.remove')
	expect(first('install plugin')).toBe('packages.install')
	expect(first('prepare install')).toBe('packages.prepare')
	expect(first('confirm install')).toBe('packages.confirm')
	expect(first('uninstall')).toBe('packages.remove')
})
