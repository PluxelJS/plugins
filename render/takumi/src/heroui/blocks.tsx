/** @jsxImportSource @pluxel/plugin-takumi */
import type { TakumiElement, TakumiStyle } from '../jsx-runtime.ts'
import { adaptiveAccent, adaptiveSolidBadge, adaptiveTint, semanticToneHex } from './contrast.ts'
import { HeroUiIcon, VerifiedBadge } from './icons.tsx'
import { Alert, Avatar, Meter, Surface } from './primitives.tsx'
import type {
	HeroUiAuthor,
	HeroUiBadge,
	HeroUiBrand,
	HeroUiCallout,
	HeroUiField,
	HeroUiMediaItem,
	HeroUiMeterSpec,
	HeroUiMetric,
	HeroUiPoll,
	HeroUiQuote,
	HeroUiTag,
	HeroUiTheme,
} from './types.ts'

export function clampProse(
	text: string | undefined,
	maxChars: number,
	maxLines: number,
): string | undefined {
	if (!text) return undefined
	const normalized = text
		.replaceAll('\r\n', '\n')
		.replaceAll(/\n{3,}/g, '\n\n')
		.trim()
	if (!normalized) return undefined
	const rawLines = normalized.split('\n')
	let sliced =
		rawLines.length > maxLines ? `${rawLines.slice(0, maxLines).join('\n').trimEnd()}…` : normalized
	if (sliced.length > maxChars) {
		sliced = `${sliced.slice(0, maxChars - 1).trimEnd()}…`
	}
	return sliced
}

function initialsOf(name: string): string {
	const trimmed = name.trim()
	if (!trimmed) return '?'
	const first = [...trimmed][0]
	return first ? first.toUpperCase() : '?'
}

/**
 * Contrast-calibrated brand mark pill or icon badge.
 * Accepts an explicit custom SVG `brand.logo` element for authentic platform recognition.
 */
export function BrandMark({
	brand,
	theme = 'dark',
}: Readonly<{ brand?: HeroUiBrand; theme?: HeroUiTheme }>) {
	if (!brand) return null
	const tint = adaptiveTint(brand.color, theme)
	return (
		<span
			className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full shrink-0"
			style={{
				backgroundColor: tint.background,
				color: tint.color,
				border: `1px solid ${tint.border}`,
				fontSize: 12,
				fontWeight: 600,
				lineHeight: 1.2,
			}}
		>
			{brand.logo ?? (brand.icon ? <HeroUiIcon name={brand.icon} size={13} /> : null)}
			<span>{brand.name}</span>
			{brand.badge ? (
				<span style={{ color: 'var(--muted)', fontWeight: 500 }}>· {brand.badge}</span>
			) : null}
		</span>
	)
}

export interface AuthorRowProps {
	readonly author: HeroUiAuthor
	readonly brand?: HeroUiBrand
	readonly rightSlot?: TakumiElement
	readonly timestamp?: string
	readonly theme?: HeroUiTheme
	readonly compact?: boolean
}

