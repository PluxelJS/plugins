import type { CssInput, Node } from 'takumi-js'
import { toTakumiNode, type TakumiElement } from '../jsx-runtime.ts'
import type {
	WorkerImagesInput,
	WorkerRenderInput,
	WorkerRenderOptions,
	WorkerSvgRenderOptions,
} from '../types.ts'
import { renderHeroUiPresetElement } from './presets.tsx'
import { HEROUI_CSS } from './styles.generated.ts'
import type {
	HeroUiPresetRenderOptions,
	HeroUiPresetSpec,
	HeroUiPresetSvgOptions,
	HeroUiRenderOptions,
	HeroUiSvgOptions,
} from './types.ts'

export { prepareWorkerFonts, type WorkerFontSet } from '../fonts.ts'
export { HEROUI_CSS } from './styles.generated.ts'
export {
	toTakumiNode,
	type TakumiChild,
	type TakumiElement,
	type TakumiStyle,
} from '../jsx-runtime.ts'
export {
	adaptiveAccent,
	adaptiveSolidBadge,
	adaptiveTint,
	contrastRatio,
	HEROUI_SURFACE_TOKENS,
	mixRgb,
	parseHexColor,
	pickReadableText,
	relativeLuminance,
	rgbToHex,
	semanticToneHex,
	type AdaptiveSolidStyle,
	type AdaptiveTintStyle,
	type RgbColor,
} from './contrast.ts'
export { HeroUiIcon, VerifiedBadge, type HeroUiIconProps } from './icons.tsx'
export {
	Alert,
	Avatar,
	Card,
	Chip,
	HeroUiRoot,
	Kbd,
	Meter,
	Separator,
	Surface,
	type AlertProps,
	type AvatarProps,
	type CardProps,
	type ChipProps,
	type HeroUiRootProps,
	type KbdProps,
	type MeterProps,
	type SeparatorProps,
	type SurfaceProps,
} from './primitives.tsx'
export {
	AuthorRow,
	BrandMark,
	CalloutList,
	clampProse,
	KpiRail,
	KvGrid,
	MediaGrid,
	MediaHero,
	MetaFields,
	MetricBar,
	OverlayBadge,
	PollBars,
	QuoteBox,
	ScoreMeter,
	ScoreTile,
	SolidStatusChip,
	TagList,
	type AuthorRowProps,
	type MediaGridProps,
	type MediaHeroProps,
} from './blocks.tsx'
export {
	PluxelMediaCard,
	PluxelPostCard,
	PluxelRecordCard,
	renderHeroUiPresetElement,
} from './presets.tsx'
export type {
	HeroUiAuthor,
	HeroUiBadge,
	HeroUiBrand,
	HeroUiCallout,
	HeroUiField,
	HeroUiIconName,
	HeroUiMediaItem,
	HeroUiMeterSpec,
	HeroUiMetric,
	HeroUiPoll,
	HeroUiPollChoice,
	HeroUiPresetRenderOptions,
	HeroUiPresetSpec,
	HeroUiPresetSvgOptions,
	HeroUiQuote,
	HeroUiRenderOptions,
	HeroUiSvgOptions,
	HeroUiTag,
	HeroUiTheme,
	HeroUiTone,
	HeroUiVerifiedKind,
	PluxelMediaCardProps,
	PluxelPostCardProps,
	PluxelRecordCardProps,
} from './types.ts'

/** Structural view satisfied by any live `TakumiPlugin` instance. */
export interface HeroUiTakumiTarget {
	renderInWorker(input: WorkerRenderInput, options?: WorkerRenderOptions): Promise<Uint8Array>
	renderSvgInWorker(input: WorkerRenderInput, options?: WorkerSvgRenderOptions): Promise<string>
}

const DEFAULT_LOGICAL_WIDTH = 560
const DEFAULT_DPR = 2
const DEFAULT_LANG = 'zh-Hans'

function mergeCss(extra?: CssInput | readonly CssInput[]): CssInput[] {
	if (extra === undefined) return [HEROUI_CSS]
	if (Array.isArray(extra)) return [HEROUI_CSS, ...extra]
	return [HEROUI_CSS, extra as CssInput]
}

function normalizeWorkerImages(input?: WorkerImagesInput): {
	readonly images: WorkerImagesInput
	readonly allowRemote: boolean
} {
	if (!input) {
		return {
			images: { allowRemote: false },
			allowRemote: false,
		}
	}
	if (Array.isArray(input)) {
		return {
			images: { sources: [...input], allowRemote: false },
			allowRemote: false,
		}
	}
	const obj = input as Exclude<WorkerImagesInput, readonly unknown[]>
	const allowRemote = obj.allowRemote ?? false
	return {
		images: { ...obj, allowRemote },
		allowRemote,
	}
}

