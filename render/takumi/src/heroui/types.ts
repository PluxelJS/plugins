import type { CssInput, OutputFormat } from 'takumi-js'
import type { TakumiElement } from '../jsx-runtime.ts'
import type { WorkerFonts } from '../fonts.ts'
import type { WorkerImagesInput } from '../types.ts'

export type HeroUiTheme = 'light' | 'dark'

export type HeroUiTone = 'default' | 'accent' | 'success' | 'warning' | 'danger'

export type HeroUiVerifiedKind = boolean | 'blue' | 'gold' | 'gray' | 'official'

export type HeroUiIconName =
	| 'play'
	| 'danmaku'
	| 'like'
	| 'heart'
	| 'coin'
	| 'star'
	| 'bookmark'
	| 'comment'
	| 'repost'
	| 'share'
	| 'eye'
	| 'fork'
	| 'issue'
	| 'pr'
	| 'users'
	| 'live'
	| 'flame'
	| 'clock'
	| 'link'
	| 'tag'
	| 'shield'
	| 'alert'
	| 'check'
	| 'info'
	| 'pin'
	| 'image'
	| 'video'
	| 'globe'
	| 'code'
	| 'scale'
	| 'music'

export interface HeroUiBrand {
	readonly name: string
	/** Optional brand hex color (automatically contrast-calibrated for dark/light themes). */
	readonly color?: string
	readonly icon?: HeroUiIconName
	/** Optional custom SVG logo element (takes precedence over `icon`). */
	readonly logo?: TakumiElement
	readonly badge?: string
}

export interface HeroUiAuthor {
	readonly name: string
	readonly handle?: string
	readonly avatar?: string
	readonly verified?: HeroUiVerifiedKind
	readonly badge?: string
}

export interface HeroUiBadge {
	readonly label: string
	readonly tone?: HeroUiTone
	readonly color?: string
	readonly icon?: HeroUiIconName
	readonly position?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
}

export interface HeroUiMediaItem {
	readonly src: string
	readonly width?: number
	readonly height?: number
	readonly alt?: string
	readonly isVideo?: boolean
	readonly duration?: string
	readonly badge?: string
}

export interface HeroUiQuote {
	readonly author: HeroUiAuthor
	readonly title?: string
	readonly body?: string
	readonly media?: HeroUiMediaItem
	readonly timestamp?: string
}

export interface HeroUiPollChoice {
	readonly label: string
	readonly count?: string
	readonly percentage: number
	readonly leading?: boolean
}

export interface HeroUiPoll {
	readonly choices: readonly HeroUiPollChoice[]
	readonly summary?: string
	readonly ended?: boolean
}

export interface HeroUiCallout {
	readonly title?: string
	readonly text: string
	readonly status?: HeroUiTone
}

export interface HeroUiMetric {
	readonly icon?: HeroUiIconName
	readonly label?: string
	readonly value: string
	readonly tone?: HeroUiTone
	readonly color?: string
}

export interface HeroUiField {
	readonly label: string
	readonly value: string
	readonly mono?: boolean
	/** Span full width when rendered inside a 2-column `KvGrid`. */
	readonly span?: 1 | 2
}

export type HeroUiTag =
	| string
	| Readonly<{
			readonly label: string
			readonly tone?: HeroUiTone
			readonly color?: string
			readonly dotColor?: string
	  }>

export interface HeroUiMeterSpec {
	readonly label?: string
	readonly valueText?: string
	readonly value: number
	readonly max?: number
	readonly tone?: HeroUiTone
}

