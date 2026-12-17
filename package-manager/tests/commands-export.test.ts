import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assertContractExports } from '@pluxel/test/fixtures'
import {
	CommandNotFoundError,
	Commands,
	PublicationGoneError,
	commands,
} from '@pluxel/commands/pluxel'
import { createHost, plugin } from '@pluxel/host'
import { installPluginSources } from '@pluxel/host/internal'
import { afterEach, describe, expect, it } from 'vitest'
import { packageManagerCommands as pkgSubpathCommands } from '@pluxel/plugin-package-manager/commands'
import { packageManagerCommands as pkgRootCommands } from '@pluxel/plugin-package-manager'
import { packageManagerCommands as subpathCommands } from '../src/commands.ts'
import { PackageManagerPlugin, packageManagerCommands as rootCommands } from '../src/index.ts'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const roots: string[] = []

afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('@pluxel/plugin-package-manager/commands', () => {
	it('exports the exact same packageManagerCommands identity across source and built entries', async () => {
		expect(subpathCommands).toBe(rootCommands)
		expect(pkgSubpathCommands).toBe(rootCommands)
		expect(pkgRootCommands).toBe(rootCommands)
		for (const key of ['prepare', 'confirm', 'install', 'remove'] as const) {
			expect(subpathCommands[key]).toBe(rootCommands[key])
		}

		const dts = await readFile(resolve(packageDir, 'dist/commands.d.mts'), 'utf8')
		expect(dts).toContain('export declare const packageManagerCommands')
		for (const key of ['prepare', 'confirm', 'install', 'remove']) {
			expect(dts).toContain(`readonly ${key}:`)
		}
		expect(dts).not.toContain('PackageManagerPlugin')
		expect(dts).not.toContain('ManagedPackageStore')
		expect(dts).not.toContain('@pluxel/workbench')
		expect(dts).not.toContain('valibot-form')

		const distDirUrl = pathToFileURL(resolve(packageDir, 'dist') + '/').href
		const distCommandsUrl = pathToFileURL(resolve(packageDir, 'dist/commands.mjs')).href
		const distRootUrl = pathToFileURL(resolve(packageDir, 'dist/index.mjs')).href

		const report = await assertContractExports({
			root: packageDir,
			subpath: './commands',
			exports: ['packageManagerCommands'],
		})
		expect(report.main).toBe(distRootUrl)
		expect(report.entry).toBe(distCommandsUrl)
		expect(Object.keys(pkgSubpathCommands)).toEqual(['prepare', 'confirm', 'install', 'remove'])
		expect(pkgSubpathCommands.confirm.definition).toEqual({
			entry: { kind: 'package-root', packageName: '@pluxel/plugin-package-manager' },
			exportName: 'PackageManagerPlugin',
		})
		const loadedPackageDistUrls = report.loaded.filter((url) => url.startsWith(distDirUrl))
		expect(loadedPackageDistUrls).toContain(distCommandsUrl)
		expect(loadedPackageDistUrls).not.toContain(distRootUrl)
		for (const url of loadedPackageDistUrls) {
			expect(url).toMatch(/\/dist\/commands(?:-[^/]+)?\.mjs$/u)
		}

		const forbiddenExternal = [
			'@pluxel/workbench',
			'@pluxel/host',
			'pnpm-engine',
			'@pnpm/napi',
			'valibot-form',
			'valibot',
			'capnweb',
		]
		for (const forbidden of forbiddenExternal) {
			expect(
				report.specifiers.some((spec) => spec.includes(forbidden)),
				`unexpected resolved specifier matching ${forbidden}: ${JSON.stringify(report.specifiers)}`,
			).toBe(false)
			expect(
				report.loaded.some((url) => url.includes(forbidden)),
				`unexpected loaded URL matching ${forbidden}: ${JSON.stringify(report.loaded)}`,
			).toBe(false)
		}

		const sources = await Promise.all(
			loadedPackageDistUrls.map((url) => readFile(new URL(url), 'utf8')),
		)
		const combinedDistSource = sources.join('\n')
		for (const forbiddenSymbol of [
			'ManagedPackageStore',
			'PackageManagerStoppedError',
			'PackageManagerWorkbench',
			'PackageManagerConfig',
			'loadPnpmEngine',
			'@pnpm/napi',
			'@pluxel/workbench',
			'@pluxel/host/sources',
			'valibot-form',
		]) {
			expect(combinedDistSource).not.toContain(forbiddenSymbol)
		}
	})

	it('captures packageManagerCommands.confirm, executes cleanly, and rejects with PublicationGoneError after restart', async () => {
		const root = await mkdtemp(resolve(tmpdir(), 'pluxel-package-manager-capture-'))
		roots.push(root)
		const managedRoot = resolve(root, 'managed')

		await using host = await createHost({
			plugins: [
				plugin(PackageManagerPlugin, {
					autoStart: true,
					config: { rootDir: managedRoot, minimumReleaseAgeMinutes: 0 },
				}),
			],
			services: [commands()],
			document: false,
		})
		installPluginSources(host.ctx, {
			root,
			updates: 'live',
			sources: [{ directory: resolve(managedRoot, 'entries'), include: ['*.mjs'] }],
		})

		const catalog = host.ctx.service(Commands)
		const beforeStart = catalog.capture(subpathCommands.confirm)
		expect(beforeStart.isErr()).toBe(true)
		expect(CommandNotFoundError.is(beforeStart.isErr() ? beforeStart.error : undefined)).toBe(true)

		await host.start()

		const captured = catalog.capture(subpathCommands.confirm)
		expect(captured.isOk()).toBe(true)
		const selected = captured.unwrap()
		expect(selected.current).toBe(true)
		expect(selected.descriptor.name).toBe('confirm')

		const firstRun = await selected.execute({ planId: 'expired-plan' })
		expect(firstRun.isOk()).toBe(true)
		expect(firstRun.unwrap()).toMatchObject({
			ok: false,
			succeeded: [],
			failed: [{ code: 'invalid_plan' }],
			published: [],
			withdrawn: [],
		})

		await host.restartNode(PackageManagerPlugin.nodeAddress())
		expect(selected.current).toBe(false)

		const afterRestart = await selected.execute({ planId: 'expired-plan' })
		expect(afterRestart.isErr()).toBe(true)
		const restartError = afterRestart.isErr() ? afterRestart.error : undefined
		expect(PublicationGoneError.is(restartError)).toBe(true)
		expect(restartError?._tag).toBe('PublicationGoneError')

		const recaptured = catalog.capture(subpathCommands.confirm)
		expect(recaptured.isOk()).toBe(true)
		const nextSelected = recaptured.unwrap()
		expect(nextSelected.current).toBe(true)
		const secondRun = await nextSelected.execute({ planId: 'expired-plan' })
		expect(secondRun.isOk()).toBe(true)
		expect(secondRun.unwrap()).toMatchObject({
			ok: false,
			succeeded: [],
			failed: [{ code: 'invalid_plan' }],
		})
	})
})
