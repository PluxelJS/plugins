import type { ContainerNode, ImageNode, Node, RgbaImage, TextNode } from '@takumi-rs/helpers'

export type { ContainerNode, ImageNode, Node, RgbaImage, TextNode }

/** Structural fragment flattened by parent Takumi elements and unwrapped by `toTakumiNode`. */
export interface TakumiFragment {
	readonly type: 'fragment'
	readonly children: readonly TakumiNodeValue[]
}

/** Internal serialized SVG child fragment consumed by `<svg>`. */
export interface TakumiSvgPart {
	readonly type: 'svg-fragment'
	readonly markup: string
}

export type TakumiNodeValue = Node | TakumiFragment | TakumiSvgPart
export type TakumiElement = TakumiNodeValue

export type TakumiChild =
	| TakumiElement
	| string
	| number
	| boolean
	| null
	| undefined
	| readonly TakumiChild[]

/** Standalone, zero-React CSS declaration map for Takumi elements (including CSS custom properties). */
export interface TakumiStyle {
	[customProp: `--${string}`]: string | number | undefined
	display?: string
	position?: 'relative' | 'absolute' | 'static' | (string & {})
	inset?: string | number
	top?: string | number
	right?: string | number
	bottom?: string | number
	left?: string | number
	zIndex?: number | string
	boxSizing?: 'border-box' | 'content-box'
	overflow?: 'visible' | 'hidden' | 'clip' | (string & {})
	overflowX?: string
	overflowY?: string
	flex?: string | number
	flexDirection?: 'row' | 'row-reverse' | 'column' | 'column-reverse'
	flexWrap?: 'nowrap' | 'wrap' | 'wrap-reverse'
	flexGrow?: number
	flexShrink?: number
	flexBasis?: string | number
	alignItems?: 'stretch' | 'flex-start' | 'flex-end' | 'center' | 'baseline' | 'start' | 'end'
	alignSelf?: 'auto' | 'stretch' | 'flex-start' | 'flex-end' | 'center' | 'baseline'
	alignContent?: string
	justifyContent?:
		| 'flex-start'
		| 'flex-end'
		| 'center'
		| 'space-between'
		| 'space-around'
		| 'space-evenly'
		| 'start'
		| 'end'
	justifyItems?: string
	justifySelf?: string
	gridTemplateColumns?: string
	gridTemplateRows?: string
	gridColumn?: string
	gridRow?: string
	gap?: string | number
	rowGap?: string | number
	columnGap?: string | number
	width?: string | number
	height?: string | number
	minWidth?: string | number
	maxWidth?: string | number
	minHeight?: string | number
	maxHeight?: string | number
	aspectRatio?: string | number
	margin?: string | number
	marginTop?: string | number
	marginRight?: string | number
	marginBottom?: string | number
	marginLeft?: string | number
	marginInline?: string | number
	marginBlock?: string | number
	padding?: string | number
	paddingTop?: string | number
	paddingRight?: string | number
	paddingBottom?: string | number
	paddingLeft?: string | number
	paddingInline?: string | number
	paddingBlock?: string | number
	color?: string
	background?: string
	backgroundColor?: string
	backgroundImage?: string
	backgroundSize?: string
	backgroundPosition?: string
	backgroundRepeat?: string
	opacity?: number | string
	border?: string
	borderTop?: string
	borderRight?: string
	borderBottom?: string
	borderLeft?: string
	borderWidth?: string | number
	borderStyle?: string
	borderColor?: string
	borderRadius?: string | number
	borderTopLeftRadius?: string | number
	borderTopRightRadius?: string | number
	borderBottomLeftRadius?: string | number
	borderBottomRightRadius?: string | number
	boxShadow?: string
	filter?: string
	backdropFilter?: string
	transform?: string
	transformOrigin?: string
	fontFamily?: string
	fontSize?: string | number
	fontWeight?: number | string
	fontStyle?: 'normal' | 'italic' | 'oblique'
	fontVariantNumeric?: string
	lineHeight?: string | number
	letterSpacing?: string | number
	textAlign?: 'left' | 'right' | 'center' | 'justify' | 'start' | 'end'
	textDecoration?: string
	textTransform?: 'none' | 'uppercase' | 'lowercase' | 'capitalize'
	textOverflow?: 'clip' | 'ellipsis'
	textShadow?: string
	textWrap?: string
	textFit?: string
	whiteSpace?: 'normal' | 'nowrap' | 'pre' | 'pre-wrap' | 'pre-line'
	wordBreak?: 'normal' | 'break-all' | 'keep-all' | 'break-word'
	overflowWrap?: 'normal' | 'break-word' | 'anywhere'
	lineClamp?: number | string
	WebkitLineClamp?: number | string
	objectFit?: 'contain' | 'cover' | 'fill' | 'none' | 'scale-down'
	objectPosition?: string
	verticalAlign?: string
}

