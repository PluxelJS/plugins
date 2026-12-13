/** @jsxImportSource @pluxel/plugin-takumi */
import type { TakumiElement } from '../jsx-runtime.ts'
import {
	AuthorRow,
	BrandMark,
	CalloutList,
	clampProse,
	KvGrid,
	MediaGrid,
	MediaHero,
	MetricBar,
	PollBars,
	QuoteBox,
	ScoreMeter,
	SolidStatusChip,
	TagList,
} from './blocks.tsx'
import { adaptiveAccent, semanticToneHex } from './contrast.ts'
import { Card, HeroUiRoot, Separator, Surface } from './primitives.tsx'
import type {
	HeroUiPresetSpec,
	HeroUiTheme,
	PluxelMediaCardProps,
	PluxelPostCardProps,
	PluxelRecordCardProps,
} from './types.ts'

/**
 * Pragmatic, zero-dead-frame HeroUI preset for social posts, dynamics, and image notes.
 * - `layout="feed"`: compact author header -> body/translation -> media -> quote/poll -> metrics
 * - `layout="note"`: full-bleed top collage -> dense title/body/tags -> compact author & metrics
 */
export function PluxelPostCard(props: PluxelPostCardProps): TakumiElement {
	const theme = props.theme ?? 'dark'
	const layout = props.layout ?? 'feed'
	const body = clampProse(props.body, layout === 'note' ? 280 : 480, layout === 'note' ? 5 : 10)
	const translationText = clampProse(props.translation?.text, 380, 7)
	const hasFooter = Boolean((props.metrics && props.metrics.length > 0) || props.footerNote)
	const accent = adaptiveAccent(props.brand?.color, theme)

	if (layout === 'note') {
		return (
			<HeroUiRoot theme={theme} brandColor={props.brand?.color} bleed>
				<div className="w-full flex flex-col">
					{props.media && props.media.length > 0 ? (
						<MediaGrid items={props.media} totalCount={props.mediaTotalCount} bleed />
					) : null}
					<div className="w-full flex flex-col p-4 gap-2.5">
						<div className="flex items-start justify-between gap-2.5">
							{props.title ? (
								<div
									className="font-bold text-foreground min-w-0 flex-1"
									style={{ fontSize: 17.5, lineHeight: 1.32, overflowWrap: 'break-word' }}
								>
									{clampProse(props.title, 100, 2)}
								</div>
							) : (
								<div className="flex-1" />
							)}
							<BrandMark brand={props.brand} theme={theme} />
						</div>
						{body ? (
							<p
								style={{
									fontSize: 14,
									lineHeight: 1.52,
									color: 'var(--foreground)',
									whiteSpace: 'pre-wrap',
									overflowWrap: 'break-word',
									margin: 0,
								}}
							>
								{body}
							</p>
						) : null}
						<TagList tags={props.tags} maxVisible={5} theme={theme} />
						<CalloutList callouts={props.callouts} theme={theme} />
						<Separator />
						<div className="flex items-center justify-between gap-3 flex-wrap">
							<div className="min-w-0 flex-1">
								<AuthorRow
									author={props.author}
									timestamp={props.timestamp}
									theme={theme}
									compact
								/>
							</div>
							{hasFooter ? (
								<div className="shrink-0">
									<MetricBar metrics={props.metrics} footerNote={props.footerNote} theme={theme} />
								</div>
							) : null}
						</div>
					</div>
				</div>
			</HeroUiRoot>
		)
	}

	return (
		<HeroUiRoot theme={theme} brandColor={props.brand?.color} bleed>
			<div className="w-full flex flex-col p-4 gap-3">
				<AuthorRow
					author={props.author}
					brand={props.brand}
					timestamp={props.timestamp}
					theme={theme}
				/>

				{props.eyebrow ? (
					<div style={{ fontSize: 12, color: 'var(--muted)', marginTop: -4 }}>{props.eyebrow}</div>
				) : null}

				{props.title ? (
					<div
						className="font-bold text-foreground"
						style={{ fontSize: 17.5, lineHeight: 1.32, overflowWrap: 'break-word' }}
					>
						{clampProse(props.title, 110, 2)}
					</div>
				) : null}

				{body ? (
					<p
						style={{
							fontSize: 15,
							lineHeight: 1.52,
							color: 'var(--foreground)',
							whiteSpace: 'pre-wrap',
							overflowWrap: 'break-word',
							margin: 0,
						}}
					>
						{body}
					</p>
				) : null}

				{translationText ? (
					<Surface
						variant="secondary"
						className="w-full flex flex-col gap-1 rounded-lg px-3 py-2"
						style={{ border: '1px solid var(--border)', borderLeft: `3px solid ${accent}` }}
					>
						<span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
							{props.translation?.label ?? '译文'}
						</span>
						<p
							style={{
								fontSize: 14,
								lineHeight: 1.5,
								color: 'var(--foreground)',
								whiteSpace: 'pre-wrap',
								overflowWrap: 'break-word',
								margin: 0,
							}}
						>
							{translationText}
						</p>
					</Surface>
				) : null}

				{props.media && props.media.length > 0 ? (
					<MediaGrid items={props.media} totalCount={props.mediaTotalCount} />
				) : null}

				{props.quote ? <QuoteBox quote={props.quote} accentColor={accent} /> : null}
				{props.poll ? (
					<PollBars poll={props.poll} theme={theme} accentHex={props.brand?.color} />
				) : null}
				<CalloutList callouts={props.callouts} theme={theme} />
				<TagList tags={props.tags} maxVisible={5} theme={theme} />

				{hasFooter ? (
					<>
						<Separator />
						<MetricBar metrics={props.metrics} footerNote={props.footerNote} theme={theme} />
					</>
				) : null}
			</div>
		</HeroUiRoot>
	)
}

