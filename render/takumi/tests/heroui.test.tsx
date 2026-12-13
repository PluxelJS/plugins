/** @jsxImportSource @pluxel/plugin-takumi */
import { BasePlugin, Plugin } from '@pluxel/core'
import { nodeModules } from '@pluxel/services/node'
import { workers } from '@pluxel/services/workers'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'
import { TakumiPlugin } from '../src/index.ts'
import { toTakumiNode } from '../src/jsx-runtime.ts'
import {
	adaptiveAccent,
	adaptiveSolidBadge,
	adaptiveTint,
	Card,
	Chip,
	contrastRatio,
	HEROUI_CSS,
	HeroUiRoot,
	KpiRail,
	parseHexColor,
	PluxelPostCard,
	renderHeroUi,
	renderHeroUiPreset,
	renderHeroUiPresetSvg,
	renderHeroUiSvg,
	ScoreTile,
	type HeroUiPresetSpec,
} from '../src/heroui/index.ts'

@Plugin()
class HeroUiConsumer extends BasePlugin {
	constructor(readonly takumi: TakumiPlugin) {
		super()
	}
}

async function createHost() {
	const host = await createTestHost({
		services: [nodeModules(), workers({ maxThreads: 1, maxQueuedTasks: 4 })],
	})
	await host.commit((change) => {
		change.catalog.add([TakumiPlugin, HeroUiConsumer])
		change.start(HeroUiConsumer.nodeAddress())
	})
	return host
}

const PNG_MAGIC = [137, 80, 78, 71, 13, 10, 26, 10]
const JPEG_MAGIC = [255, 216, 255]

async function makeSamplePng(takumi: TakumiPlugin, color: string): Promise<Uint8Array> {
	const buf = await takumi.render(
		`<div style="width:100%;height:100%;background:${color}"></div>`,
		{ width: 64, height: 64, format: 'png', emoji: 'from-font' },
	)
	return new Uint8Array(buf)
}