export interface TakumiBaseProps {
	readonly key?: string | number | null
	readonly id?: string
	readonly className?: string
	readonly class?: string
	readonly tw?: string
	readonly dir?: 'ltr' | 'rtl'
	readonly lang?: string
	readonly style?: TakumiStyle
	readonly children?: TakumiChild
	readonly [dataOrAria: `data-${string}`]: string | number | boolean | undefined
	readonly [aria: `aria-${string}`]: string | number | boolean | undefined
}

export interface TakumiImgProps extends Omit<TakumiBaseProps, 'children'> {
	readonly src: string | Uint8Array | ArrayBuffer | RgbaImage
	readonly width?: number | string
	readonly height?: number | string
	readonly alt?: string
}

export interface TakumiSvgProps extends TakumiBaseProps {
	readonly xmlns?: string
	readonly viewBox?: string
	readonly width?: number | string
	readonly height?: number | string
	readonly fill?: string
	readonly stroke?: string
	readonly strokeWidth?: number | string
	readonly strokeLinecap?: 'butt' | 'round' | 'square'
	readonly strokeLinejoin?: 'miter' | 'round' | 'bevel'
	readonly fillRule?: 'nonzero' | 'evenodd'
	readonly clipRule?: 'nonzero' | 'evenodd'
	readonly opacity?: number | string
}

export interface TakumiSvgElementProps {
	readonly key?: string | number | null
	readonly children?: TakumiChild
	readonly [attr: string]: unknown
}

export type TakumiComponent<P = Record<string, unknown>> = (
	props: P,
) => TakumiElement | null | undefined

const DEFAULT_STYLE_PRESETS: Readonly<Record<string, Record<string, string | number>>> = {
	div: { display: 'block' },
	section: { display: 'block' },
	article: { display: 'block' },
	header: { display: 'block' },
	footer: { display: 'block' },
	main: { display: 'block' },
	nav: { display: 'block' },
	aside: { display: 'block' },
	p: { display: 'block' },
	h1: { display: 'block', fontWeight: 'bold' },
	h2: { display: 'block', fontWeight: 'bold' },
	h3: { display: 'block', fontWeight: 'bold' },
	h4: { display: 'block', fontWeight: 'bold' },
	h5: { display: 'block', fontWeight: 'bold' },
	h6: { display: 'block', fontWeight: 'bold' },
	strong: { fontWeight: 'bolder' },
	b: { fontWeight: 'bolder' },
	em: { fontStyle: 'italic' },
	i: { fontStyle: 'italic' },
	code: { fontFamily: 'monospace' },
	kbd: { fontFamily: 'monospace' },
	pre: { fontFamily: 'monospace', whiteSpace: 'pre', display: 'block' },
	br: { whiteSpace: 'pre' },
	hr: { display: 'block', borderWidth: 1 },
}

const SVG_CHILD_TAGS = new Set([
	'path',
	'circle',
	'rect',
	'line',
	'polyline',
	'polygon',
	'ellipse',
	'g',
	'defs',
	'linearGradient',
	'radialGradient',
	'stop',
	'clipPath',
	'mask',
	'tspan',
	'use',
	'text',
])

const SVG_KEBAB_ATTRS = new Set([
	'stopColor',
	'stopOpacity',
	'strokeWidth',
	'strokeDasharray',
	'strokeDashoffset',
	'strokeLinecap',
	'strokeLinejoin',
	'strokeMiterlimit',
	'strokeOpacity',
	'fillRule',
	'fillOpacity',
	'clipRule',
	'clipPath',
	'fontFamily',
	'fontSize',
	'fontWeight',
	'textAnchor',
	'dominantBaseline',
	'letterSpacing',
])

const IGNORED_HTML_ATTRS = new Set([
	'children',
	'className',
	'class',
	'id',
	'dir',
	'lang',
	'tw',
	'style',
	'key',
	'ref',
	'src',
	'width',
	'height',
	'alt',
])

const WHITESPACE_ONLY = /^[\t\n\f\r ]*$/

