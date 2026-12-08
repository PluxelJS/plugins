import { expect, test } from 'vitest'
import { benchmarkOptions, reportBenchmark } from './measure'
import { createPublicFixture } from './public-fixture'

test(
	'consumer permission checks through the Host and SQLite provider',
	{ timeout: 60_000 },
	async ({ bench }) => {
		expect(import.meta.resolve('@pluxel/core')).toMatch(/\/dist\//)
		expect(import.meta.resolve('@pluxel/plugin-permissions')).toMatch(/\/dist\//)
		const fixture = await createPublicFixture()
		try {
			const { actions, staticAction } = fixture
			const view = await fixture.access()
			const crossView = await fixture.crossAccess()
			const expected = Array<boolean>(16).fill(true)
			expect(view.checkMany(actions)).toEqual(expected)
			expect(crossView.can(staticAction)).toBe(true)
			expect(await fixture.can()).toBe(true)
			expect(await fixture.canCross()).toBe(true)
			expect(await fixture.canFresh()).toBe(true)
			expect(await fixture.canFreshStatic()).toBe(true)
			expect(await fixture.canFresh(new AbortController().signal)).toBe(true)
			let decision = false
			let bound = view
			let batch: readonly boolean[] = []
			const cases = [
				bench('consumer/can', async () => {
					decision = await fixture.can()
				}),
				bench('consumer/cross-plugin can', async () => {
					decision = await fixture.canCross()
				}),
				bench('consumer/new context + can', async () => {
					decision = await fixture.canFresh(new AbortController().signal)
				}),
				bench('consumer/new context without caller signal + can', async () => {
					decision = await fixture.canFresh()
				}),
				bench('consumer/new static-scope context without caller signal + can', async () => {
					decision = await fixture.canFreshStatic()
				}),
				bench('consumer/access', async () => {
					bound = await fixture.access()
				}),
				bench('consumer/access + checkMany(16)', async () => {
					const current = await fixture.access()
					batch = current.checkMany(actions)
				}),
				bench('consumer/bound checkMany(16)', () => {
					batch = view.checkMany(actions)
				}),
			] as const
			const results = await bench.compare(...cases, benchmarkOptions)
			for (const entry of cases) reportBenchmark(results.get(entry.name))
			expect(decision).toBe(true)
			expect(bound.can(actions[0]!)).toBe(true)
			expect(batch).toEqual(expected)
			const repeats = 64
			let allowed = 0
			const single = await bench('consumer/bound can', () => {
				let count = 0
				for (let i = 0; i < repeats; i++) if (view.can(actions[0]!)) count++
				allowed = count
			}).run(benchmarkOptions)
			reportBenchmark(single, repeats)
			expect(allowed).toBe(repeats)

			const crossSingle = await bench('consumer/bound cross-plugin can', () => {
				let count = 0
				for (let i = 0; i < repeats; i++) if (crossView.can(staticAction)) count++
				allowed = count
			}).run(benchmarkOptions)
			reportBenchmark(crossSingle, repeats)
			expect(allowed).toBe(repeats)

			// SQLite and the catalog stay open. Every sample and warmup iteration uses a new subject.
			const cold = await bench('consumer/new subject + can (SQLite)', async () => {
				decision = await fixture.coldCan()
			}).run(benchmarkOptions)
			reportBenchmark(cold)
			expect(decision).toBe(true)
		} finally {
			await fixture.close()
		}
	},
)
