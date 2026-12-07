import assert from 'node:assert/strict'
import { BasePlugin, Plugin } from '@pluxel/core'
import { allOf, createContext, definePerm, Perm, permissions } from '@pluxel/services/permissions'
import { sqlite } from '@pluxel/services/sqlite'
import { libsql } from '@pluxel/services/sqlite/libsql'
import { createTestHost } from '@pluxel/test'
import { createDiskFixture } from '@pluxel/test/fixtures'
import { BASE_ROLE_ID, Permissions } from '@pluxel/plugin-permissions'

@Plugin()
class Reports extends BasePlugin {
	private readonly perm = this.ctx.service(Perm)
	private readonly registered = this.perm.register(reportPerms)
	readonly actions = Object.values(this.registered.actions)
	readonly guild = this.registered.scopes.guild
	readonly project = this.registered.scopes.project

	can(event: Perm.Context) {
		return this.perm.can(this.actions[0]!, event)
	}

	access(event: Perm.Context) {
		return this.perm.access(event)
	}
}

const reportPerms = definePerm.plugin(Reports, {
	scopes: {
		guild: { key: 'reports.guild', type: BigInt },
		project: { key: 'reports.project', type: String },
	},
	actions: Object.fromEntries(
		Array.from({ length: 16 }, (_, i) => [
			`report.${i}`,
			{ action: `report.${i}`, description: 'Read report', defaultEffect: 'deny' as const },
		]),
	),
})

export async function createPublicFixture() {
	assert.match(import.meta.resolve('@pluxel/services/permissions'), /\/dist\//)
	await using setup = new AsyncDisposableStack()
	const dir = setup.use(await createDiskFixture({}))
	const host = setup.use(
		await createTestHost({ services: [sqlite(libsql({ directory: dir.path })), permissions()] }),
	)
	const [manager, reports] = await host.start([Permissions.nodeAddress(), Reports.nodeAddress()])
	const scopes = [
		[reports.guild, 17n],
		[reports.project, 'A'],
	] as const
	const context = (subjectKey: string, signal?: AbortSignal) =>
		createContext(subjectKey, { scopes, signal })
	const known = context('member:known', new AbortController().signal)
	const addresses = reports.actions.map(({ definition, action }) => ({ definition, action }))
	const grant = await manager.setGrant({
		expectedRevision: 0,
		owner: { kind: 'role', roleId: BASE_ROLE_ID },
		definition: Reports.address(),
		pattern: 'report.*',
		selector: allOf(reports.guild.eq(17n), reports.project.eq('A')),
		effect: 'allow',
	})
	if (grant.isErr()) throw new Error(grant.error.message)
	for (const scope of scopes) {
		assert.equal(
			await reports.can(createContext(known.subjectKey, { scopes: [scope], signal: known.signal })),
			false,
		)
	}
	const dto = { subjectKey: known.subjectKey, scopes: known.toScopes(), signal: known.signal }
	let nextSubject = 0
	const resources = setup.move()
	return {
		actions: reports.actions,
		can: () => reports.can(known),
		canFresh: (signal?: AbortSignal) => reports.can(context(known.subjectKey, signal)),
		access: () => reports.access(known),
		coldCan: () => reports.can(context(`cold:${nextSubject++}`, new AbortController().signal)),
		addresses,
		addressCan: () => manager.can(addresses[0]!, known),
		addressCanDto: () => manager.can(addresses[0]!, dto),
		addressAccess: () => manager.access(known),
		close: () => resources.disposeAsync(),
	}
}