/**
 * Render ANY zero-React Takumi JSX tree (built with `@jsxImportSource @pluxel/plugin-takumi`
 * and `@pluxel/plugin-takumi/heroui` primitives) directly inside the shared Worker pool,
 * skipping React and `fromJsx()` completely while injecting compiled HeroUI v3 CSS.
 */
export function renderHeroUi(
	takumi: HeroUiTakumiTarget,
	element: TakumiElement | Node,
	options: HeroUiRenderOptions = {},
): Promise<Uint8Array> {
	const root = toTakumiNode(element)
	const { images, allowRemote } = normalizeWorkerImages(options.images)
	const css = mergeCss(options.css)
	const emoji = options.emoji ?? (allowRemote ? 'twemoji' : 'from-font')
	const dpr = options.devicePixelRatio ?? DEFAULT_DPR
	// Takumi interprets `width`/`height` in output physical pixels when `devicePixelRatio` > 1.
	const logicalWidth = options.width ?? DEFAULT_LOGICAL_WIDTH
	const width = Math.round(logicalWidth * dpr)
	const height = options.height !== undefined ? Math.round(options.height * dpr) : undefined
	const lang = options.lang ?? DEFAULT_LANG
	const format = options.format ?? 'png'

	const workerOpts: WorkerRenderOptions =
		format === 'jpeg'
			? {
					format: 'jpeg',
					quality: options.quality,
					width,
					height,
					devicePixelRatio: dpr,
					lang,
					fonts: options.fonts,
					fontFamilies: options.fontFamilies ? [...options.fontFamilies] : undefined,
					images,
					emoji,
					css,
					signal: options.signal,
				}
			: format === 'webp'
				? {
						format: 'webp',
						quality: options.quality,
						lossless: options.lossless,
						width,
						height,
						devicePixelRatio: dpr,
						lang,
						fonts: options.fonts,
						fontFamilies: options.fontFamilies ? [...options.fontFamilies] : undefined,
						images,
						emoji,
						css,
						signal: options.signal,
					}
				: {
						format,
						width,
						height,
						devicePixelRatio: dpr,
						lang,
						fonts: options.fonts,
						fontFamilies: options.fontFamilies ? [...options.fontFamilies] : undefined,
						images,
						emoji,
						css,
						signal: options.signal,
					}

	return takumi.renderInWorker(root, workerOpts)
}

/** Render any zero-React Takumi JSX tree with HeroUI v3 CSS to SVG inside the shared Worker pool. */
export function renderHeroUiSvg(
	takumi: HeroUiTakumiTarget,
	element: TakumiElement | Node,
	options: HeroUiSvgOptions = {},
): Promise<string> {
	const root = toTakumiNode(element)
	const { images, allowRemote } = normalizeWorkerImages(options.images)
	const css = mergeCss(options.css)
	const emoji = options.emoji ?? (allowRemote ? 'twemoji' : 'from-font')
	return takumi.renderSvgInWorker(root, {
		width: options.width ?? DEFAULT_LOGICAL_WIDTH,
		height: options.height,
		lang: options.lang ?? DEFAULT_LANG,
		fonts: options.fonts,
		fontFamilies: options.fontFamilies ? [...options.fontFamilies] : undefined,
		images,
		emoji,
		css,
		signal: options.signal,
	})
}

/** Convenience wrapper rendering a serializable `HeroUiPresetSpec` (`post` | `media` | `record`). */
export function renderHeroUiPreset(
	takumi: HeroUiTakumiTarget,
	spec: HeroUiPresetSpec,
	options: HeroUiPresetRenderOptions = {},
): Promise<Uint8Array> {
	const element = renderHeroUiPresetElement(spec, options.theme ?? 'dark')
	return renderHeroUi(takumi, element, options)
}

/** Convenience wrapper rendering a serializable `HeroUiPresetSpec` to SVG. */
export function renderHeroUiPresetSvg(
	takumi: HeroUiTakumiTarget,
	spec: HeroUiPresetSpec,
	options: HeroUiPresetSvgOptions = {},
): Promise<string> {
	const element = renderHeroUiPresetElement(spec, options.theme ?? 'dark')
	return renderHeroUiSvg(takumi, element, options)
}