export function AuthorRow({
	author,
	brand,
	rightSlot,
	timestamp,
	theme = 'dark',
	compact = false,
}: AuthorRowProps) {
	const avatarSize = compact ? 30 : 38
	const hasSubline = Boolean(author.handle || timestamp)
	return (
		<div className="w-full flex items-center justify-between gap-2.5">
			<div className="flex items-center gap-2.5 min-w-0 flex-1">
				<Avatar
					size={compact ? 'sm' : 'md'}
					color="default"
					variant="soft"
					className="shrink-0"
					style={{
						width: avatarSize,
						height: avatarSize,
						border: '1px solid var(--border)',
					}}
				>
					{author.avatar ? (
						<Avatar.Image src={author.avatar} alt={author.name} />
					) : (
						<Avatar.Fallback className="font-semibold" style={{ fontSize: compact ? 12 : 14 }}>
							{initialsOf(author.name)}
						</Avatar.Fallback>
					)}
				</Avatar>
				<div className="flex flex-col min-w-0 flex-1">
					<div className="flex items-center gap-1.5 min-w-0">
						<span
							className="font-bold text-foreground truncate"
							style={{
								fontSize: compact ? 13.5 : 15,
								lineHeight: 1.25,
							}}
						>
							{author.name}
						</span>
						{author.verified ? (
							<VerifiedBadge kind={author.verified} size={compact ? 14 : 15} />
						) : null}
						{author.badge ? (
							<span
								className="inline-flex items-center px-1.5 py-0.5 rounded shrink-0"
								style={{
									backgroundColor: 'var(--surface-tertiary)',
									color: 'var(--foreground)',
									fontSize: 11,
									fontWeight: 600,
									lineHeight: 1.15,
								}}
							>
								{author.badge}
							</span>
						) : null}
					</div>
					{hasSubline ? (
						<div
							className="flex items-center gap-1.5 min-w-0"
							style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.3, marginTop: 1 }}
						>
							{author.handle ? <span className="truncate">{author.handle}</span> : null}
							{author.handle && timestamp ? <span className="shrink-0">·</span> : null}
							{timestamp ? <span className="shrink-0">{timestamp}</span> : null}
						</div>
					) : null}
				</div>
			</div>
			{rightSlot ?? (brand ? <BrandMark brand={brand} theme={theme} /> : null)}
		</div>
	)
}

export function OverlayBadge({
	badge,
	theme = 'dark',
}: Readonly<{ badge: HeroUiBadge; theme?: HeroUiTheme }>) {
	let bg = 'rgba(10, 12, 16, 0.86)'
	let color = '#ffffff'
	if (badge.color) {
		const solid = adaptiveSolidBadge(badge.color)
		bg = solid.background
		color = solid.color
	} else if (badge.tone && badge.tone !== 'default') {
		const solid = adaptiveSolidBadge(semanticToneHex(badge.tone, theme))
		bg = solid.background
		color = solid.color
	}
	return (
		<span
			className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-semibold"
			style={{
				backgroundColor: bg,
				color,
				border: '1px solid rgba(255, 255, 255, 0.16)',
				fontSize: 11.5,
				fontVariantNumeric: 'tabular-nums',
				lineHeight: 1.3,
			}}
		>
			{badge.icon ? <HeroUiIcon name={badge.icon} size={11} /> : null}
			<span>{badge.label}</span>
		</span>
	)
}

export interface MediaHeroProps {
	readonly cover: HeroUiMediaItem
	readonly badges?: readonly HeroUiBadge[]
	readonly height?: number
	readonly compact?: boolean
	/** Edge-to-edge top bleed with zero border radius (for full-bleed poster cards). */
	readonly bleed?: boolean
	readonly theme?: HeroUiTheme
}

const EMPTY_BADGES: readonly HeroUiBadge[] = []

