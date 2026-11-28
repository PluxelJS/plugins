type Words = Map<number, { allow: number; deny: number }>

export const MASK_EMPTY = 0
const INLINE = 1
const DENSE = 2
const SPARSE = 3

/** Keep every instance on the same object layout, independent of representation. */
export class CompactMask {
	constructor(
		readonly kind: 0 | 1 | 2 | 3,
		/** Inline word ID or the base word of the array representation. */
		readonly word0: number,
		readonly allow0: number,
		readonly deny0: number,
		readonly data: Uint32Array | null,
	) {
		Object.freeze(this)
	}
}

export const EMPTY_MASK = new CompactMask(MASK_EMPTY, -1, 0, 0, null)

export function addWord(words: Words, word: number, allow: number, deny: number): void {
	const previous = words.get(word)
	if (previous) {
		previous.allow |= allow
		previous.deny |= deny
	} else if (allow !== 0 || deny !== 0) words.set(word, { allow, deny })
}

export function compactMask(words: Words): CompactMask {
	if (words.size === 0) return EMPTY_MASK
	const ids = [...words.keys()].sort((a, b) => a - b)
	const first = ids[0]!
	if (ids.length === 1) {
		const { allow, deny } = words.get(first)!
		return new CompactMask(INLINE, first, allow >>> 0, deny >>> 0, null)
	}
	const span = ids.at(-1)! - first + 1
	if (2 * span <= 3 * ids.length) {
		const data = new Uint32Array(2 * span)
		for (const [word, { allow, deny }] of words) {
			const offset = 2 * (word - first)
			data[offset] = allow
			data[offset + 1] = deny
		}
		return new CompactMask(DENSE, first, 0, 0, data)
	}

	const data = new Uint32Array(3 * ids.length)
	for (let i = 0; i < ids.length; i++) {
		const word = ids[i]!
		const { allow, deny } = words.get(word)!
		data[i * 3] = word
		data[i * 3 + 1] = allow
		data[i * 3 + 2] = deny
	}
	return new CompactMask(SPARSE, first, 0, 0, data)
}

function sparseOffset(data: Uint32Array, word: number): number {
	if (data.length <= 12) {
		for (let i = 0; i < data.length; i += 3) if (data[i] === word) return i
		return -1
	}
	let left = 0
	let right = ((data.length / 3) >>> 0) - 1
	while (left <= right) {
		const middle = (left + right) >>> 1
		const offset = middle * 3
		const candidate = data[offset]!
		if (word === candidate) return offset
		if (word < candidate) right = middle - 1
		else left = middle + 1
	}
	return -1
}

/** Locate the allow word in an array mask. Deny is the next entry. */
export function maskOffset(mask: CompactMask, data: Uint32Array, word: number): number {
	if (mask.kind === DENSE) {
		const offset = (word - mask.word0) * 2
		return offset >= 0 && offset < data.length ? offset : -1
	}
	if (word < mask.word0) return -1
	const index = sparseOffset(data, word)
	return index < 0 ? -1 : index + 1
}

export function readMaskAllow(mask: CompactMask, word: number): number {
	const data = mask.data
	if (!data) return mask.word0 === word ? mask.allow0 : 0
	const offset = maskOffset(mask, data, word)
	return offset < 0 ? 0 : data[offset]!
}

export function readMaskDeny(mask: CompactMask, word: number): number {
	const data = mask.data
	if (!data) return mask.word0 === word ? mask.deny0 : 0
	const offset = maskOffset(mask, data, word)
	return offset < 0 ? 0 : data[offset + 1]!
}

export function visitMaskWords(
	mask: CompactMask,
	visit: (word: number, allow: number, deny: number) => void,
): void {
	if (mask.kind === INLINE) visit(mask.word0, mask.allow0, mask.deny0)
	if (mask.kind === DENSE) {
		const data = mask.data!
		for (let i = 0; i < data.length; i += 2) visit(mask.word0 + (i >>> 1), data[i]!, data[i + 1]!)
	}
	if (mask.kind === SPARSE) {
		const data = mask.data!
		for (let i = 0; i < data.length; i += 3) visit(data[i]!, data[i + 1]!, data[i + 2]!)
	}
}

export function mergeMasks(masks: readonly CompactMask[]): CompactMask {
	if (masks.length === 1) return masks[0]!
	const words: Words = new Map()
	for (const mask of masks)
		visitMaskWords(mask, (word, allow, deny) => addWord(words, word, allow, deny))
	return compactMask(words)
}
