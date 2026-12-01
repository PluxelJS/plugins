import { expect, test } from 'vitest'
import { benchmarkOptions, reportBenchmark } from './measure'
import { createPublicFixture } from './public-fixture'

test('manager checks by catalog address', { timeout: 60_000 }, async ({ bench }) => {
	const fixture = await createPublicFixture()
	try {
		const { addresses } = fixture
		const view = await fixture.addressAccess()
		const expected = Array<boolean>(16).fill(true)
		expect(view.checkMany(addresses)).toEqual(expected)
		expect(await fixture.addressCan()).toBe(true)
		expect(await fixture.addressCanDto()).toBe(true)
		let decision = false
		let batch: readonly boolean[] = []
		const cases = [
			bench('address/can', async () => {
				decision = await fixture.addressCan()
			}),
			bench('address/DTO + can', async () => {
				decision = await fixture.addressCanDto()
			}),
			bench('address/access + checkMany(16)', async () => {
				const current = await fixture.addressAccess()
				batch = current.checkMany(addresses)
			}),
			bench('address/bound checkMany(16)', () => {
				batch = view.checkMany(addresses)
			}),
		] as const
		const results = await bench.compare(...cases, benchmarkOptions)
		for (const entry of cases) reportBenchmark(results.get(entry.name))
		expect(decision).toBe(true)
		expect(batch).toEqual(expected)
	} finally {
		await fixture.close()
	}
})
