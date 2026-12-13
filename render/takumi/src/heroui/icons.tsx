/** @jsxImportSource @pluxel/plugin-takumi */
import type { TakumiStyle } from '../jsx-runtime.ts'
import type { HeroUiIconName, HeroUiVerifiedKind } from './types.ts'

export interface HeroUiIconProps {
	readonly name: HeroUiIconName
	readonly size?: number
	readonly className?: string
	readonly style?: TakumiStyle
}

export function HeroUiIcon({ name, size = 14, className, style }: HeroUiIconProps) {
	const common = {
		width: size,
		height: size,
		viewBox: '0 0 24 24',
		fill: 'none',
		stroke: 'currentColor',
		strokeWidth: 2,
		strokeLinecap: 'round' as const,
		strokeLinejoin: 'round' as const,
		className,
		style: { flexShrink: 0, ...style },
	}

	switch (name) {
		case 'play':
			return (
				<svg {...common}>
					<polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none" />
				</svg>
			)
		case 'danmaku':
			return (
				<svg {...common}>
					<rect x="3" y="5" width="18" height="14" rx="3" />
					<line x1="7" y1="10" x2="13" y2="10" />
					<line x1="11" y1="14" x2="17" y2="14" />
				</svg>
			)
		case 'like':
			return (
				<svg {...common}>
					<path d="M7 10v11" />
					<path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
				</svg>
			)
		case 'heart':
			return (
				<svg {...common}>
					<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
				</svg>
			)
		case 'coin':
			return (
				<svg {...common}>
					<circle cx="12" cy="12" r="9" />
					<path d="M9.5 9h5" />
					<path d="M12 9v7" />
					<path d="M9.5 12.5h5" />
				</svg>
			)
		case 'star':
			return (
				<svg {...common}>
					<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
				</svg>
			)
		case 'bookmark':
			return (
				<svg {...common}>
					<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" />
				</svg>
			)
		case 'comment':
			return (
				<svg {...common}>
					<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
				</svg>
			)
		case 'repost':
			return (
				<svg {...common}>
					<path d="m17 2 4 4-4 4" />
					<path d="M3 11v-1a4 4 0 0 1 4-4h14" />
					<path d="m7 22-4-4 4-4" />
					<path d="M21 13v1a4 4 0 0 1-4 4H3" />
				</svg>
			)
		case 'share':
			return (
				<svg {...common}>
					<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
					<polyline points="16 6 12 2 8 6" />
					<line x1="12" y1="2" x2="12" y2="15" />
				</svg>
			)
		case 'eye':
			return (
				<svg {...common}>
					<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
					<circle cx="12" cy="12" r="3" />
				</svg>
			)
		case 'fork':
			return (
				<svg {...common}>
					<circle cx="12" cy="18" r="3" />
					<circle cx="6" cy="6" r="3" />
					<circle cx="18" cy="6" r="3" />
					<path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9" />
					<path d="M12 12v3" />
				</svg>
			)
		case 'issue':
			return (
				<svg {...common}>
					<circle cx="12" cy="12" r="9" />
					<circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
				</svg>
			)
		case 'pr':
			return (
				<svg {...common}>
					<circle cx="6" cy="6" r="3" />
					<circle cx="6" cy="18" r="3" />
					<circle cx="18" cy="18" r="3" />
					<path d="M6 9v6" />
					<path d="M13 6h3a2 2 0 0 1 2 2v7" />
				</svg>
			)
		case 'users':
			return (
				<svg {...common}>
					<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
					<circle cx="9" cy="7" r="4" />
					<path d="M22 21v-2a4 4 0 0 0-3-3.87" />
					<path d="M16 3.13a4 4 0 0 1 0 7.75" />
				</svg>
			)
		case 'live':
			return (
				<svg {...common}>
					<circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" />
					<path d="M16.24 7.76a6 6 0 0 1 0 8.48" />
					<path d="M7.76 16.24a6 6 0 0 1 0-8.48" />
					<path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
					<path d="M4.93 19.07a10 10 0 0 1 0-14.14" />
				</svg>
			)
		case 'flame':
			return (
				<svg {...common}>
					<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z" />
				</svg>
			)
		case 'clock':
			return (
				<svg {...common}>
					<circle cx="12" cy="12" r="9" />
					<polyline points="12 7 12 12 15.5 14" />
				</svg>
			)
		case 'link':
			return (
				<svg {...common}>
					<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
					<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
				</svg>
			)
		case 'tag':
			return (
				<svg {...common}>
					<path d="M12 2H2v10l9.29 9.29a1 1 0 0 0 1.41 0l7.59-7.59a1 1 0 0 0 0-1.41Z" />
					<circle cx="7" cy="7" r="1.5" fill="currentColor" stroke="none" />
				</svg>
			)
		case 'shield':
			return (
				<svg {...common}>
					<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
				</svg>
			)
		case 'alert':
			return (
				<svg {...common}>
					<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
					<line x1="12" y1="9" x2="12" y2="13" />
					<circle cx="12" cy="17" r="1" fill="currentColor" stroke="none" />
				</svg>
			)
		case 'check':
			return (
				<svg {...common}>
					<circle cx="12" cy="12" r="9" />
					<polyline points="8.5 12.5 11 15 16 9.5" />
				</svg>
			)
		case 'info':
			return (
				<svg {...common}>
					<circle cx="12" cy="12" r="9" />
					<line x1="12" y1="16" x2="12" y2="12" />
					<circle cx="12" cy="8" r="1" fill="currentColor" stroke="none" />
				</svg>
			)
		case 'pin':
			return (
				<svg {...common}>
					<path d="M12 22s7-5.6 7-12a7 7 0 1 0-14 0c0 6.4 7 12 7 12z" />
					<circle cx="12" cy="10" r="2.5" />
				</svg>
			)
		case 'image':
			return (
				<svg {...common}>
					<rect x="3" y="3" width="18" height="18" rx="2" />
					<circle cx="8.5" cy="8.5" r="1.5" fill="currentColor" stroke="none" />
					<polyline points="21 15 16 10 5 21" />
				</svg>
			)
		case 'video':
			return (
				<svg {...common}>
					<rect x="2" y="6" width="14" height="12" rx="2" />
					<polygon points="16 10 22 7 22 17 16 14 16 10" />
				</svg>
			)
		case 'globe':
			return (
				<svg {...common}>
					<circle cx="12" cy="12" r="9" />
					<path d="M3 12h18" />
					<path d="M12 3a13 13 0 0 1 0 18" />
					<path d="M12 3a13 13 0 0 0 0 18" />
				</svg>
			)
		case 'code':
			return (
				<svg {...common}>
					<polyline points="16 18 22 12 16 6" />
					<polyline points="8 6 2 12 8 18" />
				</svg>
			)
		case 'scale':
			return (
				<svg {...common}>
					<path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z" />
					<path d="m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z" />
					<path d="M7 21h10" />
					<path d="M12 3v18" />
					<path d="M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2" />
				</svg>
			)
		case 'music':
			return (
				<svg {...common}>
					<path d="M9 18V5l12-2v13" />
					<circle cx="6" cy="18" r="3" />
					<circle cx="18" cy="16" r="3" />
				</svg>
			)
	}
}

export function VerifiedBadge({
	kind,
	size = 15,
}: Readonly<{ kind: HeroUiVerifiedKind; size?: number }>) {
	if (!kind) return null
	const fill =
		kind === 'gold'
			? '#eab308'
			: kind === 'gray'
				? '#9ca3af'
				: kind === 'official'
					? '#16a34a'
					: '#1d9bf0'
	return (
		<svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
			<circle cx="12" cy="12" r="10" fill={fill} />
			<path
				d="M8.5 12.3 10.9 14.7 15.8 9.6"
				stroke="#ffffff"
				strokeWidth="2.4"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	)
}
