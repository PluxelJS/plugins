import { sha256 } from '@noble/hashes/sha2.js'

export const utf8 = new TextEncoder()

export function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
	if (left.length !== right.length) return false
	let difference = 0
	for (let index = 0; index < left.length; index++) difference |= left[index]! ^ right[index]!
	return difference === 0
}

export function encodeBase64(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes))
}

export function encodeBase64Url(bytes: Uint8Array): string {
	return encodeBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
	const text = atob(value.replaceAll('-', '+').replaceAll('_', '/'))
	return Uint8Array.from(text, (digit) => digit.charCodeAt(0))
}

export function randomToken(bytes = 32): string {
	return encodeBase64Url(crypto.getRandomValues(new Uint8Array(bytes)))
}

export function digestToken(token: string): string {
	return encodeBase64Url(sha256(utf8.encode(token)))
}

export async function readBoundedText(
	body: ReadableStream<Uint8Array> | null,
	limit: number,
): Promise<string | undefined> {
	if (!body) return undefined
	const reader = body.getReader()
	const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
	let text = ''
	let size = 0
	try {
		for (;;) {
			const chunk = await reader.read()
			if (chunk.done) return text + decoder.decode()
			size += chunk.value.byteLength
			if (size > limit) {
				await reader.cancel('Request body too large')
				return undefined
			}
			text += decoder.decode(chunk.value, { stream: true })
		}
	} finally {
		reader.releaseLock()
	}
}
