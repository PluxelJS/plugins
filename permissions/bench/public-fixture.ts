import assert from 'node:assert/strict'
import { BasePlugin, definePluginRef, Plugin } from '@pluxel/core'
import {
	allOfScopes,
	createPermContext,
	definePluginPermissions,
	Perm,
	permissions,
} from '@pluxel/services/permissions'
import { sqlite } from '@pluxel/services/sqlite'
import { libsql } from '@pluxel/services/sqlite/libsql'
import { createTestHost } from '@pluxel/test'
import { createDiskFixture } from '@pluxel/test/fixtures'
import { BASE_ROLE_ID, PermissionsPlugin } from '@pluxel/plugin-permissions'

@Plugin()
class Reports extends BasePlugin {
	private readonly perm = this.ctx.service(Perm)
	readonly actions = Object.values(reportPerms.actions)

	protected override init() {
		this.perm.register(reportPerms)
	}

	can(event: Perm.Context) {
		return this.perm.can(this.actions[0]!, event)
	}

	access(event: Perm.Context) {
		return this.perm.access(event)
	}
}

@Plugin()
class ReportReader extends BasePlugin {
	private readonly perm = this.ctx.service(Perm)

	canCross(event: Perm.Context) {
		return this.perm.can(reportPerms.actions['report.0'], event)
	}

	access(event: Perm.Context) {
		return this.perm.access(event)
	}
}

const ReportsRef = definePluginRef<Reports>()
const reportPerms = definePluginPermissions(ReportsRef, {
	scopes: {
		guild: { type: BigInt },
		project: { type: String },
	},
	actions: Object.fromEntries(
		Array.from({ length: 16 }, (_, i) => [
			`report.${i}`,
			{ description: 'Read report', defaultEffect: 'deny' as const },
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
	const [manager, reports, reader] = await host.start([
		PermissionsPlugin.nodeAddress(),
		Reports.nodeAddress(),
		ReportReader.nodeAddress(),
	])
	const { guild, project } = reportPerms.scopes
	const scopes = [guild.of(17n), project.of('A')]
	const staticAction = reportPerms.actions['report.0']
	const context = (subjectKey: string, signal?: AbortSignal) =>
		createPermContext(subjectKey, { scopes, signal })
	const known = context('member:known', new AbortController().signal)
	const addresses = reports.actions.map(({ definition, action }) => ({ definition, action }))
	const grant = await manager.setGrant({
		expectedRevision: 0,
		owner: { kind: 'role', roleId: BASE_ROLE_ID },
		target: { definition: Reports.address(), pattern: 'report.*' },
		selector: allOfScopes(guild.eq(17n), project.eq('A')),
		effect: 'allow',
	})
	if (grant.isErr()) throw new Error(grant.error.message)
	for (const scope of scopes) {
		assert.equal(
			await reports.can(
				createPermContext(known.subjectKey, { scopes: [scope], signal: known.signal }),
			),
			false,
		)
	}
	const dto = { subjectKey: known.subjectKey, scopes: known.toScopes(), signal: known.signal }
	let nextSubject = 0
	const resources = setup.move()
	return {
		actions: reports.actions,
		staticAction,
		can: () => reports.can(known),
		canCross: () => reader.canCross(known),
		canFresh: (signal?: AbortSignal) => reports.can(context(known.subjectKey, signal)),
		access: () => reports.access(known),
		crossAccess: () => reader.access(known),
		coldCan: () => reports.can(context(`cold:${nextSubject++}`, new AbortController().signal)),
		addresses,
		addressCan: () => manager.can(addresses[0]!, known),
		addressCanDto: () => manager.can(addresses[0]!, dto),
		addressAccess: () => manager.access(known),
		close: () => resources.disposeAsync(),
	}
}
