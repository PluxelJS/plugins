/** @jsxImportSource @pluxel/plugin-takumi */
import {
	alertVariants,
	avatarVariants,
	cardVariants,
	chipVariants,
	kbdVariants,
	meterVariants,
	separatorVariants,
	surfaceVariants,
	type AlertVariants,
	type AvatarVariants,
	type CardVariants,
	type ChipVariants,
	type KbdVariants,
	type MeterVariants,
	type SeparatorVariants,
	type SurfaceVariants,
} from '@heroui/styles'
import type { TakumiChild, TakumiStyle } from '../jsx-runtime.ts'
import { adaptiveAccent, HEROUI_SURFACE_TOKENS } from './contrast.ts'
import { HeroUiIcon } from './icons.tsx'
import type { HeroUiTheme, HeroUiTone } from './types.ts'

export interface HeroUiRootProps {
	readonly theme?: HeroUiTheme
	/** Optional CSS hex overriding HeroUI `--accent` (auto-calibrated for dark/light contrast). */
	readonly brandColor?: string
	/**
	 * Pragmatic edge-to-edge canvas mode (default `true`): eliminates redundant outer frame padding
	 * since chat clients already frame image bubbles. Set `false` for standalone poster previews.
	 */
	readonly bleed?: boolean
	readonly lang?: string
	readonly className?: string
	readonly style?: TakumiStyle
	readonly children?: TakumiChild
}

/**
 * Root theme container for zero-React Takumi HeroUI rendering.
 * Applies HeroUI `.dark`/`.light` classes alongside WCAG AAA calibrated surface & muted tokens.
 */
export function HeroUiRoot({
	theme = 'dark',
	brandColor,
	bleed = true,
	lang,
	className,
	style,
	children,
}: HeroUiRootProps) {
	const themeClass = theme === 'dark' ? 'dark' : 'light'
	const tokens = HEROUI_SURFACE_TOKENS[theme]
	const accent = brandColor ? adaptiveAccent(brandColor, theme) : undefined
	const mergedStyle: TakumiStyle = {
		'--background': tokens.background,
		'--surface': tokens.surface,
		'--surface-secondary': tokens.surfaceSecondary,
		'--surface-tertiary': tokens.surfaceTertiary,
		'--foreground': tokens.foreground,
		'--muted': tokens.muted,
		'--border': tokens.border,
		'--separator': tokens.separator,
		...(accent ? { '--accent': accent } : {}),
		backgroundColor: bleed ? tokens.surface : tokens.background,
		color: tokens.foreground,
		...style,
	}
	return (
		<div
			lang={lang}
			data-theme={theme}
			className={[themeClass, 'w-full flex flex-col', bleed ? '' : 'p-3', className]
				.filter(Boolean)
				.join(' ')}
			style={mergedStyle}
		>
			{children}
		</div>
	)
}

/* -------------------------------------------------------------------------------------------------
 * Card (backed by @heroui/styles cardVariants, zero React context)
 * -----------------------------------------------------------------------------------------------*/

const DEFAULT_CARD_SLOTS = cardVariants()

export interface CardProps extends CardVariants {
	readonly className?: string
	readonly style?: TakumiStyle
	readonly children?: TakumiChild
}

function CardRoot({ variant, className, style, children }: CardProps) {
	const slots = cardVariants({ variant })
	return (
		<div className={slots.base({ className })} style={style}>
			{children}
		</div>
	)
}

function CardHeader({
	className,
	style,
	children,
}: Readonly<{
	className?: string
	tw?: string
	style?: TakumiStyle
	children?: TakumiChild
}>) {
	return (
		<div className={DEFAULT_CARD_SLOTS.header({ className })} style={style}>
			{children}
		</div>
	)
}

function CardTitle({
	className,
	style,
	children,
}: Readonly<{
	className?: string
	tw?: string
	style?: TakumiStyle
	children?: TakumiChild
}>) {
	return (
		<div className={DEFAULT_CARD_SLOTS.title({ className })} style={style}>
			{children}
		</div>
	)
}

function CardDescription({
	className,
	style,
	children,
}: Readonly<{
	className?: string
	tw?: string
	style?: TakumiStyle
	children?: TakumiChild
}>) {
	return (
		<div className={DEFAULT_CARD_SLOTS.description({ className })} style={style}>
			{children}
		</div>
	)
}