export function MediaHero({
	cover,
	badges = EMPTY_BADGES,
	height = 280,
	compact = false,
	bleed = false,
	theme = 'dark',
}: MediaHeroProps) {
	const topLeft = badges.filter((b) => b.position === 'top-left')
	const topRight = badges.filter((b) => b.position === 'top-right')
	const bottomLeft = badges.filter((b) => b.position === 'bottom-left')
	const bottomRight = badges.filter((b) => !b.position || b.position === 'bottom-right')

	const extraDurationBadge: HeroUiBadge | undefined =
		cover.duration && !badges.some((b) => b.label === cover.duration)
			? { label: cover.duration, position: 'bottom-right' }
			: undefined
	const allBottomRight = extraDurationBadge ? [...bottomRight, extraDurationBadge] : bottomRight

	return (
		<div
			className={
				bleed ? 'relative w-full overflow-hidden' : 'relative w-full overflow-hidden rounded-lg'
			}
			style={{
				height,
				backgroundColor: 'var(--surface-secondary)',
				border: bleed ? undefined : '1px solid var(--border)',
				borderBottom: bleed ? '1px solid var(--border)' : undefined,
				flexShrink: 0,
			}}
		>
			<img
				src={cover.src}
				alt={cover.alt ?? ''}
				style={{
					width: '100%',
					height: '100%',
					objectFit: 'cover',
					display: 'block',
				}}
			/>
			{/* Subtle bottom scrim ensures corner pills remain >= 7:1 even over bright covers. */}
			{bottomLeft.length > 0 || allBottomRight.length > 0 ? (
				<div
					className="absolute inset-x-0 bottom-0"
					style={{
						height: 54,
						backgroundImage: 'linear-gradient(to top, rgba(0, 0, 0, 0.62), rgba(0, 0, 0, 0))',
					}}
				/>
			) : null}
			{cover.isVideo ? (
				<div
					className="absolute inset-0 flex items-center justify-center"
					style={{ backgroundColor: 'rgba(0, 0, 0, 0.14)' }}
				>
					<div
						className="flex items-center justify-center rounded-full"
						style={{
							width: compact ? 36 : 48,
							height: compact ? 36 : 48,
							backgroundColor: 'rgba(9, 10, 14, 0.8)',
							color: '#ffffff',
							border: '1.5px solid rgba(255, 255, 255, 0.45)',
						}}
					>
						<HeroUiIcon name="play" size={compact ? 15 : 20} style={{ marginLeft: 2 }} />
					</div>
				</div>
			) : null}
			{topLeft.length > 0 ? (
				<div className="absolute top-2.5 left-2.5 flex items-center gap-1.5">
					{topLeft.map((badge, idx) => (
						<OverlayBadge key={idx} badge={badge} theme={theme} />
					))}
				</div>
			) : null}
			{topRight.length > 0 ? (
				<div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
					{topRight.map((badge, idx) => (
						<OverlayBadge key={idx} badge={badge} theme={theme} />
					))}
				</div>
			) : null}
			{bottomLeft.length > 0 ? (
				<div className="absolute bottom-2.5 left-2.5 flex items-center gap-1.5">
					{bottomLeft.map((badge, idx) => (
						<OverlayBadge key={idx} badge={badge} theme={theme} />
					))}
				</div>
			) : null}
			{allBottomRight.length > 0 ? (
				<div className="absolute bottom-2.5 right-2.5 flex items-center gap-1.5">
					{allBottomRight.map((badge, idx) => (
						<OverlayBadge key={idx} badge={badge} theme={theme} />
					))}
				</div>
			) : null}
		</div>
	)
}

function MediaTile({
	item,
	height,
	overflowCount,
	bleed = false,
}: Readonly<{
	item: HeroUiMediaItem
	height: number
	overflowCount?: number
	bleed?: boolean
}>) {
	return (
		<div
			className={
				bleed ? 'relative w-full overflow-hidden' : 'relative w-full overflow-hidden rounded-lg'
			}
			style={{
				height,
				backgroundColor: 'var(--surface-secondary)',
				border: bleed ? undefined : '1px solid var(--border)',
			}}
		>
			<img
				src={item.src}
				alt={item.alt ?? ''}
				style={{
					width: '100%',
					height: '100%',
					objectFit: 'cover',
					display: 'block',
				}}
			/>
			{item.isVideo ? (
				<div className="absolute inset-0 flex items-center justify-center">
					<div
						className="flex items-center justify-center rounded-full"
						style={{
							width: 42,
							height: 42,
							backgroundColor: 'rgba(9, 10, 14, 0.8)',
							color: '#ffffff',
							border: '1.5px solid rgba(255, 255, 255, 0.45)',
						}}
					>
						<HeroUiIcon name="play" size={17} style={{ marginLeft: 2 }} />
					</div>
				</div>
			) : null}
			{item.duration || item.badge ? (
				<div className="absolute bottom-2 right-2 flex items-center gap-1">
					{item.badge ? <OverlayBadge badge={{ label: item.badge }} /> : null}
					{item.duration ? <OverlayBadge badge={{ label: item.duration }} /> : null}
				</div>
			) : null}
			{overflowCount && overflowCount > 0 ? (
				<div
					className="absolute inset-0 flex items-center justify-center"
					style={{ backgroundColor: 'rgba(9, 10, 14, 0.72)' }}
				>
					<span
						className="font-bold"
						style={{ color: '#ffffff', fontSize: 22, fontVariantNumeric: 'tabular-nums' }}
					>
						+{overflowCount}
					</span>
				</div>
			) : null}
		</div>
	)
}

