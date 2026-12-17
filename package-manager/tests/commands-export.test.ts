import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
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

const run = promisify(execFile)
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

		const dtsEntry = await readFile(resolve(packageDir, 'dist/commands.d.mts'), 'utf8')
		const chunkRefs = [...dtsEntry.matchAll(/from\s+"(\.\/commands-[^"]+)\.mjs"/gu)].map((match) =>
			resolve(packageDir, 'dist', `${match[1]}.d.mts`),
		)
		const dts = [
			dtsEntry,
			...(await Promise.all(chunkRefs.map((file) => readFile(file, 'utf8')))),
		].join('\n')
		expect(dtsEntry).toMatch(
			/export\s+(?:declare const packageManagerCommands|\{[^}]*\bpackageManagerCommands\b[^}]*\})/u,
		)
		expect(dts).toContain('declare const packageManagerCommands')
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

		const probe = `
import { registerHooks } from 'node:module'

const distDirUrl = ${JSON.stringify(distDirUrl)}
const distCommandsUrl = ${JSON.stringify(distCommandsUrl)}
const distRootUrl = ${JSON.stringify(distRootUrl)}

const resolvedSpecifiers = []
const loadedUrls = []
const loadedDistSources = []

registerHooks({
	resolve(specifier, context, nextResolve) {
		resolvedSpecifiers.push(specifier)
		return nextResolve(specifier, context)
	},
	load(url, context, nextLoad) {
		loadedUrls.push(url)
		const loaded = nextLoad(url, context)
		if (url.startsWith(distDirUrl) && loaded.source != null) {
			loadedDistSources.push({ url, source: String(loaded.source) })
		}
		return loaded
	},
})

const distCommands = await import(distCommandsUrl)
const pkgCommands = await import('@pluxel/plugin-package-manager/commands')

const beforeRootResolved = [...resolvedSpecifiers]
const beforeRootLoaded = [...loadedUrls]
const beforeRootDistSources = [...loadedDistSources]

const distRoot = await import(distRootUrl)
const pkgRoot = await import('@pluxel/plugin-package-manager')

const keys = ['prepare', 'confirm', 'install', 'remove']
const sameIdentity = {
	distToDistRoot: distCommands.packageManagerCommands === distRoot.packageManagerCommands,
	pkgSubpathToDist: pkgCommands.packageManagerCommands === distCommands.packageManagerCommands,
	pkgSubpathToPkgRoot: pkgCommands.packageManagerCommands === pkgRoot.packageManagerCommands,
	pkgRootToDistRoot: pkgRoot.packageManagerCommands === distRoot.packageManagerCommands,
	leavesMatch: keys.every(
		(key) => distCommands.packageManagerCommands[key] === distRoot.packageManagerCommands[key],
	),
}

console.log(JSON.stringify({
	keys: Object.keys(distCommands.packageManagerCommands),
	confirmDefinition: distCommands.packageManagerCommands.confirm.definition,
	sameIdentity,
	beforeRootResolved,
	beforeRootLoaded,
	beforeRootDistSources,
}))
`
		const { stdout } = await run(process.execPath, ['--input-type=module', '-e', probe], {
			cwd: packageDir,
		})
		const report = JSON.parse(stdout.trim()) as {
			keys: string[]
			confirmDefinition: unknown
			sameIdentity: Record<string, boolean>
			beforeRootResolved: string[]
			beforeRootLoaded: string[]
			beforeRootDistSources: { url: string; source: string }[]
		}

		expect(report.keys).toEqual(['prepare', 'confirm', 'install', 'remove'])
		expect(report.confirmDefinition).toEqual({
			entry: { kind: 'package-root', packageName: '@pluxel/plugin-package-manager' },
			exportName: 'PackageManagerPlugin',
		})
		expect(report.sameIdentity).toEqual({
			distToDistRoot: true,
			pkgSubpathToDist: true,
			pkgSubpathToPkgRoot: true,
			pkgRootToDistRoot: true,
			leavesMatch: true,
		})

		const loadedPackageDistUrls = report.beforeRootLoaded.filter((url) =>
			url.startsWith(distDirUrl),
		)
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
				report.beforeRootResolved.some((spec) => spec.includes(forbidden)),
				`unexpected resolved specifier matching ${forbidden}: ${JSON.stringify(report.beforeRootResolved)}`,
			).toBe(false)
			expect(
				report.beforeRootLoaded.some((url) => url.includes(forbidden)),
				`unexpected loaded URL matching ${forbidden}: ${JSON.stringify(report.beforeRootLoaded)}`,
			).toBe(false)
		}

		expect(report.beforeRootDistSources.length).toBeGreaterThan(0)
		const combinedDistSource = report.beforeRootDistSources.map(({ source }) => source).join('\n')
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
			document: 'session',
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

		await host.restartNode(PackageManagerPlugin)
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