export interface PluxelPostCardProps {
	readonly theme?: HeroUiTheme
	/**
	 * - `'feed'` (default): author -> body/translation -> media -> quote/poll -> metrics
	 * - `'note'`: full-bleed media collage first -> title/body -> tags -> compact author & metrics
	 */
	readonly layout?: 'feed' | 'note'
	readonly brand?: HeroUiBrand
	readonly author: HeroUiAuthor
	readonly eyebrow?: string
	readonly title?: string
	readonly body?: string
	readonly translation?: Readonly<{
		readonly label?: string
		readonly text: string
	}>
	readonly media?: readonly HeroUiMediaItem[]
	readonly mediaTotalCount?: number
	readonly quote?: HeroUiQuote
	readonly poll?: HeroUiPoll
	readonly callouts?: readonly HeroUiCallout[]
	readonly tags?: readonly HeroUiTag[]
	readonly metrics?: readonly HeroUiMetric[]
	readonly timestamp?: string
	readonly footerNote?: string
}

export interface PluxelMediaCardProps {
	readonly theme?: HeroUiTheme
	/**
	 * - `'poster'` (default): full-bleed 16:9 hero cover + dense title/author/metrics
	 * - `'compact'`: horizontal split (portrait/landscape cover on left + dense panel on right)
	 */
	readonly layout?: 'poster' | 'compact'
	readonly brand?: HeroUiBrand
	readonly cover?: HeroUiMediaItem
	readonly coverBadges?: readonly HeroUiBadge[]
	readonly title: string
	readonly subtitle?: string
	readonly description?: string
	readonly author?: HeroUiAuthor
	readonly tags?: readonly HeroUiTag[]
	readonly metrics?: readonly HeroUiMetric[]
	readonly callouts?: readonly HeroUiCallout[]
	readonly timestamp?: string
	readonly footerNote?: string
}

export interface PluxelRecordCardProps {
	readonly theme?: HeroUiTheme
	readonly brand?: HeroUiBrand
	readonly accentTone?: HeroUiTone
	readonly eyebrow?: string
	readonly status?: Readonly<{
		readonly label: string
		readonly tone?: HeroUiTone
		readonly icon?: HeroUiIconName
	}>
	readonly title: string
	readonly author?: HeroUiAuthor
	readonly summary?: string
	readonly meter?: HeroUiMeterSpec
	readonly fields?: readonly HeroUiField[]
	readonly callouts?: readonly HeroUiCallout[]
	readonly tags?: readonly HeroUiTag[]
	readonly metrics?: readonly HeroUiMetric[]
	readonly timestamp?: string
	readonly footerNote?: string
}

export type HeroUiPresetSpec =
	| ({ readonly preset: 'post' } & PluxelPostCardProps)
	| ({ readonly preset: 'media' } & PluxelMediaCardProps)
	| ({ readonly preset: 'record' } & PluxelRecordCardProps)

export interface HeroUiRenderOptions {
	/** Logical CSS width in pixels (scaled by `devicePixelRatio` for raster output). @defaultValue 560 */
	readonly width?: number
	/** Omit for automatic content height (recommended). */
	readonly height?: number
	/** Retina scale factor. @defaultValue 2 */
	readonly devicePixelRatio?: number
	/** BCP-47 language tag for CJK Han glyph selection. @defaultValue 'zh-Hans' */
	readonly lang?: string
	readonly format?: OutputFormat
	readonly quality?: number
	readonly lossless?: boolean
	readonly fonts?: WorkerFonts
	readonly fontFamilies?: readonly string[]
	/** Defaults to `{ allowRemote: false }` so workers never perform implicit external fetches. */
	readonly images?: WorkerImagesInput
	/** Defaults to `'from-font'` when remote image loading is disabled. */
	readonly emoji?:
		| 'from-font'
		| 'twemoji'
		| 'blobmoji'
		| 'noto'
		| 'openmoji'
		| 'fluent'
		| 'fluentFlat'
	readonly css?: CssInput | readonly CssInput[]
	readonly signal?: AbortSignal
}

export type HeroUiSvgOptions = Omit<
	HeroUiRenderOptions,
	'format' | 'quality' | 'lossless' | 'devicePixelRatio'
>

export interface HeroUiPresetRenderOptions extends HeroUiRenderOptions {
	readonly theme?: HeroUiTheme
}

export type HeroUiPresetSvgOptions = Omit<
	HeroUiPresetRenderOptions,
	'format' | 'quality' | 'lossless' | 'devicePixelRatio'
>
