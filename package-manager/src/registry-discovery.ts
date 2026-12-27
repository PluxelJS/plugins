import { createRequire } from 'node:module'
import { realpath, stat } from 'node:fs/promises'
import { relative, resolve, isAbsolute, sep } from 'node:path'
import { resolveExports, type PathConditions } from 'resolve-pkg-maps'
import { isValid, isValidRange, satisfies } from 'verkit'
import { readPackageSourceDefinitions, type PluginSourceDefinition } from '@pluxel/host/sources'
import { isCompatibleWithHostTarget, parsePluginTargets } from '@pluxel/core/plugin-targets'
import { manifestAt } from './local-package.ts'
import { isPackageName, record } from './package-document.ts'
import type { ResolvedConfig } from './pnpm-engine.ts'
import type { PackageRegistryCandidate, PackageRegistryInspection } from './contracts.ts'

const coreVersion: string = createRequire(import.meta.url)('@pluxel/core/package.json').version

export function configuredRegistry(config: ResolvedConfig, query: string) {
	const scope = /^(@[a-z0-9._~-]+)(?:\/|\s|$)/.exec(query)?.[1]
	const selected =
		config.registries.find((reg) => reg.name === scope) ??
		config.registries.find((reg) => reg.name === 'default')
	if (!selected) throw new Error('No default npm registry is configured.')
	const url = new URL(selected.url)
	if (
		!['https:', 'http:'].includes(url.protocol) ||
		url.username ||
		url.password ||
		url.search ||
		url.hash
	)
		throw new Error('Configure the registry URL and credentials separately in pnpm.')
	return { url: url.href.replace(/\/$/, ''), auth: selected.authHeader, scope }
}

export async function searchRegistry(
	config: ResolvedConfig,
	query: string,
	includeAll: boolean,
	lifetime: AbortSignal,
) {
	if (typeof query !== 'string' || !query.trim() || query.length > 214)
		throw new Error('Enter a package name or keywords (up to 214 characters).')
	if (typeof includeAll !== 'boolean') throw new TypeError('Select a registry search mode.')
	const text = query.trim()
	const registry = configuredRegistry(config, text)
	const { scope } = registry
	// npm ranks an exact conventional plugin name ahead of generic high-download packages.
	const terms =
		includeAll || scope || /pluxel/i.test(text)
			? text
			: 'pluxel-plugin-' + text.replaceAll(/\s+/g, '-')
	const url = new URL(registry.url + '/-/v1/search')
	url.search = new URLSearchParams({ text: terms, size: '20' }).toString()
	const response = await fetch(url, {
		signal: AbortSignal.any([lifetime, AbortSignal.timeout(12_000)]),
		headers: {
			accept: 'application/json',
			...(registry.auth && { authorization: registry.auth }),
		},
	})
	if (response.status !== 200) {
		await response.body?.cancel()
		throw new Error(
			'Registry search returned HTTP ' +
				response.status +
				'. You can still check an exact package name.',
		)
	}
	const data = await readBoundedJson(response, 1_048_576)
	if (!record(data) || !Array.isArray(data.objects))
		throw new Error('Registry returned an invalid search response.')
	const packages: PackageRegistryCandidate[] = []
	for (const row of data.objects.slice(0, 20)) {
		const pkg = record(row) ? row.package : null
		if (
			!record(pkg) ||
			!isPackageName(pkg.name) ||
			typeof pkg.version !== 'string' ||
			!isValid(pkg.version)
		)
			continue
		if (
			!includeAll &&
			pkg.name !== text &&
			!(scope && pkg.name.startsWith(scope + '/')) &&
			!pkg.name.includes('pluxel') &&
			!(
				Array.isArray(pkg.keywords) &&
				pkg.keywords.some((word) => typeof word === 'string' && /pluxel/i.test(word))
			) &&
			!(typeof pkg.description === 'string' && /\bpluxel\b/i.test(pkg.description))
		)
			continue
		packages.push({
			name: pkg.name,
			version: pkg.version,
			description: typeof pkg.description === 'string' ? pkg.description.slice(0, 500) : null,
		})
	}
	return { registry: registry.url, packages }
}