export interface MediaGridProps {
	readonly items: readonly HeroUiMediaItem[]
	readonly totalCount?: number
	readonly contentWidth?: number
	readonly bleed?: boolean
}

export function MediaGrid({
	items,
	totalCount,
	contentWidth = 528,
	bleed = false,
}: MediaGridProps) {
	if (!items || items.length === 0) return null
	const maxVisible = items.length >= 5 ? 6 : Math.min(items.length, 4)
	const visible = items.slice(0, maxVisible)
	const effectiveTotal = Math.max(totalCount ?? items.length, items.length)
	const overflowCount = Math.max(0, effectiveTotal - visible.length)

	if (visible.length === 1) {
		const item = visible[0]!
		let height = 276
		if (item.width && item.height && item.width > 0 && item.height > 0) {
			const ratio = Math.max(1.0, Math.min(2.2, item.width / item.height))
			height = Math.round(Math.max(185, Math.min(320, contentWidth / ratio)))
		}
		return <MediaTile item={item} height={height} overflowCount={overflowCount} bleed={bleed} />
	}

	if (visible.length === 2) {
		return (
			<div className="w-full grid grid-cols-2" style={{ gap: bleed ? 2 : 5 }}>
				{visible.map((item, idx) => (
					<MediaTile
						key={idx}
						item={item}
						height={204}
						overflowCount={idx === 1 ? overflowCount : 0}
						bleed={bleed}
					/>
				))}
			</div>
		)
	}

	if (visible.length === 3) {
		const gap = bleed ? 2 : 5
		return (
			<div className="w-full flex" style={{ gap }}>
				<div className="flex-1 min-w-0" style={{ flexGrow: 1.25 }}>
					<MediaTile item={visible[0]!} height={268} bleed={bleed} />
				</div>
				<div className="flex-1 min-w-0 flex flex-col" style={{ gap }}>
					<MediaTile item={visible[1]!} height={Math.floor((268 - gap) / 2)} bleed={bleed} />
					<MediaTile
						item={visible[2]!}
						height={Math.ceil((268 - gap) / 2)}
						overflowCount={overflowCount}
						bleed={bleed}
					/>
				</div>
			</div>
		)
	}

	if (visible.length === 4) {
		return (
			<div className="w-full grid grid-cols-2" style={{ gap: bleed ? 2 : 5 }}>
				{visible.map((item, idx) => (
					<MediaTile
						key={idx}
						item={item}
						height={156}
						overflowCount={idx === 3 ? overflowCount : 0}
						bleed={bleed}
					/>
				))}
			</div>
		)
	}

	return (
		<div className="w-full grid grid-cols-3" style={{ gap: bleed ? 2 : 5 }}>
			{visible.map((item, idx) => (
				<MediaTile
					key={idx}
					item={item}
					height={144}
					overflowCount={idx === visible.length - 1 ? overflowCount : 0}
					bleed={bleed}
				/>
			))}
		</div>
	)
}

