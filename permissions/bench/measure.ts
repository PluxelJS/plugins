import { expect, type Bench, type BenchResult, type BenchRunOptions } from 'vitest'

export const benchmarkOptions = {
	time: 400,
	warmupTime: 150,
	iterations: 64,
	warmupIterations: 16,
} satisfies BenchRunOptions

/** Tinybench records milliseconds per callback. For batched samples each quantile is a batch mean per operation. */
export function reportBenchmark(result: BenchResult, operationsPerSample = 1): void {
	const nsPerOp = 1e6 / operationsPerSample
	const { mean, p50, p99, rme, samplesCount } = result.latency
	console.log(
		'PERMISSION_BENCH',
		JSON.stringify({
			name: result.name,
			operationsPerSample,
			meanNs: Number((mean * nsPerOp).toFixed(1)),
			p50Ns: Number((p50 * nsPerOp).toFixed(1)),
			p99Ns: Number((p99 * nsPerOp).toFixed(1)),
			rmePercent: Number(rme.toFixed(2)),
			samples: samplesCount,
		}),
	)
}

/** Use the same native ESM sampling loop for compiled policy operations on both revisions. */
export async function measureWarmKernel(
	bench: Bench,
	name: string,
	operation: (index: number) => unknown,
) {
	const count = 128
	const retained: unknown[] = Array.from({ length: count })
	const result = await bench(name, { async: false }, () => {
		for (let i = 0; i < count; i++) retained[i] = operation(i)
	}).run(benchmarkOptions)
	expect(retained).not.toContain(undefined)
	expect(retained.some((value) => value instanceof Promise)).toBe(false)
	reportBenchmark(result, count)
}