async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
	const reader = response.body?.getReader()
	if (!reader) throw new Error('Registry returned an empty search response.')
	const chunks: Uint8Array[] = []
	let size = 0
	try {
		for (;;) {
			const chunk = await reader.read()
			if (chunk.done) break
			size += chunk.value.length
			if (size > maxBytes) {
				await reader.cancel()
				throw new Error('Registry search response exceeded size limit.')
			}
			chunks.push(chunk.value)
		}
	} finally {
		reader.releaseLock()
	}
	return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)))
}

function relativeFile(path: unknown): path is string {
	return (
		typeof path === 'string' &&
		path.startsWith('./') &&
		!path.includes('\0') &&
		!/[\\%?#]/.test(path) &&
		path
			.slice(2)
			.split('/')
			.every((part) => part && part !== '.' && part !== '..' && part !== 'node_modules')
	)
}

/** Registry metadata is advisory. Apply these same checks to the bytes pnpm actually materializes. */
export function inspectPluginManifest(
	manifest: Record<string, unknown>,
): PackageRegistryInspection['check'] {
	let targets: ReturnType<typeof parsePluginTargets>
	try {
		targets = parsePluginTargets(record(manifest.pluxel) ? manifest.pluxel.targets : undefined)
	} catch (error) {
		return { ok: false, reason: (error as Error).message }
	}
	if (!isCompatibleWithHostTarget(targets, 'node'))
		return {
			ok: false,
			reason: `Managed installation requires the node target. The package declares pluxel.targets ${JSON.stringify(targets)}.`,
		}
	const peer = record(manifest.peerDependencies)
		? manifest.peerDependencies['@pluxel/core']
		: undefined
	if (typeof peer !== 'string' || !peer.trim() || !isValidRange(peer))
		return {
			ok: false,
			reason: 'The package must declare a published @pluxel/core peer version range.',
		}
	if (!satisfies(coreVersion, peer))
		return {
			ok: false,
			reason: 'Requires @pluxel/core ' + peer + '. This application provides ' + coreVersion + '.',
		}
	let entry: string | undefined
	try {
		entry = resolveExports(manifest.exports as PathConditions, '', [
			'import',
			'node',
			'node-addons',
			'module-sync',
		])[0]
	} catch {
		// Packages exposing only subpaths cannot be imported by the managed root wrapper.
	}
	if (!relativeFile(entry) || !/\.(?:cjs|mjs|js)$/.test(entry))
		return { ok: false, reason: 'A published JavaScript export at the package root is required.' }
	return { ok: true, coreRange: peer, coreVersion, entry }
}

/** Read the concrete definitions declared for the entry the managed wrapper imports. */
export async function checkInstalledPlugin(
	root: string,
	name: string,
): Promise<readonly PluginSourceDefinition[] | undefined> {
	const manifest = await manifestAt(root)
	if (manifest.name !== name) throw new Error('Installed package name differs from ' + name + '.')
	const check = inspectPluginManifest(manifest)
	if (check.ok === false) throw new Error(check.reason)
	const actual = await realpath(resolve(root, check.entry)).catch((): null => null)
	const rel = actual && relative(root, actual)
	if (!actual || !rel || rel.split(sep)[0] === '..' || isAbsolute(rel))
		throw new Error('Missing published package file: ' + check.entry)
	const file = await stat(actual)
	if (!file.isFile()) throw new Error('Missing published package file: ' + check.entry)
	const definitions = await readPackageSourceDefinitions(root, manifest)
	if (definitions?.length === 0)
		throw new Error('The published control manifest declares no plugin at this package root.')
	return definitions
}