function camelToKebab(name: string): string {
	return name.replaceAll(/([A-Z])/g, '-$1').toLowerCase()
}

function escapeXml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#x27;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
}

function toNumericDim(value: unknown): number | undefined {
	if (typeof value === 'number' && Number.isFinite(value)) return value
	if (typeof value === 'string' && value.trim().length > 0) {
		const parsed = Number(value)
		if (Number.isFinite(parsed)) return parsed
	}
	return undefined
}

function serializeSvgStyle(style: Record<string, unknown>): string {
	const parts: string[] = []
	for (const [k, v] of Object.entries(style)) {
		if (v === undefined || v === null) continue
		const prop = k.startsWith('--') ? k : camelToKebab(k)
		parts.push(`${prop}:${String(v).trim()}`)
	}
	return parts.join(';')
}

function serializeSvgAttrs(props: Record<string, unknown>, includeXmlns: boolean): string {
	let out = includeXmlns && props.xmlns === undefined ? ' xmlns="http://www.w3.org/2000/svg"' : ''
	for (const [rawKey, value] of Object.entries(props)) {
		if (rawKey === 'children' || rawKey === 'key' || rawKey === 'tw' || value == null) continue
		if (typeof value === 'boolean') {
			if (!value) continue
			out += ` ${rawKey}=""`
			continue
		}
		const attrName =
			rawKey === 'className' ? 'class' : SVG_KEBAB_ATTRS.has(rawKey) ? camelToKebab(rawKey) : rawKey
		const serialized =
			rawKey === 'style' && typeof value === 'object'
				? serializeSvgStyle(value as Record<string, unknown>)
				: String(value)
		if (rawKey === 'style' && serialized.length === 0) continue
		out += ` ${attrName}="${escapeXml(serialized)}"`
	}
	return out
}

function serializeSvgChildren(input: unknown): string {
	if (input === null || input === undefined || typeof input === 'boolean') return ''
	if (typeof input === 'string' || typeof input === 'number') return escapeXml(String(input))
	if (Array.isArray(input)) return input.map(serializeSvgChildren).join('')
	if (typeof input === 'object') {
		const candidate = input as Partial<TakumiNodeValue>
		if (candidate.type === 'svg-fragment' && typeof candidate.markup === 'string') {
			return candidate.markup
		}
		if (candidate.type === 'fragment' && Array.isArray(candidate.children)) {
			return candidate.children.map(serializeSvgChildren).join('')
		}
		if (candidate.type === 'image' && typeof candidate.src === 'string') {
			return candidate.src
		}
		if (candidate.type === 'text' && typeof candidate.text === 'string') {
			return escapeXml(candidate.text)
		}
	}
	return ''
}

function collectAttributes(props: Record<string, unknown>): Record<string, string> | undefined {
	let attrs: Record<string, string> | undefined
	for (const [key, value] of Object.entries(props)) {
		if (IGNORED_HTML_ATTRS.has(key) || value === undefined || value === null || value === false) {
			continue
		}
		if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') {
			attrs ??= {}
			attrs[key] = String(value)
		} else if (value === true) {
			attrs ??= {}
			attrs[key] = ''
		}
	}
	return attrs
}

function buildMetadata(tag: string, props: Record<string, unknown>): Record<string, unknown> {
	const meta: Record<string, unknown> = { tagName: tag }
	const className = props.className ?? props.class
	const explicitTw = typeof props.tw === 'string' && props.tw.length > 0 ? props.tw : undefined
	if (typeof className === 'string' && className.length > 0) {
		meta.className = className
		// Forward className to Takumi's built-in Rust Tailwind engine as well so authors can write
		// standard `className="flex gap-2 p-4"` alongside HeroUI classes with zero CSS rebuild and
		// zero `react/no-unknown-property` lint friction on `tw`.
		meta.tw = explicitTw ? `${className} ${explicitTw}` : className
	} else if (explicitTw) {
		meta.tw = explicitTw
	}
	if (typeof props.id === 'string' && props.id.length > 0) meta.id = props.id
	if (props.dir === 'ltr' || props.dir === 'rtl') meta.dir = props.dir
	if (typeof props.lang === 'string' && props.lang.length > 0) meta.lang = props.lang
	if (props.style && typeof props.style === 'object') meta.style = props.style
	const attributes = collectAttributes(props)
	if (attributes) meta.attributes = attributes
	const preset = DEFAULT_STYLE_PRESETS[tag]
	if (preset) meta.preset = preset
	return meta
}