/**
 * Pragmatic HeroUI preset for videos, livestreams, and cover-led media works.
 * - `layout="poster"`: full-bleed 16:9 cover hero + dense metadata block
 * - `layout="compact"`: horizontal split (portrait/thumbnail left + dense panel right)
 */
export function PluxelMediaCard(props: PluxelMediaCardProps): TakumiElement {
	const theme = props.theme ?? 'dark'
	const layout = props.layout ?? 'poster'
	const description = clampProse(props.description, 150, 2)
	const hasFooter = Boolean((props.metrics && props.metrics.length > 0) || props.footerNote)

	if (layout === 'compact') {
		return (
			<HeroUiRoot theme={theme} brandColor={props.brand?.color} bleed>
				<div className="w-full flex items-stretch min-w-0">
					{props.cover ? (
						<div style={{ width: 204, flexShrink: 0 }}>
							<MediaHero
								cover={props.cover}
								badges={props.coverBadges}
								height={244}
								compact
								bleed
								theme={theme}
							/>
						</div>
					) : null}
					<div className="flex flex-col justify-between p-3.5 gap-2.5 min-w-0 flex-1">
						<div className="flex flex-col gap-2 min-w-0">
							<div className="flex items-center justify-between gap-2">
								<BrandMark brand={props.brand} theme={theme} />
								{props.timestamp ? (
									<span className="shrink-0" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
										{props.timestamp}
									</span>
								) : null}
							</div>
							<div
								className="font-bold text-foreground"
								style={{ fontSize: 15.5, lineHeight: 1.34, overflowWrap: 'break-word' }}
							>
								{clampProse(props.title, 96, 3)}
							</div>
							{props.subtitle ? (
								<div style={{ fontSize: 12.5, color: 'var(--muted)', overflowWrap: 'break-word' }}>
									{props.subtitle}
								</div>
							) : null}
							<TagList tags={props.tags} maxVisible={3} theme={theme} />
						</div>
						<div className="flex flex-col gap-2">
							{props.author ? <AuthorRow author={props.author} theme={theme} compact /> : null}
							{hasFooter ? (
								<>
									<Separator />
									<MetricBar metrics={props.metrics} footerNote={props.footerNote} theme={theme} />
								</>
							) : null}
						</div>
					</div>
				</div>
			</HeroUiRoot>
		)
	}

	return (
		<HeroUiRoot theme={theme} brandColor={props.brand?.color} bleed>
			<div className="w-full flex flex-col">
				{props.cover ? (
					<MediaHero
						cover={props.cover}
						badges={props.coverBadges}
						height={276}
						bleed
						theme={theme}
					/>
				) : null}

				<div className="w-full flex flex-col p-4 gap-2.5">
					<div className="flex flex-col gap-1 min-w-0">
						<div
							className="font-bold text-foreground"
							style={{ fontSize: 17.5, lineHeight: 1.32, overflowWrap: 'break-word' }}
						>
							{clampProse(props.title, 110, 2)}
						</div>
						{props.subtitle ? (
							<div style={{ fontSize: 13, fontWeight: 500, color: 'var(--muted)' }}>
								{props.subtitle}
							</div>
						) : null}
						{description ? (
							<p
								style={{
									fontSize: 13.5,
									lineHeight: 1.48,
									color: 'var(--muted)',
									whiteSpace: 'pre-wrap',
									overflowWrap: 'break-word',
									margin: '2px 0 0 0',
								}}
							>
								{description}
							</p>
						) : null}
					</div>

					{props.author ? (
						<AuthorRow
							author={props.author}
							brand={props.brand}
							timestamp={props.timestamp}
							theme={theme}
							compact
						/>
					) : props.brand || props.timestamp ? (
						<div className="flex items-center justify-between gap-2">
							<BrandMark brand={props.brand} theme={theme} />
							{props.timestamp ? (
								<span style={{ fontSize: 12, color: 'var(--muted)' }}>{props.timestamp}</span>
							) : null}
						</div>
					) : null}

					<TagList tags={props.tags} maxVisible={5} theme={theme} />
					<CalloutList callouts={props.callouts} theme={theme} />

					{hasFooter ? (
						<>
							<Separator />
							<MetricBar metrics={props.metrics} footerNote={props.footerNote} theme={theme} />
						</>
					) : null}
				</div>
			</div>
		</HeroUiRoot>
	)
}

