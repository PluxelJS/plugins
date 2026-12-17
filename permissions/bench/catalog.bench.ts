import { BasePlugin, definePluginRef, Plugin } from '@pluxel/core'
import {
	createPermContext,
	definePluginPermissions,
	Perm,
	PermissionEngine,
	permissions,
} from '@pluxel/services/permissions'
import { createTestHost } from '@pluxel/test'
import { expect, test } from 'vitest'
import { benchmarkOptions, reportBenchmark } from './measure'

const actionCount = 8192
const event = createPermContext('reader')

@Plugin()
class CatalogReader extends BasePlugin {
	private readonly slot = this.ctx.service(PermissionEngine)
	private decisions!: PermissionEngine.Decisions

	protected override init() {
		this.decisions = this.slot.provide({
			can: async () => true,
			access: async () => ({ policyRevision: 0, expiresAt: null, isFresh: true, can: () => true }),
		})
	}

	catalog() {
		return this.slot.catalog
	}
	access() {
		return this.decisions.access(event)
	}
}

@Plugin()
class Resources extends BasePlugin {
	protected override init() {
		this.ctx.service(Perm).register(permissionsDeclaration)
	}
}

const ResourcesRef = definePluginRef<Resources>()
const permissionsDeclaration = definePluginPermissions(ResourcesRef, {
	actions: Object.fromEntries(
		Array.from({ length: actionCount }, (_, i) => [
			`resource.${i}`,
			{ description: 'Read resource', defaultEffect: 'allow' as const },
		]),
	),
})

let starts = 0
let stops = 0
@Plugin()
class Unrelated extends BasePlugin {
	protected override init() {
		starts++
		this.ctx.effects.defer(
			() => {
				stops++
			},
			{ phase: 'shutdown' },
		)
	}
}

for (const count of [0, actionCount]) {
	test(
		`unrelated plugin lifecycle with ${count} published actions`,
		{ timeout: 60_000 },
		async ({ bench }) => {
			expect(import.meta.resolve('@pluxel/core')).toMatch(/\/dist\//)
			expect(import.meta.resolve('@pluxel/services/permissions')).toMatch(/\/dist\//)
			await using host = await createTestHost({ services: [permissions()] })
			const reader = await host.start(CatalogReader.nodeAddress())
			if (count) await host.start(Resources.nodeAddress())
			const catalog = reader.catalog()
			const view = await reader.access()
			const target = Unrelated.nodeAddress()
			const address = { definition: Resources.address(), action: `resource.${actionCount - 1}` }
			const started = starts
			const stopped = stops
			expect([...catalog.actions()]).toHaveLength(count)
			expect(view.can(address)).toBe(count > 0)

			const result = await bench(`unrelated start + stop, ${count} actions`, async () => {
				await host.start(target)
				await host.stop(target)
			}).run(benchmarkOptions)
			reportBenchmark(result)
			expect(starts - started).toBeGreaterThan(0)
			expect(stops - stopped).toBe(starts - started)
			expect(host.isRunning(target)).toBe(false)
			expect(reader.catalog()).toBe(catalog)
			expect(view.isFresh).toBe(true)
			expect(view.can(address)).toBe(count > 0)
		},
	)
}