export function QuoteBox({
	quote,
	accentColor,
}: Readonly<{ quote: HeroUiQuote; accentColor?: string }>) {
	const body = clampProse(quote.body, 220, 4)
	return (
		<Surface
			variant="secondary"
			className="w-full flex flex-col gap-1.5 rounded-lg p-3"
			style={{
				border: '1px solid var(--border)',
				borderLeft: `3px solid ${accentColor ?? 'var(--accent)'}`,
			}}
		>
			<div className="flex items-center justify-between gap-2 min-w-0">
				<div className="flex items-center gap-1.5 min-w-0 flex-1">
					<Avatar
						size="sm"
						color="default"
						variant="soft"
						className="shrink-0"
						style={{ width: 20, height: 20 }}
					>
						{quote.author.avatar ? (
							<Avatar.Image src={quote.author.avatar} alt={quote.author.name} />
						) : (
							<Avatar.Fallback style={{ fontSize: 10, fontWeight: 700 }}>
								{initialsOf(quote.author.name)}
							</Avatar.Fallback>
						)}
					</Avatar>
					<span className="font-semibold text-foreground truncate" style={{ fontSize: 13 }}>
						{quote.author.name}
					</span>
					{quote.author.verified ? <VerifiedBadge kind={quote.author.verified} size={13} /> : null}
					{quote.author.handle ? (
						<span className="truncate" style={{ fontSize: 12, color: 'var(--muted)' }}>
							{quote.author.handle}
						</span>
					) : null}
				</div>
				{quote.timestamp ? (
					<span className="shrink-0" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
						{quote.timestamp}
					</span>
				) : null}
			</div>
			<div className="flex items-start gap-2.5 min-w-0">
				<div className="flex flex-col gap-1 min-w-0 flex-1">
					{quote.title ? (
						<div className="font-semibold text-foreground" style={{ fontSize: 13.5 }}>
							{quote.title}
						</div>
					) : null}
					{body ? (
						<p
							style={{
								fontSize: 13.5,
								lineHeight: 1.48,
								color: 'var(--foreground)',
								whiteSpace: 'pre-wrap',
								overflowWrap: 'break-word',
								margin: 0,
							}}
						>
							{body}
						</p>
					) : null}
				</div>
				{quote.media ? (
					<div
						className="relative overflow-hidden rounded-md shrink-0"
						style={{
							width: 66,
							height: 66,
							backgroundColor: 'var(--surface-tertiary)',
							border: '1px solid var(--border)',
						}}
					>
						<img
							src={quote.media.src}
							alt={quote.media.alt ?? ''}
							style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
						/>
						{quote.media.isVideo ? (
							<div className="absolute inset-0 flex items-center justify-center">
								<div
									className="flex items-center justify-center rounded-full"
									style={{
										width: 24,
										height: 24,
										backgroundColor: 'rgba(9, 10, 14, 0.8)',
										color: '#ffffff',
									}}
								>
									<HeroUiIcon name="play" size={11} style={{ marginLeft: 1 }} />
								</div>
							</div>
						) : null}
					</div>
				) : null}
			</div>
		</Surface>
	)
}

export function PollBars({
	poll,
	theme = 'dark',
	accentHex,
}: Readonly<{ poll: HeroUiPoll; theme?: HeroUiTheme; accentHex?: string }>) {
	if (poll.choices.length === 0) return null
	const maxPct = Math.max(
		...poll.choices.map((c) => (Number.isFinite(c.percentage) ? c.percentage : 0)),
	)
	const leadTint = adaptiveTint(accentHex ?? (theme === 'dark' ? '#3b82f6' : '#2563eb'), theme)
	return (
		<Surface
			variant="secondary"
			className="w-full flex flex-col gap-1.5 rounded-lg p-2.5"
			style={{ border: '1px solid var(--border)' }}
		>
			<div className="flex flex-col gap-1.5">
				{poll.choices.slice(0, 6).map((choice, idx) => {
					const pct = Math.max(
						0,
						Math.min(100, Number.isFinite(choice.percentage) ? choice.percentage : 0),
					)
					const isLeading = choice.leading ?? (maxPct > 0 && pct === maxPct)
					return (
						<div
							key={idx}
							className="relative w-full overflow-hidden rounded-md px-2.5 py-1.5 flex items-center justify-between gap-2"
							style={{
								backgroundColor: 'var(--surface)',
								border: isLeading ? `1px solid ${leadTint.border}` : '1px solid var(--border)',
							}}
						>
							<div
								className="absolute inset-y-0 left-0"
								style={{
									width: `${Math.max(2, pct)}%`,
									backgroundColor: isLeading ? leadTint.background : 'var(--surface-tertiary)',
								}}
							/>
							<span
								className="relative min-w-0 flex-1"
								style={{
									fontSize: 13,
									fontWeight: isLeading ? 700 : 500,
									color: 'var(--foreground)',
								}}
							>
								{choice.label}
							</span>
							<span
								className="relative shrink-0 font-semibold"
								style={{
									fontSize: 12.5,
									color: isLeading ? leadTint.color : 'var(--muted)',
									fontVariantNumeric: 'tabular-nums',
								}}
							>
								{pct.toFixed(1)}%{choice.count ? ` · ${choice.count}` : ''}
							</span>
						</div>
					)
				})}
			</div>
			{poll.summary ? (
				<div
					className="flex items-center gap-1.5"
					style={{ fontSize: 11.5, color: 'var(--muted)', paddingTop: 2 }}
				>
					<span>{poll.summary}</span>
					{poll.ended ? <span>· 已结束</span> : null}
				</div>
			) : null}
		</Surface>
	)
}