function extractPureText(children: unknown): string | undefined {
	if (children === undefined || children === null || typeof children === 'boolean') {
		return undefined
	}
	if (typeof children === 'string') {
		return WHITESPACE_ONLY.test(children) ? undefined : children
	}
	if (typeof children === 'number') return String(children)
	if (Array.isArray(children)) {
		let acc = ''
		let hasNonEmpty = false
		for (const item of children) {
			if (item === null || item === undefined || typeof item === 'boolean') continue
			if (typeof item === 'string' || typeof item === 'number') {
				const str = String(item)
				acc += str
				if (!WHITESPACE_ONLY.test(str)) hasNonEmpty = true
			} else {
				return undefined
			}
		}
		return hasNonEmpty ? acc : undefined
	}
	return undefined
}

function flattenToNodes(input: unknown, out: Node[]): void {
	if (input === null || input === undefined || typeof input === 'boolean') return
	if (typeof input === 'string' || typeof input === 'number') {
		const text = String(input)
		if (text.length === 0) return
		const prev = out.at(-1)
		if (prev && prev.type === 'text' && prev.tagName === undefined && prev.style === undefined) {
			prev.text += text
		} else {
			out.push({ type: 'text', text })
		}
		return
	}
	if (Array.isArray(input)) {
		for (const item of input) flattenToNodes(item, out)
		return
	}
	if (typeof input === 'object') {
		const candidate = input as Partial<TakumiNodeValue>
		if (candidate.type === 'fragment' && Array.isArray(candidate.children)) {
			for (const child of candidate.children) flattenToNodes(child, out)
			return
		}
		if (candidate.type === 'container' || candidate.type === 'text' || candidate.type === 'image') {
			out.push(candidate as Node)
		}
	}
}

function flattenFragmentChildren(input: unknown, out: TakumiNodeValue[]): void {
	if (input === null || input === undefined || typeof input === 'boolean') return
	if (typeof input === 'string' || typeof input === 'number') {
		out.push({ type: 'text', text: String(input) })
		return
	}
	if (Array.isArray(input)) {
		for (const item of input) flattenFragmentChildren(item, out)
		return
	}
	if (typeof input === 'object') {
		const candidate = input as Partial<TakumiNodeValue>
		if (candidate.type === 'fragment' && Array.isArray(candidate.children)) {
			for (const child of candidate.children) flattenFragmentChildren(child, out)
			return
		}
		if (
			candidate.type === 'container' ||
			candidate.type === 'text' ||
			candidate.type === 'image' ||
			candidate.type === 'svg-fragment'
		) {
			out.push(candidate as TakumiNodeValue)
		}
	}
}

export function isTakumiFragment(value: unknown): value is TakumiFragment {
	return (
		typeof value === 'object' && value !== null && (value as { type?: unknown }).type === 'fragment'
	)
}

/** Normalize any Takumi JSX return value into a single concrete Takumi `Node` ready for `renderInWorker`. */
export function toTakumiNode(element: TakumiElement | null | undefined): Node {
	if (!element) return { type: 'container', children: [] }
	if (element.type === 'container' || element.type === 'text' || element.type === 'image') {
		return element
	}
	if (element.type === 'fragment') {
		const nodes: Node[] = []
		flattenToNodes(element, nodes)
		if (nodes.length === 1 && nodes[0]) return nodes[0]
		return { type: 'container', children: nodes }
	}
	return { type: 'container', children: [] }
}

/** Fragment helper supporting both HTML nodes and SVG child lists. */
export function Fragment(props: Readonly<{ children?: TakumiChild }>): TakumiFragment {
	const children: TakumiNodeValue[] = []
	flattenFragmentChildren(props.children, children)
	return { type: 'fragment', children }
}

