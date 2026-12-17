import { execFile } from 'node:child_process'
import { mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { compileScript } from '@pluxel/rolldown/scripts'
import { createDiskFixture } from '@pluxel/test/fixtures'
import { expect, it } from 'vitest'

const run = promisify(execFile)
const repository = fileURLToPath(new URL('../../../', import.meta.url))

it('uses the same permission decisions in native modules and a relocated standalone application', async () => {
	const sourceFiles = ['app.ts', 'business.ts', 'commands.ts', 'permissions.ts', 'manage.ts']
	const contents = await Promise.all(
		sourceFiles.map(
			async (name) =>
				[
					name,
					await readFile(
						new URL(
							`./fixtures/permission-host/${name === 'manage.ts' ? 'manage.ts.txt' : name}`,
							import.meta.url,
						),
						'utf8',
					),
				] as const,
		),
	)
	await using fixture = await createDiskFixture({
		...Object.fromEntries(contents),
		'package.json': JSON.stringify({ name: 'permission-host-fixture', type: 'module' }),
		'tsconfig.json': JSON.stringify({
			compilerOptions: {
				target: 'ES2024',
				module: 'NodeNext',
				strict: true,
				skipLibCheck: true,
				verbatimModuleSyntax: true,
			},
		}),
		'build.mjs': `import { build } from ${JSON.stringify(import.meta.resolve('vite-plus/pack'))}
import { pluxelApplication } from '@pluxel/rolldown'
for (const delivery of ['modules', 'standalone']) {
	await build({ entry: 'app.ts', outDir: delivery, config: false,
		plugins: [pluxelApplication({ delivery, variant: 'headless' })] })
}`,
		'native.mjs': `import { runHostApplication } from '@pluxel/host'
import { serviceSharedPackages } from '@pluxel/services/sources'
await using host = await runHostApplication('native/app.mjs', {
	startup: { root: process.cwd(), mode: 'production', bindings: {},
		env: { PROBE_STORAGE: process.env.PROBE_STORAGE, PROBE_CONTROL: process.env.PROBE_CONTROL } },
	sharedPackages: serviceSharedPackages,
})`,
	})
	const modules = join(fixture.path, 'node_modules')
	for (const name of [
		'agent-sdk',
		'commands',
		'context',
		'core',
		'host',
		'rolldown',
		'workbench',
	]) {
		await mkdir(join(modules, '@pluxel'), { recursive: true })
		await symlink(join(repository, 'packages', name), join(modules, '@pluxel', name), 'dir')
	}
	// The official plugin's peer resolves to a different physical copy without application pinning.
	for (const [name, path] of [
		['services', 'packages/services'],
		['plugin-permissions', 'plugins/permissions'],
	] as const) {
		const source = join(repository, path)
		const installed = join(modules, '@pluxel', name)
		const archive = join(fixture.path, `${name}.tgz`)
		await run('pnpm', ['pack', '--out', archive], { cwd: source })
		await mkdir(installed)
		await run('tar', ['-xzf', archive, '--strip-components=1', '-C', installed])
		await symlink(join(source, 'node_modules'), join(installed, 'node_modules'), 'dir')
	}
	await mkdir(join(modules, '@sinclair'), { recursive: true })
	await symlink(
		join(repository, 'packages/commands/node_modules/@sinclair/typebox'),
		join(modules, '@sinclair/typebox'),
		'dir',
	)

	const artifact = await compileScript({ file: join(fixture.path, 'manage.ts') })
	const script = join(fixture.path, 'policy-script.json')
	await writeFile(script, JSON.stringify(artifact))
	const child = { cwd: fixture.path, timeout: 90_000, maxBuffer: 5 * 1024 * 1024 }
	await run(process.execPath, ['build.mjs'], child)
	await rename(join(fixture.path, 'modules'), join(fixture.path, 'native'))
	await using isolated = await createDiskFixture({})
	const release = join(isolated.path, 'release')
	await rename(join(fixture.path, 'standalone'), release)
	for (const file of sourceFiles) await rm(join(fixture.path, file))

	async function exercise(delivery: 'native' | 'standalone') {
		const env = {
			...process.env,
			PROBE_CONTROL: script,
			PROBE_STORAGE: join(isolated.path, `${delivery}-sqlite`),
		}
		const output =
			delivery === 'native'
				? await run(process.execPath, ['native.mjs'], { ...child, env })
				: await run(
						process.execPath,
						[
							'--input-type=module',
							'-e',
							'const app = await import("./app.mjs"); await app.stop()',
						],
						{ ...child, cwd: release, env },
					)
		const line = output.stdout.split('\n').find((row) => row.startsWith('PERMISSION_HOST_RESULT '))
		expect(line).toBeDefined()
		return JSON.parse(line!.slice('PERMISSION_HOST_RESULT '.length))
	}
	const native = await exercise('native')
	const standalone = await exercise('standalone')
	expect(standalone).toEqual(native)
	expect(native).toEqual({
		allowed: Array.from({ length: 3 }, () => ['sensitive report line']),
		denied: Array(5).fill('ForbiddenError'),
		cancelled: 'AbortedError',
		timeout: 'TimeoutError',
		unavailable: 'DependencyError',
		missingProject: 'absent',
		deniedReads: 0,
		abortedReads: 0,
		unavailableReads: 0,
		granted: { allowed: true, policyRevision: 1 },
		revoked: { allowed: false, policyRevision: 2 },
	})
}, 150_000)