function CardContent({
	className,
	style,
	children,
}: Readonly<{
	className?: string
	tw?: string
	style?: TakumiStyle
	children?: TakumiChild
}>) {
	return (
		<div className={DEFAULT_CARD_SLOTS.content({ className })} style={style}>
			{children}
		</div>
	)
}

function CardFooter({
	className,
	style,
	children,
}: Readonly<{
	className?: string
	tw?: string
	style?: TakumiStyle
	children?: TakumiChild
}>) {
	return (
		<div className={DEFAULT_CARD_SLOTS.footer({ className })} style={style}>
			{children}
		</div>
	)
}

export const Card = Object.assign(CardRoot, {
	Header: CardHeader,
	Title: CardTitle,
	Description: CardDescription,
	Content: CardContent,
	Footer: CardFooter,
})

/* -------------------------------------------------------------------------------------------------
 * Surface (backed by @heroui/styles surfaceVariants)
 * -----------------------------------------------------------------------------------------------*/

export interface SurfaceProps extends SurfaceVariants {
	readonly className?: string
	readonly style?: TakumiStyle
	readonly children?: TakumiChild
}

export function Surface({ variant, className, style, children }: SurfaceProps) {
	return (
		<div className={surfaceVariants({ variant, className })} style={style}>
			{children}
		</div>
	)
}

/* -------------------------------------------------------------------------------------------------
 * Chip (backed by @heroui/styles chipVariants)
 * -----------------------------------------------------------------------------------------------*/

const DEFAULT_CHIP_SLOTS = chipVariants()

export interface ChipProps extends ChipVariants {
	readonly className?: string
	readonly style?: TakumiStyle
	readonly children?: TakumiChild
}

function ChipRoot({ color, size, variant, className, style, children }: ChipProps) {
	const slots = chipVariants({ color, size, variant })
	return (
		<span className={slots.base({ className })} style={style}>
			{children}
		</span>
	)
}

function ChipLabel({
	className,
	style,
	children,
}: Readonly<{
	className?: string
	tw?: string
	style?: TakumiStyle
	children?: TakumiChild
}>) {
	return (
		<span className={DEFAULT_CHIP_SLOTS.label({ className })} style={style}>
			{children}
		</span>
	)
}

export const Chip = Object.assign(ChipRoot, {
	Label: ChipLabel,
})

/* -------------------------------------------------------------------------------------------------
 * Alert (backed by @heroui/styles alertVariants)
 * -----------------------------------------------------------------------------------------------*/

const DEFAULT_ALERT_SLOTS = alertVariants()

export interface AlertProps extends AlertVariants {
	readonly className?: string
	readonly style?: TakumiStyle
	readonly children?: TakumiChild
}

function AlertRoot({ status = 'default', className, style, children }: AlertProps) {
	const slots = alertVariants({ status })
	return (
		<div className={slots.base({ className })} style={style}>
			{children}
		</div>
	)
}

function AlertIndicator({
	status = 'accent',
	className,
	style,
	children,
}: Readonly<{
	status?: HeroUiTone
	className?: string
	tw?: string
	style?: TakumiStyle
	children?: TakumiChild
}>) {
	const iconName =
		status === 'danger' || status === 'warning' ? 'alert' : status === 'success' ? 'check' : 'info'
	return (
		<span className={DEFAULT_ALERT_SLOTS.indicator({ className })} style={style}>
			{children ?? <HeroUiIcon name={iconName} size={15} />}
		</span>
	)
}

function AlertContent({
	className,
	style,
	children,
}: Readonly<{
	className?: string
	tw?: string
	style?: TakumiStyle
	children?: TakumiChild
}>) {
	return (
		<div className={DEFAULT_ALERT_SLOTS.content({ className })} style={style}>
			{children}
		</div>
	)
}

function AlertTitle({
	className,
	style,
	children,
}: Readonly<{
	className?: string
	tw?: string
	style?: TakumiStyle
	children?: TakumiChild
}>) {
	return (
		<div className={DEFAULT_ALERT_SLOTS.title({ className })} style={style}>
			{children}
		</div>
	)
}

