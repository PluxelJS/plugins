import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { Commands, commands, createCommandGateway, defineCommandApi } from '@pluxel/commands/pluxel'
import { plugin, createHost } from '@pluxel/host'
import { installPluginSources } from '@pluxel/host/internal'
import { newHttpBatchRpcResponse, newHttpBatchRpcSession, RpcStub } from 'capnweb'
import {
	createCommandClient,
	openCapnwebSession,
	type CommandGatewayRpc,
} from '@pluxel/commands/capnweb'
import { createScriptScope } from '@pluxel/agent-sdk/host'
import { PackageManagerPlugin } from '../src/index.ts'
import { packageManagerCommands } from '../src/commands.ts'

const appApi = defineCommandApi({
	packages: { prepare: packageManagerCommands.prepare, confirm: packageManagerCommands.confirm },
})

it('materializes successive in-memory manifests and preserves publication on native resolution failure', async () => {
	const root = await mkdtemp(resolve(tmpdir(), 'pluxel-native-materialize-'))
	const name = 'pluxel-native-contract-fixture'
	const archives = new Map<string, Buffer>()
	let requests = 0
	const registry = createServer((request, response) => {
		requests += 1
		const path = request.url?.split('?')[0] ?? ''
		const archiveVersion = /^\/archive\/(.+)\.tgz$/u.exec(path)?.[1]
		if (archiveVersion && archives.has(archiveVersion)) {
			response
				.writeHead(200, { 'content-type': 'application/octet-stream' })
				.end(archives.get(archiveVersion))
			return
		}
		if (path !== `/${name}`) {
			response.writeHead(404).end()
			return
		}
		response.setHeader('content-type', 'application/json')
		response.end(
			JSON.stringify({
				name,
				'dist-tags': { latest: '2.0.0' },
				versions: Object.fromEntries(
					[...archives].map(([version, archive]) => [
						version,
						{
							name,
							version,
							dist: {
								tarball: `http://${request.headers.host}/archive/${version}.tgz`,
								integrity: `sha512-${createHash('sha512').update(archive).digest('base64')}`,
								shasum: createHash('sha1').update(archive).digest('hex'),
							},
						},
					]),
				),
			}),
		)
	})
	try {
		await Promise.all(
			['1.0.0', '2.0.0'].map(async (version) => {
				const directory = resolve(root, version)
				await mkdir(resolve(directory, 'package'), { recursive: true })
				await writeFile(
					resolve(directory, 'package/package.json'),
					JSON.stringify({
						name,
						version,
						peerDependencies: { '@pluxel/core': '*' },
						exports: './index.js',
					}),
				)
				await writeFile(
					resolve(directory, 'package/index.js'),
					`module.exports = ${JSON.stringify(version)}\n`,
				)
				await promisify(execFile)('tar', [
					'-czf',
					resolve(directory, 'package.tgz'),
					'-C',
					directory,
					'package',
				])
				archives.set(version, await readFile(resolve(directory, 'package.tgz')))
			}),
		)
		await new Promise<void>((ready) => registry.listen(0, '127.0.0.1', ready))
		const port = (registry.address() as { port: number }).port
		const rootDir = resolve(root, 'managed')
		await mkdir(rootDir)
		await writeFile(
			resolve(rootDir, '.npmrc'),
			`registry=http://127.0.0.1:${port}/\nstore-dir=${resolve(root, 'store')}\ncache-dir=${resolve(root, 'cache')}\nfetch-retries=0\n`,
		)
		await using host = await createHost({
			plugins: [
				plugin(PackageManagerPlugin, {
					autoStart: true,
					config: { rootDir, minimumReleaseAgeMinutes: 0 },
				}),
			],
			services: [commands()],
			document: false,
		})
		installPluginSources(host.ctx, {
			root,
			updates: 'next-start',
			sources: [{ directory: resolve(rootDir, 'entries'), include: ['*.mjs'] }],
		})
		await host.start()
		await using scope = createScriptScope({ ctx: host.ctx })
		const { instance: store } = await scope.sdk
			.plugin(PackageManagerPlugin.nodeAddress())
			.instance()
		const catalog = scope.sdk.ctx.service(Commands)
		const gateway = await createCommandGateway(appApi)
		using rpc = createCommandClient<typeof appApi>(
			new RpcStub(openCapnwebSession(gateway, catalog)),
		)
		await expect(
			rpc.invoke('packages.prepare', { specs: ['https://example.invalid/plugin.tgz'] }),
		).rejects.toMatchObject({
			commandFailure: { _tag: 'CommandRejectedError', reason: 'prepare_failed' },
		})
		expect(await store.install([`${name}@1.0.0`])).toMatchObject({ ok: true })
		const first = await store.snapshot()
		expect(first.packages[0]).toMatchObject({ installedVersion: '1.0.0' })
		const entry = resolve(first.entriesDir, first.packages[0]!.entryFile!)
		const firstPublication = await readFile(entry, 'utf8')
		const plan = await rpc.invoke('packages.prepare', { specs: [`${name}@2.0.0`] })
		expect(plan).toMatchObject({
			packages: [{ name, version: '2.0.0', previousVersion: '1.0.0', changed: true }],
		})
		expect(await readFile(entry, 'utf8')).toBe(firstPublication)
		const beforeConfirmation = await store.snapshot()
		expect(beforeConfirmation.packages[0]?.installedVersion).toBe('1.0.0')
		const preparedRequests = requests
		expect(await rpc.invoke('packages.confirm', { planId: plan.id })).toMatchObject({
			ok: true,
			succeeded: [name],
			failed: [],
		})
		expect(await rpc.invoke('packages.confirm', { planId: plan.id })).toMatchObject({
			ok: false,
			succeeded: [],
			failed: [{ code: 'invalid_plan' }],
		})
		expect(requests).toBe(preparedRequests)
		const second = await store.snapshot()
		expect(second.packages[0]).toMatchObject({ installedVersion: '2.0.0' })
		const manifest = await readFile(resolve(rootDir, 'published-installation.json'), 'utf8')
		const publication = await readFile(entry, 'utf8')
		expect(publication).not.toBe(firstPublication)
		expect(await store.install([`${name}@3.0.0`])).toMatchObject({ ok: false })
		expect(await readFile(resolve(rootDir, 'published-installation.json'), 'utf8')).toBe(manifest)
		expect(await readFile(entry, 'utf8')).toBe(publication)
		// Lose the HTTP reply after the Host has accepted and committed this confirmation.
		const rollback = await rpc.invoke('packages.prepare', { specs: [`${name}@1.0.0`] })
		const dropped = createServer(async (req, res) => {
			const body = Buffer.concat(await Array.fromAsync(req)).toString('utf8')
			using target = openCapnwebSession(gateway, catalog)
			await newHttpBatchRpcResponse(
				new Request('http://localhost', { method: 'POST', body }),
				target,
			)
			res.destroy()
		})
		try {
			await new Promise<void>((ready) => dropped.listen(0, '127.0.0.1', ready))
			using stub = newHttpBatchRpcSession<CommandGatewayRpc>(
				'http://127.0.0.1:' + (dropped.address() as AddressInfo).port,
			)
			const remote = createCommandClient<typeof appApi>(stub)
			await expect(remote.invoke('packages.confirm', { planId: rollback.id })).rejects.toThrow(
				/fetch failed/i,
			)
		} finally {
			dropped.closeAllConnections()
			await new Promise<void>((done) => dropped.close(() => done()))
		}
		const recovered = await store.snapshot()
		expect(recovered.packages[0]?.installedVersion).toBe('1.0.0')
		expect(await rpc.invoke('packages.confirm', { planId: rollback.id })).toMatchObject({
			ok: false,
			succeeded: [],
			failed: [{ code: 'invalid_plan' }],
		})
		expect(await store.remove([name])).toMatchObject({ ok: true })
		const removed = await store.snapshot()
		expect(removed.packages).toEqual([])
		await expect(readFile(entry)).rejects.toMatchObject({ code: 'ENOENT' })
	} finally {
		registry.closeAllConnections()
		await new Promise<void>((closed) => registry.close(() => closed()))
		await rm(root, { recursive: true, force: true })
	}
}, 30_000)