export function MetricBar({
	metrics,
	footerNote,
	theme = 'dark',
}: Readonly<{
	metrics?: readonly HeroUiMetric[]
	footerNote?: string
	theme?: HeroUiTheme
}>) {
	if ((!metrics || metrics.length === 0) && !footerNote) return null
	return (
		<div className="w-full flex items-center justify-between gap-2 flex-wrap">
			<div className="flex items-center gap-3.5 flex-wrap">
				{(metrics ?? []).map((metric, idx) => {
					const iconColor = metric.color
						? adaptiveAccent(metric.color, theme)
						: metric.tone && metric.tone !== 'default'
							? adaptiveAccent(semanticToneHex(metric.tone, theme), theme)
							: 'var(--muted)'
					return (
						<div
							key={idx}
							className="inline-flex items-center gap-1"
							style={{ fontSize: 13, fontVariantNumeric: 'tabular-nums' }}
						>
							{metric.icon ? (
								<HeroUiIcon name={metric.icon} size={14} style={{ color: iconColor }} />
							) : null}
							<span className="font-semibold" style={{ color: 'var(--foreground)' }}>
								{metric.value}
							</span>
							{metric.label ? (
								<span style={{ fontSize: 12, color: 'var(--muted)' }}>{metric.label}</span>
							) : null}
						</div>
					)
				})}
			</div>
			{footerNote ? (
				<span className="shrink-0" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
					{footerNote}
				</span>
			) : null}
		</div>
	)
}

