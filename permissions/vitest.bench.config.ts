import { pluxelVite } from '@pluxel/rolldown/vite'
import { defineConfig } from 'vitest/config'

export default defineConfig({
	test: {
		projects: [
			{
				// Lower the consumer in exactly the same way as a business plugin.
				// Node's default package conditions select the built service and provider.
				ssr: { external: true },
				plugins: [
					pluxelVite({ include: ['**/bench/public-fixture.ts', '**/bench/catalog.bench.ts'] }),
				],
				test: {
					name: 'public',
					server: {
						deps: {
							external: [/\/dist\//],
						},
					},
					benchmark: {
						include: ['bench/public.bench.ts', 'bench/address.bench.ts', 'bench/catalog.bench.ts'],
					},
				},
			},
			{
				// Native ESM keeps Vite's module export getters out of sub-microsecond policy operations.
				test: {
					name: 'kernel',
					benchmark: { include: ['bench/kernel.bench.ts'] },
					experimental: { viteModuleRunner: false },
					execArgv: ['--experimental-transform-types'],
				},
			},
		],
	},
})
