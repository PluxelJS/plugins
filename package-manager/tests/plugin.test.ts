import type { Workbench } from '@pluxel/workbench'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { BasePlugin, Plugin, parsePluginNodeAddress, defineServiceRef } from '@pluxel/core'
import {
	plugin,
	createHost,
	defineHostApplication,
	fromEnv,
	resolveHostApplication,
} from '@pluxel/host'
import { commands } from '@pluxel/commands/pluxel'

import { createResolvedHost, installPluginSources } from '@pluxel/host/internal'
import { createServiceInternalTestHost } from '@pluxel/services/internal/test'
import { afterEach, describe, expect, it } from 'vitest'
import { extractFormFields } from 'valibot-form'
import { buildEditableConfigPatch } from 'valibot-form/web'
import { PackageManagerConfig, PackageManagerPlugin, packageManagerCommands } from '../src/index.ts'

const WorkbenchRef = defineServiceRef<Workbench>()
const roots: string[] = []

let headlessRoot = ''
@Plugin()
class HeadlessPackageConsumer extends BasePlugin {
	constructor(private readonly packages: PackageManagerPlugin) {
		super()
	}
	async init() {
		expect(this.ctx.service(WorkbenchRef)).toBeUndefined()
		expect(await this.packages.snapshot()).toMatchObject({
			rootDir: headlessRoot,
			packages: [],
			markets: [],
			sourceUpdates: 'next-start',
		})
		expect(
			await this.packages.prepareInstall(['https://example.invalid/plugin.tgz']),
		).toMatchObject({ ok: false, failed: [{ code: 'invalid_spec' }] })
		expect(await this.packages.confirmInstall('expired-plan')).toMatchObject({
			ok: false,
			failed: [{ code: 'invalid_plan' }],
		})
		expect(await this.packages.listMarketPackages('unknown')).toMatchObject({
			ok: false,
			error: { code: 'unknown_market' },
		})
		const rejected = await this.packages.install(['https://example.invalid/plugin.tgz'])
		expect(rejected.ok).toBe(false)
		expect(rejected.failed[0]?.code).toBe('invalid_spec')
	}
}

afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('PackageManagerPlugin', () => {
	it('round-trips a shadowed false and restores ignoreScripts inheritance', async () => {
		const owner = PackageManagerPlugin.nodeAddress()
		const fields = extractFormFields(PackageManagerConfig)
		const independent = { minimumReleaseAgeMinutes: 90 }
		await using host = await createHost({
			plugins: [plugin(PackageManagerPlugin, { config: { ignoreScripts: true } })],
			config: { mode: 'declared-first' },
			document: false,
		})
		await expect(host.config.patch(owner, { set: independent })).resolves.toMatchObject({
			ok: true,
		})

		async function verify(managed: Record<string, unknown>, shadowed: boolean) {
			const result = await host.config.get(owner)
			if (result.ok === false) throw new Error(result.message)
			expect(result.managedInput).toEqual(managed)
			expect(result.effectiveInput).toEqual({ ...independent, ignoreScripts: true })
			expect(result.config).toMatchObject({ ...independent, ignoreScripts: true })
			expect(result.shadowedPaths).toEqual(shadowed ? [['ignoreScripts']] : [])
			expect(result.sources).toContainEqual(
				expect.objectContaining({
					kind: 'declaration',
					path: ['ignoreScripts'],
				}),
			)
			return result
		}
		const before = await verify(independent, false)
		const off = buildEditableConfigPatch(
			fields,
			{ ...independent, ignoreScripts: false },
			before.managedInput!,
		)
		expect(off).toEqual({ set: { ignoreScripts: false } })
		await expect(
			host.config.patch(owner, off, {
				expectedManagedRevision: before.managedRevision,
			}),
		).resolves.toMatchObject({ ok: true })
		const saved = await verify({ ...independent, ignoreScripts: false }, true)
		const inherit = buildEditableConfigPatch(
			fields,
			{ ...independent, ignoreScripts: undefined },
			saved.managedInput!,
		)
		expect(inherit).toEqual({ remove: [['ignoreScripts']] })
		await expect(
			host.config.patch(owner, inherit, {
				expectedManagedRevision: saved.managedRevision,
			}),
		).resolves.toMatchObject({ ok: true })
		await verify(independent, false)
	})
	it('accepts env-bound deployment configuration without Workbench or installation-state overrides', async () => {
		const root = await mkdtemp(resolve(tmpdir(), 'pluxel-package-manager-headless-'))
		roots.push(root)
		headlessRoot = resolve(root, 'managed')
		const application = defineHostApplication(() => ({
			plugins: [
				plugin(PackageManagerPlugin, {
					config: {
						rootDir: fromEnv('MANAGED_ROOT'),
						minimumReleaseAgeMinutes: fromEnv('MINIMUM_RELEASE_AGE'),
					},
				}),
				plugin(HeadlessPackageConsumer, { autoStart: true }),
			],
			sources: [{ directory: resolve(headlessRoot, 'entries'), include: ['*.mjs'] }],
			services: [commands()],
		}))
		const resolved = await resolveHostApplication(application, {
			root,
			mode: 'test',
			bindings: {},
			env: { MANAGED_ROOT: headlessRoot, MINIMUM_RELEASE_AGE: '0' },
		})
		const host = await createResolvedHost(resolved)
		try {
			// This file tests Host source integration: native/Vite loaders install the same declaration.
			installPluginSources(host.ctx, {
				updates: 'next-start',
				root,
				sources: resolved.sources ?? [],
			})
			await host.start()
			const status = await host.status()
			expect(status.summary.running).toBe(2)
			expect(existsSync(resolve(headlessRoot, 'entries'))).toBe(true)
		} finally {
			await host.close()
		}
		expect(existsSync(resolve(headlessRoot, '.writer'))).toBe(false)
	})
	it.each([undefined, '*.js'])('validates source %s before producer effects', async (include) => {
		const root = await mkdtemp(resolve(tmpdir(), 'pluxel-package-manager-plugin-'))
		roots.push(root)
		const managedRoot = resolve(root, 'managed')

		{
			await using host = await createServiceInternalTestHost()
			if (include)
				installPluginSources(host.ctx, {
					updates: 'live',
					root,
					sources: [
						{
							directory: resolve(managedRoot, 'entries'),
							include: [include],
						},
					],
				})

			const failure = await host.commitExpectFail((change) => {
				change.start(PackageManagerPlugin.nodeAddress(), {
					initialConfig: {
						rootDir: managedRoot,
						ignoreScripts: true,
						allowBuilds: [],
						minimumReleaseAgeMinutes: 0,
					},
				})
			})

			expect(failure.lifecycleReport.issues).toContainEqual(
				expect.objectContaining({
					plugin: parsePluginNodeAddress(PackageManagerPlugin.nodeAddress()),
					kind: 'start_failed',
					message: expect.stringMatching(/Plugin source|Plugin sources/),
				}),
			)
			expect(host.isRunning(PackageManagerPlugin.nodeAddress())).toBe(false)
			expect(existsSync(managedRoot)).toBe(false)
			expect(host.commands.snapshot().descriptors.some(({ name }) => name === 'install')).toBe(
				false,
			)
			expect(host.commands.snapshot().descriptors.some(({ name }) => name === 'remove')).toBe(false)
		}
	})
	it('starts the producer after declaration coverage is installed', async () => {
		const root = await mkdtemp(resolve(tmpdir(), 'pluxel-package-manager-plugin-'))
		roots.push(root)
		const managedRoot = resolve(root, 'managed')
		await using host = await createServiceInternalTestHost()
		installPluginSources(host.ctx, {
			updates: 'live',
			root,
			sources: [
				{
					directory: resolve(managedRoot, 'entries'),
					include: ['*.mjs'],
				},
			],
		})
		await host.start(PackageManagerPlugin.nodeAddress(), {
			initialConfig: { rootDir: managedRoot, minimumReleaseAgeMinutes: 0 },
		})
		expect(existsSync(resolve(managedRoot, 'entries'))).toBe(true)
		expect(host.commands.snapshot().descriptors.some(({ name }) => name === 'install')).toBe(true)

		await expect(
			host.commands.execute(packageManagerCommands.install, { specs: [] }),
		).resolves.toMatchObject({
			status: 'error',
			error: { _tag: 'InputValidationError', issues: expect.any(Array) },
		})
		await expect(
			host.commands.execute(packageManagerCommands.confirm, { planId: 'expired-plan' }),
		).resolves.toMatchObject({
			status: 'ok',
			value: {
				ok: false,
				succeeded: [],
				failed: [{ code: 'invalid_plan' }],
				published: [],
				withdrawn: [],
			},
		})
	})
})
