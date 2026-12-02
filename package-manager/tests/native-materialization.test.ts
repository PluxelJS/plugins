import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { Commands, commands } from '@pluxel/services/commands'
import { createContext } from '@pluxel/services/permissions'
import { createHost } from '@pluxel/host'
import { installPluginSources } from '@pluxel/host/internal'
import { newHttpBatchRpcSession, nodeHttpBatchRpcResponse, RpcStub, type RpcTarget } from 'capnweb'
import { compileCommandExports } from '@pluxel/commands/capnweb'
import { createScriptScope } from '@pluxel/agent-sdk/host'
import { PackageManagerPlugin } from '../src/index.ts'

interface PackageApi extends RpcTarget {
	packages(): PackageMethods
}
interface PackageMethods extends RpcTarget {
	prepare(input: { specs: string[] }): Promise<{ id: string }>
	confirm(input: { planId: string }): ReturnType<PackageManagerPlugin['confirmInstall']>
}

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
				{
					plugin: PackageManagerPlugin,
					autoStart: true,
					config: { rootDir, minimumReleaseAgeMinutes: 0 },
				},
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
		const members = () => {
			const { descriptors } = catalog.snapshot()
			const prepare = descriptors.find((command) => command.name === 'package.prepare')
			const confirm = descriptors.find((command) => command.name === 'package.confirm')
			if (!prepare || !confirm) throw new Error('PackageManager commands are unavailable')
			return { packages: { prepare, confirm } }
		}
		const context = { permissionContext: createContext('job:package-review') }
		const commandPublication = await compileCommandExports(members())
		using rpc = new RpcStub(
			commandPublication.openSession(
				(command, input, { signal }) => catalog.execute(command, input, { ...context, signal }),
				{ current: members },
			) as unknown as PackageApi,
		)
		using packages = await rpc.packages()
		await expect(
			packages.prepare({ specs: ['https://example.invalid/plugin.tgz'] }),
		).rejects.toMatchObject({
			commandFailure: { code: 'REJECTED', reason: 'prepare_failed' },
		})
		expect(await store.install([`${name}@1.0.0`])).toMatchObject({ ok: true })
		const first = await store.snapshot()
		expect(first.packages[0]).toMatchObject({ installedVersion: '1.0.0' })
		const entry = resolve(first.entriesDir, first.packages[0]!.entryFile!)
		const firstPublication = await readFile(entry, 'utf8')
		const plan = await packages.prepare({ specs: [`${name}@2.0.0`] })
		expect(plan).toMatchObject({
			packages: [{ name, version: '2.0.0', previousVersion: '1.0.0', changed: true }],
		})
		expect(await readFile(entry, 'utf8')).toBe(firstPublication)
		const beforeConfirmation = await store.snapshot()
		expect(beforeConfirmation.packages[0]?.installedVersion).toBe('1.0.0')
		const preparedRequests = requests
		expect(await packages.confirm({ planId: plan.id })).toMatchObject({
			ok: true,
			succeeded: [name],
			failed: [],
		})
		expect(await packages.confirm({ planId: plan.id })).toMatchObject({
			ok: false,
			succeeded: [],
			failed: [{ code: 'INVALID_PLAN' }],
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
		const rollback = await packages.prepare({ specs: [`${name}@1.0.0`] })
		const dropped = createServer((req, res) => {
			const target = commandPublication.openSession(
				async (command, input, { signal }) => {
					const outcome = await catalog.execute(command, input, { ...context, signal })
					res.destroy()
					return outcome
				},
				{ current: members },
			)
			void nodeHttpBatchRpcResponse(req, res, target)
		})
		try {
			await new Promise<void>((ready) => dropped.listen(0, '127.0.0.1', ready))
			using client = newHttpBatchRpcSession<PackageApi>(
				'http://127.0.0.1:' + (dropped.address() as AddressInfo).port,
			)
			using remote = client.packages()
			await expect(remote.confirm({ planId: rollback.id })).rejects.toThrow(/fetch failed/i)
		} finally {
			dropped.closeAllConnections()
			await new Promise<void>((done) => dropped.close(() => done()))
		}
		const recovered = await store.snapshot()
		expect(recovered.packages[0]?.installedVersion).toBe('1.0.0')
		expect(await packages.confirm({ planId: rollback.id })).toMatchObject({
			ok: false,
			succeeded: [],
			failed: [{ code: 'INVALID_PLAN' }],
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
