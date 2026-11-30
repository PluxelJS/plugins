import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createScriptScope } from '@pluxel/agent-sdk/host'
import { createHost, defineHostApplication, type PluginHost } from '@pluxel/host'
import { createNodeScriptOwner } from '@pluxel/host/internal/agent/node'
import { Permissions } from '@pluxel/plugin-permissions'
import { commands, Commands } from '@pluxel/services/commands'
import { createContext, Perm, permissions } from '@pluxel/services/permissions'
import { sqlite } from '@pluxel/services/sqlite'
import { libsql } from '@pluxel/services/sqlite/libsql'
import { channel, Entrypoints, Reports, ReportStore } from './business.ts'

export default defineHostApplication(({ env }) => ({
	plugins: [
		{ plugin: Permissions, autoStart: true },
		{ plugin: ReportStore, autoStart: true },
		{ plugin: Reports, autoStart: true },
		{ plugin: Entrypoints, autoStart: true },
	],
	services: [commands(), permissions(), sqlite(libsql({ directory: env.PROBE_STORAGE! }))],
	config: { document: false },
	policy: { document: false },
	async launch({ host }) {
		const code = env.PROBE_CONTROL
			? JSON.parse(await readFile(env.PROBE_CONTROL, 'utf8'))
			: undefined
		const result = await verify(host, code)
		console.log(`PERMISSION_HOST_RESULT ${JSON.stringify(result)}`)
	},
}))

type ScriptCode = Parameters<
	ReturnType<typeof createNodeScriptOwner>['executor']['submit']
>[0]['code']

async function verify(host: PluginHost, code?: ScriptCode) {
	await using entry = createScriptScope({ ctx: host.ctx })
	await using control = code ? createNodeScriptOwner({ ctx: host.ctx }) : undefined
	async function manage(operation: 'grant' | 'revoke') {
		if (!code || !control) return manageInProcess(entry.sdk, operation)
		await control.executor.submit(
			{ runId: operation, code, input: { operation, definition: Reports.address() } },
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
	const command = (channelId: bigint, actor = session, signal?: AbortSignal, deadlineMs?: number) =>
		catalog.execute(
			'report.export',
			{ project: endpoints.projectForChannel(channelId) },
			{
				permissionContext: endpoints.contextForSession(actor, channelId, signal),
				deadlineMs,
			},
		)
	const exportFrom = async (
		request: ReturnType<typeof endpoints.fromDiscord> | ReturnType<typeof command>,
	) => {
		const result = await request
		return result.isOk() ? result.value : result.error.code
	}
	const allowed = await Promise.all([
		exportFrom(endpoints.fromDiscord(session, 7n)),
		exportFrom(command(7n)),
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
	assert.deepEqual(denied, Array(5).fill('FORBIDDEN'))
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
	const timeout = await exportFrom(command(7n, session, undefined, Date.now() - 1))
	assert.equal(cancelled, 'ABORTED')
	assert.equal(timeout, 'TIMEOUT')
	const abortedReads = store.readCount() - 3
	assert.equal(abortedReads, 0)

	await using other = await createHost({
		plugins: [],
		services: [permissions({ mode: 'allow-all' })],
		config: { document: false },
		policy: { document: false },
	})
	const foreignChannel = other.ctx.service(Perm).registerScope(channel)
	await assert.rejects(
		reports.exportDetails('A', createContext('discord:42').with(foreignChannel, 7n)),
		TypeError,
	)

	const revoked = await manage('revoke')
	assert.equal(revoked.allowed, false)
	assert.equal(revoked.policyRevision, granted.policyRevision + 1)
	assert.equal(await exportFrom(command(7n)), 'FORBIDDEN')
	await host.stopNode(Permissions.nodeAddress())
	await assert.rejects(endpoints.fromDiscord(session, 7n), { code: 'NOT_READY' })
	const unavailable = await exportFrom(command(7n))
	assert.equal(unavailable, 'DEPENDENCY')
	const unavailableReads = store.readCount() - 3
	assert.equal(unavailableReads, 0)
	return {
		allowed,
		denied,
		cancelled,
		timeout,
		unavailable,
		deniedReads,
		abortedReads,
		unavailableReads,
		granted,
		revoked,
	}
}

async function manageInProcess(
	sdk: ReturnType<typeof createScriptScope>['sdk'],
	operation: 'grant' | 'revoke',
) {
	const { instance } = await sdk.plugin(Permissions.nodeAddress()).instance()
	const definition = Reports.address()
	const owner = { kind: 'subject', subjectKey: 'discord:42' } as const
	const pattern = 'report.export-details'
	const selector = [{ key: 'discord.channel', values: ['7'] }]
	const { policyRevision } = instance.status()
	const receipt =
		operation === 'grant'
			? await instance.setGrant({
					expectedRevision: policyRevision,
					owner,
					definition,
					pattern,
					selector,
					effect: 'allow',
				})
			: await instance.revokeGrant({
					expectedRevision: policyRevision,
					owner,
					definition,
					pattern,
					selector,
				})
	assert.ok(receipt.isOk(), JSON.stringify(receipt))
	const trace = await instance.explain({
		definition,
		action: pattern,
		subjectKey: owner.subjectKey,
		scopes: [{ key: 'discord.channel', value: '7' }],
	})
	return { allowed: trace.allowed, policyRevision: trace.policyRevision }
}