/** Vertical right-hand KPI rail that converts dead right-side space into high-density scannable numbers. */
export function KpiRail({
	items,
	width = 138,
	divider = true,
	theme = 'dark',
}: Readonly<{
	items: readonly HeroUiMetric[]
	width?: number
	/** Draw a left vertical separator line (disable when parent column already has a border). */
	divider?: boolean
	theme?: HeroUiTheme
}>) {
	if (items.length === 0) return null
	return (
		<div
			className="flex flex-col justify-center shrink-0 gap-2"
			style={{
				width,
				paddingLeft: divider ? 14 : 0,
				borderLeft: divider ? '1px solid var(--separator)' : undefined,
			}}
		>
			{items.map((item, idx) => {
				const iconColor = item.color
					? adaptiveAccent(item.color, theme)
					: item.tone && item.tone !== 'default'
						? adaptiveAccent(semanticToneHex(item.tone, theme), theme)
						: 'var(--muted)'
				return (
					<div key={idx} className="flex items-center justify-between gap-2">
						<div className="flex items-center gap-1.5 shrink-0">
							{item.icon ? (
								<HeroUiIcon name={item.icon} size={13} style={{ color: iconColor }} />
							) : null}
							{item.label ? (
								<span style={{ fontSize: 11.5, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
									{item.label}
								</span>
							) : null}
						</div>
						<span
							className="font-bold shrink-0"
							style={{
								fontSize: 13.5,
								color: 'var(--foreground)',
								fontVariantNumeric: 'tabular-nums',
							}}
						>
							{item.value}
						</span>
					</div>
				)
			})}
		</div>
	)
}

/** High-contrast solid severity/score tile (e.g. CVE 10.0 CRITICAL) for 1-second visual triage. */
export function ScoreTile({
	value,
	label,
	color,
	sublabel,
}: Readonly<{
	value: string
	label: string
	color: string
	sublabel?: string
}>) {
	const solid = adaptiveSolidBadge(color)
	return (
		<div
			className="flex flex-col items-center justify-center rounded-lg shrink-0"
			style={{
				minWidth: 74,
				padding: '8px 10px',
				backgroundColor: solid.background,
				color: solid.color,
			}}
		>
			<span
				className="font-bold"
				style={{ fontSize: 22, lineHeight: 1.05, fontVariantNumeric: 'tabular-nums' }}
			>
				{value}
			</span>
			<span
				className="font-bold"
				style={{ fontSize: 10.5, letterSpacing: '0.04em', marginTop: 3, lineHeight: 1.1 }}
			>
				{label}
			</span>
			{sublabel ? (
				<span style={{ fontSize: 9.5, marginTop: 2, lineHeight: 1.1 }}>{sublabel}</span>
			) : null}
		</div>
	)
}

export function TagList({
	tags,
	maxVisible = 6,
	theme = 'dark',
}: Readonly<{ tags?: readonly HeroUiTag[]; maxVisible?: number; theme?: HeroUiTheme }>) {
	if (!tags || tags.length === 0) return null
	const visible = tags.slice(0, maxVisible)
	const hidden = tags.length - visible.length
	return (
		<div className="w-full flex items-center gap-1.5 flex-wrap">
			{visible.map((tag, idx) => {
				const item = typeof tag === 'string' ? { label: tag } : tag
				const sourceHex =
					item.color ??
					(item.tone && item.tone !== 'default' ? semanticToneHex(item.tone, theme) : undefined)
				const tint = adaptiveTint(sourceHex, theme)
				const style: TakumiStyle = {
					backgroundColor: tint.background,
					color: tint.color,
					border: `1px solid ${tint.border}`,
					fontSize: 11.5,
					fontWeight: 600,
					lineHeight: 1.25,
				}
				return (
					<span
						key={idx}
						className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5"
						style={style}
					>
						{item.dotColor ? (
							<span
								className="rounded-full shrink-0"
								style={{
									width: 8,
									height: 8,
									backgroundColor: item.dotColor,
								}}
							/>
						) : null}
						<span>{item.label}</span>
					</span>
				)
			})}
			{hidden > 0 ? (
				<span
					className="inline-flex items-center rounded-md px-2 py-0.5 font-semibold"
					style={{
						backgroundColor: 'var(--surface-tertiary)',
						color: 'var(--muted)',
						fontSize: 11.5,
						lineHeight: 1.25,
					}}
				>
					+{hidden}
				</span>
			) : null}
		</div>
	)
}

/** Compact 2-column (with smart orphan-free span support) KV metadata grid — halves vertical bloat. */
export function KvGrid({ fields }: Readonly<{ fields?: readonly HeroUiField[] }>) {
	if (!fields || fields.length === 0) return null
	const visible = fields.slice(0, 8)
	const isNaturalFull = (field: HeroUiField) => field.span === 2 || field.value.length > 34
	const fullSpans: boolean[] = []
	let col = 0
	for (let i = 0; i < visible.length; i++) {
		const naturalFull = isNaturalFull(visible[i]!)
		if (naturalFull) {
			fullSpans.push(true)
			col = 0
		} else if (col === 0) {
			const next = visible[i + 1]
			const hasPair = next !== undefined && !isNaturalFull(next)
			if (hasPair) {
				fullSpans.push(false)
				col = 1
			} else {
				fullSpans.push(true)
				col = 0
			}
		} else {
			fullSpans.push(false)
			col = 0
		}
	}
	return (
		<Surface
			variant="secondary"
			className="w-full grid grid-cols-2 rounded-lg px-3 py-2.5"
			style={{ border: '1px solid var(--border)', rowGap: 8, columnGap: 14 }}
		>
			{visible.map((field, idx) => {
				const fullSpan = fullSpans[idx] ?? false
				return (
					<div
						key={idx}
						className="flex flex-col min-w-0"
						style={{
							gridColumn: fullSpan ? 'span 2 / span 2' : undefined,
							gap: 2,
						}}
					>
						<span style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)', lineHeight: 1.2 }}>
							{field.label}
						</span>
						<span
							style={{
								fontSize: field.mono ? 12 : 13,
								fontWeight: 500,
								color: 'var(--foreground)',
								fontFamily: field.mono ? 'var(--default-mono-font-family)' : undefined,
								overflowWrap: 'break-word',
								lineHeight: 1.38,
							}}
						>
							{field.value}
						</span>
					</div>
				)
			})}
		</Surface>
	)
}

export const MetaFields = KvGrid

export function ScoreMeter({
	meter,
	theme = 'dark',
}: Readonly<{ meter?: HeroUiMeterSpec; theme?: HeroUiTheme }>) {
	if (!meter) return null
	const max = meter.max && meter.max > 0 ? meter.max : 100
	const pct = Math.max(0, Math.min(100, (meter.value / max) * 100))
	const color =
		meter.tone === 'accent' ||
		meter.tone === 'success' ||
		meter.tone === 'warning' ||
		meter.tone === 'danger'
			? meter.tone
			: 'default'
	const valueColor = adaptiveAccent(semanticToneHex(meter.tone, theme), theme)
	return (
		<div className="w-full flex flex-col gap-1">
			{meter.label || meter.valueText ? (
				<div className="flex items-center justify-between" style={{ fontSize: 12 }}>
					<span style={{ color: 'var(--muted)', fontWeight: 600 }}>{meter.label ?? ''}</span>
					<span
						className="font-bold"
						style={{ color: valueColor, fontVariantNumeric: 'tabular-nums' }}
					>
						{meter.valueText ?? `${meter.value}/${max}`}
					</span>
				</div>
			) : null}
			<Meter color={color} size="sm" className="w-full">
				<Meter.Track>
					<Meter.Fill percentage={pct} />
				</Meter.Track>
			</Meter>
		</div>
	)
}

export function CalloutList({
	callouts,
	theme = 'dark',
}: Readonly<{ callouts?: readonly HeroUiCallout[]; theme?: HeroUiTheme }>) {
	if (!callouts || callouts.length === 0) return null
	return (
		<div className="w-full flex flex-col gap-1.5">
			{callouts.slice(0, 3).map((callout, idx) => {
				const status = callout.status ?? 'accent'
				const tint = adaptiveTint(semanticToneHex(status, theme), theme)
				return (
					<Alert
						key={idx}
						status={status}
						className="w-full rounded-lg px-3 py-2"
						style={{
							backgroundColor: tint.background,
							border: `1px solid ${tint.border}`,
							color: tint.color,
						}}
					>
						<Alert.Indicator status={status} style={{ color: tint.color }} />
						<Alert.Content className="min-w-0 flex-1">
							{callout.title ? (
								<Alert.Title style={{ fontSize: 12.5, fontWeight: 700, color: tint.color }}>
									{callout.title}
								</Alert.Title>
							) : null}
							<Alert.Description
								style={{
									fontSize: 12.5,
									lineHeight: 1.45,
									color: 'var(--foreground)',
									overflowWrap: 'break-word',
								}}
							>
								{clampProse(callout.text, 240, 3)}
							</Alert.Description>
						</Alert.Content>
					</Alert>
				)
			})}
		</div>
	)
}

export function SolidStatusChip({
	label,
	color,
	icon,
}: Readonly<{ label: string; color: string; icon?: HeroUiMetric['icon'] }>) {
	const solid = adaptiveSolidBadge(color)
	return (
		<span
			className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-bold shrink-0"
			style={{
				backgroundColor: solid.background,
				color: solid.color,
				fontSize: 11.5,
				letterSpacing: '0.02em',
				lineHeight: 1.25,
			}}
		>
			{icon ? <HeroUiIcon name={icon} size={11} /> : null}
			<span>{label}</span>
		</span>
	)
}
