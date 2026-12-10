import { decodeBase64Url, encodeBase64Url, equalBytes, randomToken, utf8 } from './crypto.ts'

const PBKDF2_ITERATIONS = 600_000
const SCRYPT_N = 32_768
const SCRYPT_R = 8
const SCRYPT_P = 1
const KEY_LENGTH = 32
const SCRYPT_MAX_MEMORY = 64 * 1024 * 1024
const SALT_BYTES = 16
const MAX_PASSWORD_BYTES = 1_024
const MAX_ACTIVE_HASHES = 4
const MAX_QUEUED_HASHES = 32

type Pbkdf2Record = Readonly<{
	algorithm: 'pbkdf2-sha256'
	iterations: number
	salt: string
	hash: string
}>

type ScryptRecord = Readonly<{
	algorithm: 'scrypt'
	n: number
	r: number
	p: number
	keyLength: number
	salt: string
	hash: string
}>

export type PasswordRecord = Pbkdf2Record | ScryptRecord

export class PasswordInputError extends Error {
	override readonly name = 'PasswordInputError'
	readonly code = 'invalid_password_input'
}

export class PasswordHashBusyError extends Error {
	override readonly name = 'PasswordHashBusyError'
	readonly code = 'password_hash_busy'

	constructor() {
		super('Password verification is temporarily busy')
	}
}

class HashAdmission {
	private active = 0
	private readonly queue: Array<() => void> = []

	async run<T>(operation: () => Promise<T>): Promise<T> {
		await this.acquire()
		try {
			return await operation()
		} finally {
			this.release()
		}
	}

	private acquire(): Promise<void> {
		if (this.active < MAX_ACTIVE_HASHES) {
			this.active += 1
			return Promise.resolve()
		}
		if (this.queue.length >= MAX_QUEUED_HASHES) {
			return Promise.reject(new PasswordHashBusyError())
		}
		return new Promise((resolve) => this.queue.push(resolve))
	}

	private release(): void {
		const next = this.queue.shift()
		if (next) {
			next()
			return
		}
		this.active -= 1
	}
}

const admission = new HashAdmission()

function passwordBytes(password: string): Uint8Array<ArrayBuffer> {
	if (typeof password !== 'string') throw new PasswordInputError('Password must be a string')
	const bytes = utf8.encode(password)
	if (bytes.length === 0 || bytes.length > MAX_PASSWORD_BYTES) {
		throw new PasswordInputError('Password length is outside the supported range')
	}
	return bytes
}

function derive(password: Uint8Array<ArrayBuffer>, record: PasswordRecord): Promise<Uint8Array> {
	return admission.run(async () => {
		const salt = decodeBase64Url(record.salt)
		if (record.algorithm === 'scrypt') {
			// Legacy Node Vault records keep their verifier. Reprovision the account
			// with PBKDF2 before moving a Vault to an engine without native scrypt.
			const scrypt = globalThis.process?.getBuiltinModule?.('node:crypto')?.scrypt
			if (!scrypt) throw new Error('Legacy password credentials require native scrypt.')
			return new Promise<Uint8Array>((resolve, reject) => {
				scrypt(
					password,
					salt,
					KEY_LENGTH,
					{
						N: SCRYPT_N,
						r: SCRYPT_R,
						p: SCRYPT_P,
						maxmem: SCRYPT_MAX_MEMORY,
					},
					(error, key) => {
						if (error) reject(error)
						else resolve(key)
					},
				)
			})
		}
		const key = await crypto.subtle.importKey('raw', password, 'PBKDF2', false, ['deriveBits'])
		return new Uint8Array(
			await crypto.subtle.deriveBits(
				{
					name: 'PBKDF2',
					hash: 'SHA-256',
					iterations: PBKDF2_ITERATIONS,
					salt,
				},
				key,
				KEY_LENGTH * 8,
			),
		)
	})
}

export async function hashPassword(password: string): Promise<Pbkdf2Record> {
	if (password.length < 12)
		throw new PasswordInputError('Password must contain at least 12 characters')
	const bytes = passwordBytes(password)
	const record: Pbkdf2Record = {
		algorithm: 'pbkdf2-sha256',
		iterations: PBKDF2_ITERATIONS,
		salt: randomToken(SALT_BYTES),
		hash: '',
	}
	const hash = await derive(bytes, record)
	return Object.freeze({ ...record, hash: encodeBase64Url(hash) })
}

export async function verifyPassword(password: string, record: PasswordRecord): Promise<boolean> {
	const parsed = parsePasswordRecord(record)
	if (!parsed) return false
	let bytes: Uint8Array<ArrayBuffer>
	try {
		bytes = passwordBytes(password)
	} catch {
		return false
	}
	const actual = await derive(bytes, parsed)
	return equalBytes(decodeBase64Url(parsed.hash), actual)
}

export function parsePasswordRecord(value: unknown): PasswordRecord | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
	const { algorithm, iterations, n, r, p, keyLength, salt, hash } = value as Record<string, unknown>
	if (!validBase64Url(salt, SALT_BYTES) || !validBase64Url(hash, KEY_LENGTH)) return undefined
	if (algorithm === 'pbkdf2-sha256' && iterations === PBKDF2_ITERATIONS)
		return Object.freeze({ algorithm, iterations, salt, hash })
	if (
		algorithm !== 'scrypt' ||
		n !== SCRYPT_N ||
		r !== SCRYPT_R ||
		p !== SCRYPT_P ||
		keyLength !== KEY_LENGTH
	)
		return undefined
	return Object.freeze({
		algorithm: 'scrypt',
		n: SCRYPT_N,
		r: SCRYPT_R,
		p: SCRYPT_P,
		keyLength: KEY_LENGTH,
		salt,
		hash,
	})
}

function validBase64Url(value: unknown, size: number): value is string {
	if (
		typeof value !== 'string' ||
		value.length !== Math.ceil((size * 4) / 3) ||
		!/^[\w-]+$/.test(value)
	)
		return false
	const bytes = decodeBase64Url(value)
	return bytes.length === size && encodeBase64Url(bytes) === value
}

export function normalizeUsername(value: string): string | undefined {
	const normalized = value.trim().toLowerCase()
	return /^[a-z0-9][a-z0-9._@-]{0,63}$/.test(normalized) ? normalized : undefined
}