/** Automatic JSX factory emitting plain structured-cloneable Takumi `Node` trees directly. */
export function jsx(
	type: string | TakumiComponent<any>,
	props: Record<string, unknown> | null | undefined,
): TakumiElement {
	const resolvedProps = props ?? {}
	if (typeof type === 'function') {
		const result = type(resolvedProps)
		return result ?? { type: 'fragment', children: [] }
	}

	if (SVG_CHILD_TAGS.has(type)) {
		const attrs = serializeSvgAttrs(resolvedProps, false)
		const inner = serializeSvgChildren(resolvedProps.children)
		return {
			type: 'svg-fragment',
			markup: inner.length > 0 ? `<${type}${attrs}>${inner}</${type}>` : `<${type}${attrs}/>`,
		}
	}

	if (type === 'svg') {
		const attrs = serializeSvgAttrs(resolvedProps, true)
		const inner = serializeSvgChildren(resolvedProps.children)
		const meta = buildMetadata('svg', resolvedProps)
		const width = toNumericDim(resolvedProps.width)
		const height = toNumericDim(resolvedProps.height)
		const node: ImageNode = {
			...(meta as Partial<ImageNode>),
			type: 'image',
			src: `<svg${attrs}>${inner}</svg>`,
			...(width !== undefined ? { width } : {}),
			...(height !== undefined ? { height } : {}),
		}
		return node
	}

	if (type === 'img') {
		const src = resolvedProps.src
		if (
			typeof src !== 'string' &&
			!(src instanceof Uint8Array) &&
			!(src instanceof ArrayBuffer) &&
			!(typeof src === 'object' && src !== null && 'data' in src)
		) {
			throw new TypeError('Takumi <img> element requires a valid src prop')
		}
		const meta = buildMetadata('img', resolvedProps)
		const width = toNumericDim(resolvedProps.width)
		const height = toNumericDim(resolvedProps.height)
		const node: ImageNode = {
			...(meta as Partial<ImageNode>),
			type: 'image',
			src: src as ImageNode['src'],
			...(width !== undefined ? { width } : {}),
			...(height !== undefined ? { height } : {}),
		}
		return node
	}

	if (type === 'br') {
		const meta = buildMetadata('br', resolvedProps)
		return {
			...(meta as Partial<TextNode>),
			type: 'text',
			text: '\n',
		}
	}

	const meta = buildMetadata(type, resolvedProps)
	const pureText = extractPureText(resolvedProps.children)
	if (pureText !== undefined) {
		return {
			...(meta as Partial<TextNode>),
			type: 'text',
			text: pureText,
		}
	}

	const children: Node[] = []
	flattenToNodes(resolvedProps.children, children)
	const container: ContainerNode = {
		...(meta as Partial<ContainerNode>),
		type: 'container',
		...(children.length > 0 ? { children } : {}),
	}
	return container
}

export const jsxs = jsx
export const jsxDEV = jsx

export namespace JSX {
	export type Element = TakumiElement
	export type ElementType =
		| keyof IntrinsicElements
		| ((props: any) => TakumiElement | null | undefined)
	export interface IntrinsicAttributes {
		readonly key?: string | number | null
	}
	export interface ElementChildrenAttribute {
		children: unknown
	}
	export interface IntrinsicElements {
		div: TakumiBaseProps
		span: TakumiBaseProps
		p: TakumiBaseProps
		section: TakumiBaseProps
		article: TakumiBaseProps
		header: TakumiBaseProps
		footer: TakumiBaseProps
		main: TakumiBaseProps
		nav: TakumiBaseProps
		aside: TakumiBaseProps
		h1: TakumiBaseProps
		h2: TakumiBaseProps
		h3: TakumiBaseProps
		h4: TakumiBaseProps
		h5: TakumiBaseProps
		h6: TakumiBaseProps
		strong: TakumiBaseProps
		b: TakumiBaseProps
		em: TakumiBaseProps
		i: TakumiBaseProps
		code: TakumiBaseProps
		kbd: TakumiBaseProps
		pre: TakumiBaseProps
		blockquote: TakumiBaseProps
		ul: TakumiBaseProps
		ol: TakumiBaseProps
		li: TakumiBaseProps
		hr: TakumiBaseProps
		br: Omit<TakumiBaseProps, 'children'>
		img: TakumiImgProps
		svg: TakumiSvgProps
		path: TakumiSvgElementProps
		circle: TakumiSvgElementProps
		rect: TakumiSvgElementProps
		line: TakumiSvgElementProps
		polyline: TakumiSvgElementProps
		polygon: TakumiSvgElementProps
		ellipse: TakumiSvgElementProps
		g: TakumiSvgElementProps
		defs: TakumiSvgElementProps
		linearGradient: TakumiSvgElementProps
		radialGradient: TakumiSvgElementProps
		stop: TakumiSvgElementProps
		clipPath: TakumiSvgElementProps
		mask: TakumiSvgElementProps
		tspan: TakumiSvgElementProps
		use: TakumiSvgElementProps
		text: TakumiSvgElementProps
	}
}
