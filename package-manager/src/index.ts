import { assertWorkbenchPortableValue, type Workbench } from '@pluxel/workbench'
import {
	CommandRejectedError,
	Commands,
	defineCommandSpec,
	definePluginCommands,
} from '@pluxel/commands/pluxel'
import { resolve } from 'node:path'
import { Result } from '@pluxel/core/better-result'
import { Type } from '@pluxel/commands/typebox'
import { BasePlugin, Plugin, defineServiceRef } from '@pluxel/core'
import { CONFIG_SCHEMA } from '@pluxel/core/toolchain'
import * as f from 'valibot-form'
import * as v from 'valibot'
import { RpcTarget } from 'capnweb'
import { readPluginSourceImpact, requirePluginSource } from '@pluxel/host/sources'
import {
	packageMutationLimit,
	type PackageManagerWorkbenchApi,
	type LocalPackageLocation,
	type PackageManagerSnapshot,
	type PackageInstallConfirmationResult,
	type PackageMutationResult,
	type PackagePreparationResult,
	type MarketInstallRequest,
	type MarketCatalogFilters,
	type MarketPackageLookup,
	type MarketPackageQuery,
	type MarketReleaseLookup,
	type MarketReleaseQuery,
} from './contracts.ts'
import { loadPnpmEngine } from './pnpm-engine.ts'
import { defaultNpmMirrors, registrySchema } from './market.ts'
import { installPlan, mutationReceipt, confirmationReceipt } from './command-contracts.ts'
import { ManagedPackageStore } from './store.ts'
import { PackageManagerWorkbench } from './workbench.ts'

const WorkbenchRef = defineServiceRef<Workbench>()
export const PackageManagerConfig = v.object({
	markets: v.pipe(
		v.optional(
			v.array(
				v.object({
					id: v.pipe(v.string(), v.regex(/^[a-zA-Z0-9_-]{1,64}$/)),
					url: v.pipe(
						v.string(),
						v.url(),
						v.check((input) => {
							try {
								const url = new URL(input)
								return (
									['http:', 'https:'].includes(url.protocol) &&
									!url.username &&
									!url.password &&
									!url.search &&
									!url.hash
								)
							} catch {
								return false
							}
						}, 'Expected an HTTP(S) base URL without credentials, query or fragment'),
					),
				}),
			),
			[],
		),
		v.check(
			(markets) => new Set(markets.map(({ id }) => id)).size === markets.length,
			'Market ids must be unique',
		),
		f.formMeta({
			title: 'Plugin markets',
			description: 'Optional HTTP package catalogs. Direct installation works without a market.',
		}),
	),
	npmMirrors: v.pipe(
		v.optional(v.array(registrySchema), () => [...defaultNpmMirrors]),
		f.formMeta({
			title: 'Public npm mirrors',
			description:
				'Accept these pnpm registry URLs for checked public npm releases. Configure the active download registry in pnpm.',
		}),
	),
	rootDir: v.pipe(
		v.optional(v.string(), '.pluxel/managed-plugins'),
		f.formMeta({
			title: 'Managed package root',
			description: 'Dedicated pnpm project used to materialize dynamically loaded plugin packages.',
		}),
	),
	ignoreScripts: v.pipe(
		v.optional(v.boolean(), true),
		f.formMeta({
			title: 'Ignore dependency scripts',
			description: 'Safe by default. Disable only together with an explicit build allow-list.',
		}),
	),
	allowBuilds: v.pipe(
		v.optional(v.array(v.string()), []),
		f.formMeta({
			title: 'Allowed build packages',
			description: 'Exact package names allowed to execute dependency build scripts.',
		}),
	),
	minimumReleaseAgeMinutes: v.pipe(
		v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)), 1_440),
		f.formMeta({
			title: 'Minimum release age',
			description: 'Reject package releases newer than this many minutes.',
		}),
	),
})

export type PackageManagerPluginConfig = v.InferOutput<typeof PackageManagerConfig>

const mutationInput = Type.Object({
	specs: Type.Array(Type.String({ minLength: 1, maxLength: 512 }), {
		minItems: 1,
		maxItems: packageMutationLimit,
	}),
})

export class PackageManagerStoppedError extends Error {
	override readonly name = 'PackageManagerStoppedError'
	readonly code = 'package_manager_stopped'