/**
 * Pragmatic HeroUI preset for structured technical records, repositories, issues/PRs,
 * security advisories, and profiles.
 */
export function PluxelRecordCard(props: PluxelRecordCardProps): TakumiElement {
	const theme = props.theme ?? 'dark'
	const summary = clampProse(props.summary, 240, 4)
	const stripeColor = props.accentTone
		? semanticToneHex(props.accentTone, theme)
		: adaptiveAccent(props.brand?.color, theme)
	const hasFooter = Boolean((props.metrics && props.metrics.length > 0) || props.footerNote)

	return (
		<HeroUiRoot theme={theme} brandColor={props.brand?.color} bleed>
			<Card
				className="w-full p-0 gap-0 overflow-hidden"
				style={{ borderRadius: 0, boxShadow: 'none' }}
			>
				<div style={{ width: '100%', height: 3, backgroundColor: stripeColor }} />
				<div className="w-full flex flex-col p-4 gap-2.5">
					<div className="w-full flex items-center justify-between gap-2 flex-wrap">
						<div className="flex items-center gap-2 min-w-0 flex-wrap">
							{props.eyebrow ? (
								<span
									className="font-semibold"
									style={{
										fontSize: 12,
										color: 'var(--muted)',
										fontFamily: 'var(--default-mono-font-family)',
									}}
								>
									{props.eyebrow}
								</span>
							) : null}
							{props.status ? (
								<SolidStatusChip
									label={props.status.label}
									color={semanticToneHex(props.status.tone ?? 'accent', theme)}
									icon={props.status.icon}
								/>
							) : null}
						</div>
						<div className="flex items-center gap-2 shrink-0">
							{props.timestamp ? (
								<span style={{ fontSize: 12, color: 'var(--muted)' }}>{props.timestamp}</span>
							) : null}
							<BrandMark brand={props.brand} theme={theme} />
						</div>
					</div>

					{props.author ? <AuthorRow author={props.author} theme={theme} compact /> : null}

					<div className="flex flex-col gap-1 min-w-0">
						<div
							className="font-bold text-foreground"
							style={{ fontSize: 18, lineHeight: 1.32, overflowWrap: 'break-word' }}
						>
							{clampProse(props.title, 120, 2)}
						</div>
						{summary ? (
							<p
								style={{
									fontSize: 14,
									lineHeight: 1.5,
									color: 'var(--foreground)',
									whiteSpace: 'pre-wrap',
									overflowWrap: 'break-word',
									margin: 0,
								}}
							>
								{summary}
							</p>
						) : null}
					</div>

					<ScoreMeter meter={props.meter} theme={theme} />
					<KvGrid fields={props.fields} />
					<CalloutList callouts={props.callouts} theme={theme} />
					<TagList tags={props.tags} maxVisible={6} theme={theme} />

					{hasFooter ? (
						<>
							<Separator />
							<MetricBar metrics={props.metrics} footerNote={props.footerNote} theme={theme} />
						</>
					) : null}
				</div>
			</Card>
		</HeroUiRoot>
	)
}

/** Resolve a serializable `HeroUiPresetSpec` directly into a plain Takumi `Node` tree. */
export function renderHeroUiPresetElement(
	spec: HeroUiPresetSpec,
	defaultTheme: HeroUiTheme = 'dark',
): TakumiElement {
	const theme = spec.theme ?? defaultTheme
	switch (spec.preset) {
		case 'post':
			return <PluxelPostCard {...spec} theme={theme} />
		case 'media':
			return <PluxelMediaCard {...spec} theme={theme} />
		case 'record':
			return <PluxelRecordCard {...spec} theme={theme} />
	}
}