function AlertDescription({
	className,
	style,
	children,
}: Readonly<{
	className?: string
	tw?: string
	style?: TakumiStyle
	children?: TakumiChild
}>) {
	return (
		<div className={DEFAULT_ALERT_SLOTS.description({ className })} style={style}>
			{children}
		</div>
	)
}

export const Alert = Object.assign(AlertRoot, {
	Indicator: AlertIndicator,
	Content: AlertContent,
	Title: AlertTitle,
	Description: AlertDescription,
})

/* -------------------------------------------------------------------------------------------------
 * Avatar (backed by @heroui/styles avatarVariants)
 * -----------------------------------------------------------------------------------------------*/

const DEFAULT_AVATAR_SLOTS = avatarVariants()

export interface AvatarProps extends AvatarVariants {
	readonly className?: string
	readonly style?: TakumiStyle
	readonly children?: TakumiChild
}

function AvatarRoot({ color, size, variant, className, style, children }: AvatarProps) {
	const slots = avatarVariants({ color, size, variant })
	return (
		<span className={slots.base({ className })} style={style}>
			{children}
		</span>
	)
}

function AvatarImage({
	src,
	alt = '',
	className,
	style,
}: Readonly<{ src: string; alt?: string; className?: string; style?: TakumiStyle }>) {
	return (
		<img
			src={src}
			alt={alt}
			className={DEFAULT_AVATAR_SLOTS.image({ className })}
			style={{ width: '100%', height: '100%', objectFit: 'cover', ...style }}
		/>
	)
}

function AvatarFallback({
	className,
	style,
	children,
}: Readonly<{
	className?: string
	tw?: string
	style?: TakumiStyle
	children?: TakumiChild
}>) {
	return (
		<span className={DEFAULT_AVATAR_SLOTS.fallback({ className })} style={style}>
			{children}
		</span>
	)
}

export const Avatar = Object.assign(AvatarRoot, {
	Image: AvatarImage,
	Fallback: AvatarFallback,
})

/* -------------------------------------------------------------------------------------------------
 * Separator & Kbd
 * -----------------------------------------------------------------------------------------------*/

export interface SeparatorProps extends SeparatorVariants {
	readonly className?: string
	readonly style?: TakumiStyle
}

export function Separator({ orientation = 'horizontal', className, style }: SeparatorProps) {
	return (
		<div
			data-orientation={orientation}
			className={separatorVariants({ orientation, className })}
			style={style}
		/>
	)
}

export interface KbdProps extends KbdVariants {
	readonly className?: string
	readonly style?: TakumiStyle
	readonly children?: TakumiChild
}

export function Kbd({ variant, className, style, children }: KbdProps) {
	const slots = kbdVariants({ variant })
	return (
		<kbd className={slots.base({ className })} style={style}>
			{children}
		</kbd>
	)
}

/* -------------------------------------------------------------------------------------------------
 * Meter (backed by @heroui/styles meterVariants)
 * -----------------------------------------------------------------------------------------------*/

const DEFAULT_METER_SLOTS = meterVariants()

export interface MeterProps extends MeterVariants {
	readonly className?: string
	readonly style?: TakumiStyle
	readonly children?: TakumiChild
}

function MeterRoot({ color, size, className, style, children }: MeterProps) {
	const slots = meterVariants({ color, size })
	return (
		<div className={slots.base({ className })} style={style}>
			{children}
		</div>
	)
}

function MeterTrack({
	className,
	style,
	children,
}: Readonly<{
	className?: string
	tw?: string
	style?: TakumiStyle
	children?: TakumiChild
}>) {
	return (
		<div className={DEFAULT_METER_SLOTS.track({ className })} style={style}>
			{children}
		</div>
	)
}

function MeterFill({
	percentage,
	className,
	style,
}: Readonly<{ percentage: number; className?: string; tw?: string; style?: TakumiStyle }>) {
	const clamped = Math.max(0, Math.min(100, Number.isFinite(percentage) ? percentage : 0))
	const fillClass = DEFAULT_METER_SLOTS.fill
	return <div className={fillClass({ className })} style={{ width: `${clamped}%`, ...style }} />
}

export const Meter = Object.assign(MeterRoot, {
	Track: MeterTrack,
	Fill: MeterFill,
})