	constructor() {
		super('PackageManagerPlugin is not running')
	}
}

@Plugin({ displayName: 'Package Manager', startTimeoutMs: 120_000 })
export class PackageManagerPlugin extends BasePlugin {
	declare static readonly [CONFIG_SCHEMA]: typeof PackageManagerConfig
	private readonly config = this.configs.use(PackageManagerConfig)
	private store?: ManagedPackageStore

	override async init(signal: AbortSignal): Promise<void> {
		const rootDir = resolve(process.cwd(), this.config.rootDir)
		const source = requirePluginSource(this.ctx, {
			directory: resolve(rootDir, 'entries'),
			include: ['*.mjs'],
		})
		const store = new ManagedPackageStore(await loadPnpmEngine(), {
			rootDir,
			ignoreScripts: this.config.ignoreScripts,
			allowBuilds: this.config.allowBuilds,
			minimumReleaseAgeMinutes: this.config.minimumReleaseAgeMinutes,
			markets: this.config.markets,
			npmMirrors: this.config.npmMirrors,
			sourceUpdates: source.updates,
			readHostImpact: (packages) => readPluginSourceImpact(this.ctx, packages),
			signal,
		})
		this.ctx.effects.defer(() => store.close())
		await store.initialize()
		this.store = store
		this.ctx.effects.defer(() => {
			if (this.store === store) this.store = undefined
		})

		this.ctx.service(Commands).register(packageManagerCommands, {
			prepare: ({ specs }) => this.prepareCommand(specs),
			confirm: async ({ planId }) => Result.ok(await store.confirmInstall(planId)),
			install: async ({ specs }) => Result.ok(await store.install(specs)),
			remove: async ({ specs }) => Result.ok(await store.remove(specs)),
		})
		const open = () => new PackageManagerTarget(store)
		this.ctx.service(WorkbenchRef)?.publish(PackageManagerWorkbench, {
			marketplace: open,
			manager: open,
		})
	}

	snapshot(): Promise<PackageManagerSnapshot> {
		return this.requireStore().snapshot()
	}

	install(specs: readonly string[]): Promise<PackageMutationResult> {
		return this.requireStore().install(specs)
	}

	prepareInstall(specs: readonly string[]): Promise<PackagePreparationResult> {
		return this.requireStore().prepareInstall(specs)
	}

	confirmInstall(planId: string): Promise<PackageInstallConfirmationResult> {
		return this.requireStore().confirmInstall(planId)
	}

	listMarketPackages(marketId: string, query?: MarketPackageQuery) {
		return this.requireStore().listMarketPackages(marketId, query)
	}

	getMarketPackage(input: MarketPackageLookup) {
		return this.requireStore().getMarketPackage(input)
	}

	getMarketRelease(input: MarketReleaseLookup) {
		return this.requireStore().getMarketRelease(input)
	}

	listMarketReleases(marketId: string, name: string, query?: MarketReleaseQuery) {
		return this.requireStore().listMarketReleases(marketId, name, query)
	}

	/** Prepares one dependency graph for the exact releases selected across configured markets.
	 * Confirm the returned plan ID to publish its entries. */
	prepareMarketInstall(
		requests: readonly MarketInstallRequest[],
	): Promise<PackagePreparationResult> {
		return this.requireStore().prepareMarketInstall(requests)
	}

	remove(names: readonly string[], expectedRevision?: number): Promise<PackageMutationResult> {
		return this.requireStore().remove(names, expectedRevision)
	}

	private async prepareCommand(specs: readonly string[]) {
		const prepared = await this.prepareInstall(specs)
		if (prepared.ok === false)
			return Result.err(
				new CommandRejectedError({
					reason: 'prepare_failed',
					message: prepared.failed.map(({ input, message }) => input + ': ' + message).join('\n'),
				}),
			)
		return Result.ok(prepared.plan)
	}

	private requireStore(): ManagedPackageStore {
		if (!this.store) throw new PackageManagerStoppedError()
		return this.store
	}
}

