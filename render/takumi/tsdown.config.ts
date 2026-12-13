import { definePluxelPluginPack } from '@pluxel/rolldown'
import { defineConfig } from 'vite-plus/pack'

export default defineConfig(
	definePluxelPluginPack({
		tsconfig: './tsconfig.build.json',
		entry: {
			index: 'src/index.ts',
			worker: 'src/worker.ts',
			'jsx-runtime': 'src/jsx-runtime.ts',
			'jsx-dev-runtime': 'src/jsx-dev-runtime.ts',
			heroui: 'src/heroui/index.ts',
		},
	}),
)