describe('@pluxel/plugin-takumi/jsx-runtime & heroui', () => {
	it('emits plain structured-cloneable Takumi Node trees directly without React or fromJsx()', () => {
		const tree = toTakumiNode(
			<div className="flex gap-2" data-theme="dark">
				<span>Hello {'World'}</span>
				<>
					<img src="card://cover" alt="" width={120} height={80} />
					<svg width={16} height={16} viewBox="0 0 24 24" strokeWidth={2}>
						<path d="M12 2L2 22h20Z" fill="currentColor" />
					</svg>
				</>
			</div>,
		)

		expect(tree.type).toBe('container')
		expect(tree.tw).toBe('flex gap-2')
		expect(tree.attributes).toEqual({ 'data-theme': 'dark' })
		const children = tree.type === 'container' ? (tree.children ?? []) : []
		expect(children).toHaveLength(3)
		expect(children[0]).toMatchObject({ type: 'text', tagName: 'span', text: 'Hello World' })
		expect(children[1]).toMatchObject({
			type: 'image',
			tagName: 'img',
			src: 'card://cover',
			width: 120,
			height: 80,
		})
		expect(children[2]).toMatchObject({
			type: 'image',
			tagName: 'svg',
			width: 16,
			height: 16,
		})
		const svgSrc = children[2]?.type === 'image' ? String(children[2].src) : ''
		expect(svgSrc).toContain('xmlns="http://www.w3.org/2000/svg"')
		expect(svgSrc).toContain('stroke-width="2"')
		expect(svgSrc).toContain('<path d="M12 2L2 22h20Z" fill="currentColor"/>')
		// Must survive structuredClone cleanly for direct Worker dispatch
		expect(structuredClone(tree)).toEqual(tree)
	})

	it('guarantees WCAG AA+ contrast for hostile brand and label hex colors in dark and light themes', () => {
		const hostileColors = [
			'#fbca04',
			'fef08a',
			'#a2eeef',
			'bae6fd',
			'#0f1419',
			'#24292f',
			'#fb7299',
			'#22c55e',
			'#38bdf8',
		]
		for (const hex of hostileColors) {
			for (const theme of ['dark', 'light'] as const) {
				const tint = adaptiveTint(hex, theme)
				const ratio = contrastRatio(parseHexColor(tint.color)!, parseHexColor(tint.background)!)
				expect(ratio).toBeGreaterThanOrEqual(4.8)

				const accent = adaptiveAccent(hex, theme)
				const surface = parseHexColor(theme === 'dark' ? '#14151a' : '#ffffff')!
				expect(contrastRatio(parseHexColor(accent)!, surface)).toBeGreaterThanOrEqual(4.5)
			}
			const solid = adaptiveSolidBadge(hex)
			expect(
				contrastRatio(parseHexColor(solid.color)!, parseHexColor(solid.background)!),
			).toBeGreaterThanOrEqual(4.5)
		}
	})

	it('renders custom zero-React TSX cards directly in the shared Worker via renderHeroUi', async () => {
		await using host = await createHost()
		const { takumi } = host.require(HeroUiConsumer.nodeAddress())

		const customPng = await renderHeroUi(
			takumi,
			<HeroUiRoot theme="dark" brandColor="#fb7299">
				<div className="w-full flex items-stretch p-4 gap-3">
					<ScoreTile value="9.8" label="CRITICAL" color="#dc2626" />
					<Card className="flex-1 p-3 gap-2">
						<Card.Header>
							<Card.Title>Zero-React HeroUI Card</Card.Title>
							<Card.Description>Direct Takumi Node Tree in Shared Worker</Card.Description>
						</Card.Header>
						<Card.Content>
							<Chip color="accent" variant="soft">
								<Chip.Label>WCAG AA</Chip.Label>
							</Chip>
						</Card.Content>
					</Card>
					<KpiRail
						items={[
							{ icon: 'star', label: 'Stars', value: '144k', color: '#eab308' },
							{ icon: 'fork', label: 'Forks', value: '32k' },
						]}
					/>
				</div>
			</HeroUiRoot>,
			{ width: 560, devicePixelRatio: 2, format: 'png' },
		)
		expect([...customPng.subarray(0, 8)]).toEqual(PNG_MAGIC)
		expect(customPng.byteLength).toBeGreaterThan(2_000)

		const svg = await renderHeroUiSvg(
			takumi,
			<PluxelPostCard
				theme="light"
				brand={{ name: 'X', color: '#0f1419' }}
				author={{ name: 'Pluxel', handle: '@pluxel', verified: 'blue' }}
				body="Direct Node Tree SVG export"
			/>,
			{ width: 560 },
		)
		expect(svg).toContain('<svg')
		expect(svg).toContain('<path')
		expect(HEROUI_CSS.length).toBeGreaterThan(1_000)
	})

	it('renders post, media, and record presets in shared Workers with offline image sources', async () => {
		await using host = await createHost()
		const { takumi } = host.require(HeroUiConsumer.nodeAddress())
		const [sampleBlue, samplePink] = await Promise.all([
			makeSamplePng(takumi, '#3b82f6'),
			makeSamplePng(takumi, '#fb7299'),
		])

		const postSpec: HeroUiPresetSpec = {
			preset: 'post',
			layout: 'feed',
			brand: { name: 'X', color: '#0f1419' },
			author: { name: 'Kane', handle: '@kane', avatar: 'card://avatar', verified: 'blue' },
			body: 'Zero-React Takumi JSX Runtime directly builds structured-cloneable Node trees.',
			translation: { label: '译文', text: '零 React JSX 运行时直接构造可跨线程 Node 树。' },
			media: [
				{ src: 'card://p1', width: 1200, height: 800 },
				{ src: 'card://p2', width: 1200, height: 800, isVideo: true, duration: '01:23' },
			],
			poll: {
				choices: [
					{ label: 'Custom JSX Runtime', percentage: 82.4, count: '920', leading: true },
					{ label: 'React VDOM', percentage: 17.6, count: '196' },
				],
				summary: '1,116 votes',
				ended: true,
			},
			metrics: [
				{ icon: 'comment', value: '84' },
				{ icon: 'repost', value: '312' },
				{ icon: 'heart', value: '1.9K' },
			],
			timestamp: '2026-12-13',
		}

		const postPng = await renderHeroUiPreset(takumi, postSpec, {
			theme: 'dark',
			width: 560,
			devicePixelRatio: 2,
			format: 'png',
			images: {
				allowRemote: false,
				sources: [
					{ src: 'card://avatar', data: sampleBlue },
					{ src: 'card://p1', data: sampleBlue },
					{ src: 'card://p2', data: samplePink },
				],
			},
		})
		expect([...postPng.subarray(0, 8)]).toEqual(PNG_MAGIC)

		const mediaJpeg = await renderHeroUiPreset(
			takumi,
			{
				preset: 'media',
				layout: 'compact',
				brand: { name: 'Douyin', color: '#fe2c55', icon: 'play' },
				cover: { src: 'card://cover', isVideo: true, duration: '00:45' },
				title: 'Compact horizontal split prevents vertical wall spam',
				author: { name: 'Creator', handle: '@creator' },
				metrics: [{ icon: 'heart', value: '52.1K' }],
			},
			{
				theme: 'dark',
				format: 'jpeg',
				quality: 85,
				images: { allowRemote: false, sources: [{ src: 'card://cover', data: samplePink }] },
			},
		)
		expect([...mediaJpeg.subarray(0, 3)]).toEqual(JPEG_MAGIC)

		const recordSvg = await renderHeroUiPresetSvg(
			takumi,
			{
				preset: 'record',
				brand: { name: 'CVE', color: '#dc2626', icon: 'shield' },
				accentTone: 'danger',
				eyebrow: 'CVE-2026-0001',
				status: { label: 'CRITICAL', tone: 'danger', icon: 'alert' },
				title: 'High-density record preset',
				fields: [
					{ label: 'CWE', value: 'CWE-506', mono: true },
					{ label: 'Assigner', value: 'redhat' },
				],
			},
			{ theme: 'light', width: 560 },
		)
		expect(recordSvg).toContain('<svg')
		expect(recordSvg).toContain('<path')
	})
})