export const packageManagerCommands = definePluginCommands(PackageManagerPlugin, {
	prepare: defineCommandSpec({
		description:
			'Review exact plugin packages, affected Host nodes and their direct consumers before publishing.',
		input: mutationInput,
		output: installPlan,
	}),
	confirm: defineCommandSpec({
		description: 'Recheck the reviewed Host state and publish the prepared source entries.',
		input: Type.Object({ planId: Type.String({ minLength: 1, maxLength: 64 }) }),
		output: confirmationReceipt,
	}),
	install: defineCommandSpec({
		description: 'Install plugin packages into the managed dynamic source project.',
		input: mutationInput,
		output: mutationReceipt,
	}),
	remove: defineCommandSpec({
		description: 'Remove plugin packages from the managed dynamic source project.',
		input: mutationInput,
		output: mutationReceipt,
	}),
})

class PackageManagerTarget extends RpcTarget implements PackageManagerWorkbenchApi {
	constructor(private readonly store: ManagedPackageStore) {
		super()
	}

	async searchRegistryDto(query: string, includeAll: boolean) {
		const result = await this.store.searchRegistry(query, includeAll)
		assertWorkbenchPortableValue(result)
		return result
	}

	async inspectRegistryDto(spec: string) {
		const result = await this.store.inspectRegistry(spec)
		assertWorkbenchPortableValue(result)
		return result
	}

	async localPackageDto(location: LocalPackageLocation) {
		const result = await this.store.localPackage(location)
		assertWorkbenchPortableValue(result)
		return result
	}

	async snapshotDto(): Promise<PackageManagerSnapshot> {
		const result = await this.store.snapshot()
		assertWorkbenchPortableValue(result)
		return result
	}

	async installDto(specs: readonly string[]): Promise<PackageMutationResult> {
		const result = await this.store.install(specs)
		assertWorkbenchPortableValue(result)
		return result
	}

	async prepareInstallDto(specs: readonly string[]) {
		const result = await this.store.prepareInstall(specs)
		assertWorkbenchPortableValue(result)
		return result
	}

	async confirmInstallDto(planId: string) {
		const result = await this.store.confirmInstall(planId)
		assertWorkbenchPortableValue(result)
		return result
	}

	async listMarketPackagesDto(marketId: string, query?: MarketPackageQuery) {
		const result = await this.store.listMarketPackages(marketId, query)
		assertWorkbenchPortableValue(result)
		return result
	}

	async marketFacetsDto(marketId: string, filters?: MarketCatalogFilters) {
		const result = await this.store.marketFacets(marketId, filters)
		assertWorkbenchPortableValue(result)
		return result
	}

	async getMarketPackageDto(input: MarketPackageLookup) {
		const result = await this.store.getMarketPackage(input)
		assertWorkbenchPortableValue(result)
		return result
	}

	async getMarketReleaseDto(input: MarketReleaseLookup) {
		const result = await this.store.getMarketRelease(input)
		assertWorkbenchPortableValue(result)
		return result
	}

	async listMarketReleasesDto(marketId: string, name: string, query?: MarketReleaseQuery) {
		const result = await this.store.listMarketReleases(marketId, name, query)
		assertWorkbenchPortableValue(result)
		return result
	}

	async prepareMarketInstallDto(requests: readonly MarketInstallRequest[]) {
		const result = await this.store.prepareMarketInstall(requests)
		assertWorkbenchPortableValue(result)
		return result
	}

	async removeDto(
		names: readonly string[],
		expectedRevision: number,
	): Promise<PackageMutationResult> {
		if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
			throw new TypeError('Package removal requires the reviewed installation revision')
		const result = await this.store.remove(names, expectedRevision)
		assertWorkbenchPortableValue(result)
		return result
	}
}

export type {
	ManagedPackage,
	PackageManagerSnapshot,
	PackageInstallConfirmationResult,
	PackageMutationFailure,
	PackageMutationResult,
	PackageMarket,
	PackageInstallPlan,
	PackageHostImpact,
	PackagePreparationResult,
	MarketInstallRequest,
	MarketCatalogFilters,
	MarketCatalogFacets,
	MarketPackageLookup,
	MarketPackageQuery,
	MarketPackageSummary,
	MarketPackagePage,
	MarketPackageDetail,
	MarketRelease,
	MarketReleaseLookup,
	MarketReleasePage,
	MarketReleaseQuery,
	MarketReadResult,
} from './contracts.ts'
