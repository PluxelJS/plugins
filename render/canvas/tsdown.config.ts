import { definePluxelPluginPack } from '@pluxel/rolldown'
import { defineConfig } from 'vite-plus/pack'

export default defineConfig(
	definePluxelPluginPack({
		tsconfig: './tsconfig.build.json',
		entry: {
			index: 'src/index.ts',
			pretext: 'src/pretext.ts',
			table: 'src/table.ts',
			worker: 'src/worker.ts',
			'worker/pretext': 'src/worker-pretext.ts',
		},
	}),
)
