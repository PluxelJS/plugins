import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createScriptScope } from '@pluxel/agent-sdk/host'
import { plugin, createHost, defineHostApplication, type PluginHost } from '@pluxel/host'
import { createNodeScriptOwner } from '@pluxel/host/internal/agent/node'
import { PermissionsPlugin } from '@pluxel/plugin-permissions'
import { commands, Commands } from '@pluxel/commands/pluxel'
import { permissions, permContext } from '@pluxel/services/permissions'
import { sqlite } from '@pluxel/services/sqlite'
import { libsql } from '@pluxel/services/sqlite/libsql'
import { Entrypoints, Reports, ReportStore } from './business.ts'
import { ProjectNotFound, reportCommands } from './commands.ts'

export default defineHostApplication(({ env }) => ({
	plugins: [
		plugin(PermissionsPlugin, { autoStart: true }),
		plugin(ReportStore, { autoStart: true }),
		plugin(Reports, { autoStart: true }),
		plugin(Entrypoints, { autoStart: true }),
	],
	services: [commands(), permissions(), sqlite(libsql({ directory: env.PROBE_STORAGE! }))],
	document: false,
	async launch({ host }) {
		const code = JSON.parse(await readFile(env.PROBE_CONTROL!, 'utf8'))
		const result = await verify(host, code)
		console.log(`PERMISSION_HOST_RESULT ${JSON.stringify(result)}`)
	},
}))

type ScriptCode = Parameters<
	ReturnType<typeof createNodeScriptOwner>['executor']['submit']
>[0]['code']

async function verify(host: PluginHost, code: ScriptCode) {
	await using entry = createScriptScope({ ctx: host.ctx })
	await using control = createNodeScriptOwner({ ctx: host.ctx })
	async function manage(operation: 'grant' | 'revoke') {
		await control.executor.submit(
			{
				runId: operation,
				code,
				input: {
					operation,
					definition: Reports.address(),
					entrypointsDefinition: Entrypoints.address(),
				},
			},
			'test-operator',
		)
		const run = await control.executor.settled(operation, 'test-operator')
		assert.ok(run?.state === 'succeeded', JSON.stringify(run))
		return run.value as { allowed: boolean; policyRevision: number }
	}

	const granted = await manage('grant')
	assert.equal(granted.allowed, true)
	const { instance: store } = await entry.sdk.plugin(ReportStore.nodeAddress()).instance()
	const { instance: reports } = await entry.sdk.plugin(Reports.nodeAddress()).instance()
	const { instance: endpoints } = await entry.sdk.plugin(Entrypoints.nodeAddress()).instance()
	const catalog = host.ctx.service(Commands)
	const session = 'session-user-42'
	const report = reportCommands.export
	const contextFor = (actor: string, channelId: bigint, signal?: AbortSignal) =>
		[permContext.of(endpoints.contextForSession(actor, channelId, signal))] as const
	const context = contextFor(session, 7n)
	const exportReport = () =>
		catalog.execute(report, { project: endpoints.projectForChannel(7n) }, { context })
	const command = (
		channelId: bigint,
		actor = session,
		contextSignal?: AbortSignal,
		signal?: AbortSignal,
	) =>
		catalog.execute(
			report,
			{ project: endpoints.projectForChannel(channelId) },
			{ context: contextFor(actor, channelId, contextSignal), signal },
		)
	const exportFrom = async (
		request: ReturnType<typeof endpoints.fromDiscord> | ReturnType<typeof command>,
	) => {
		const result = await request
		if (result.isErr()) return result.error._tag
		return result.value
	}
	const allowed = await Promise.all([
		exportFrom(endpoints.fromDiscord(session, 7n)),
		exportFrom(exportReport()),
		exportFrom(endpoints.fromJob(7n)),
	])
	assert.deepEqual(
		allowed,
		Array.from({ length: 3 }, () => ['sensitive report line']),
	)
	assert.equal(store.readCount(), 3)

	const denied = await Promise.all([
		exportFrom(endpoints.fromDiscord(session, 8n)),
		exportFrom(command(8n)),
		exportFrom(endpoints.fromJob(8n)),
		exportFrom(endpoints.fromDiscord('session-user-99', 7n)),
		exportFrom(command(7n, 'session-user-99')),
	])
	assert.deepEqual(denied, Array(5).fill('ForbiddenError'))
	const deniedReads = store.readCount() - 3
	assert.equal(deniedReads, 0)

	const cancellation = new Error('request cancelled by verified entry')
	const signal = AbortSignal.abort(cancellation)
	await assert.rejects(
		endpoints.fromDiscord(session, 7n, signal),
		(cause) => cause === cancellation,
	)
	await assert.rejects(endpoints.fromJob(7n, signal), (cause) => cause === cancellation)
	const cancelled = await exportFrom(command(7n, session, signal))
	const timeout = await exportFrom(
		command(
			7n,
			session,
			undefined,
			AbortSignal.abort(new DOMException('timed out', 'TimeoutError')),
		),
	)
	assert.equal(cancelled, 'AbortedError')
	assert.equal(timeout, 'TimeoutError')
	const abortedReads = store.readCount() - 3
	assert.equal(abortedReads, 0)

	await using other = await createHost({
		plugins: [
			plugin(ReportStore, { autoStart: true }),
			plugin(Reports, { autoStart: true }),
			plugin(Entrypoints, { autoStart: true }),
		],
		services: [commands(), permissions({ mode: 'allow-all' })],
		document: false,
	})
	await other.start()
	await using foreignEntry = createScriptScope({ ctx: other.ctx })
	const { instance: foreignEndpoints } = await foreignEntry.sdk
		.plugin(Entrypoints.nodeAddress())
		.instance()
	const { instance: foreignReports } = await foreignEntry.sdk
		.plugin(Reports.nodeAddress())
		.instance()
	const foreignContext = foreignEndpoints.contextForSession('session-user-99', 7n)
	assert.equal(await exportFrom(reports.exportDetails('A', foreignContext)), 'ForbiddenError')
	assert.deepEqual(await exportFrom(foreignReports.exportDetails('A', foreignContext)), [
		'sensitive report line',
	])

	const missing = await catalog.execute(report, { project: 'absent' }, { context })
	assert.ok(missing.isErr() && ProjectNotFound.is(missing.error))
	const missingProject = missing.error.project
	assert.equal(missingProject, 'absent')
	assert.equal(store.readCount(), 4)

	const revoked = await manage('revoke')
	assert.equal(revoked.allowed, false)
	assert.equal(revoked.policyRevision, granted.policyRevision + 1)
	assert.equal(await exportFrom(exportReport()), 'ForbiddenError')
	await host.stopNode(PermissionsPlugin.nodeAddress())
	await assert.rejects(endpoints.fromDiscord(session, 7n), { reason: 'not_ready' })
	const unavailable = await exportFrom(exportReport())
	assert.equal(unavailable, 'DependencyError')
	const unavailableReads = store.readCount() - 4
	assert.equal(unavailableReads, 0)
	return {
		allowed,
		denied,
		cancelled,
		timeout,
		unavailable,
		missingProject,
		deniedReads,
		abortedReads,
		unavailableReads,
		granted,
		revoked,
	}
}
