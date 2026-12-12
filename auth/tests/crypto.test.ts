import { describe, expect, it, vi } from 'vitest'
import { scryptSync } from 'node:crypto'
import { hashPassword, parsePasswordRecord, verifyPassword } from '../src/password.ts'
import {
	createTotpSecret,
	generateTotpForTesting,
	parseTotpRecord,
	verifyTotp,
} from '../src/totp.ts'

describe('password credentials', () => {
	it('stores a bounded WebCrypto PBKDF2 verifier and compares asynchronously', async () => {
		const record = await hashPassword('correct horse battery staple')
		expect(record).toMatchObject({ algorithm: 'pbkdf2-sha256', iterations: 600_000 })
		expect(JSON.stringify(record)).not.toContain('correct horse')
		expect(parsePasswordRecord(record)).toEqual(record)
		await expect(verifyPassword('correct horse battery staple', record)).resolves.toBe(true)
		await expect(verifyPassword('incorrect password', record)).resolves.toBe(false)
	})

	it('rejects untrusted parameters instead of accepting attacker-selected hashing cost', async () => {
		const record = await hashPassword('a sufficiently long password')
		expect(parsePasswordRecord({ ...record, iterations: 1_073_741_824 })).toBeUndefined()
		expect(parsePasswordRecord({ ...record, hash: 'bad' })).toBeUndefined()
		expect(parsePasswordRecord({ ...record, salt: `${record.salt}=` })).toBeUndefined()
		expect(parsePasswordRecord({ ...record, hash: `${record.hash}=` })).toBeUndefined()
	})

	it('verifies previously written scrypt credentials on Node', async () => {
		const password = 'legacy password 🔒'
		const salt = Buffer.alloc(16, 42)
		const record = {
			algorithm: 'scrypt' as const,
			n: 32_768,
			r: 8,
			p: 1,
			keyLength: 32,
			salt: salt.toString('base64url'),
			hash: scryptSync(password, salt, 32, { N: 32_768, maxmem: 64 * 1024 * 1024 }).toString(
				'base64url',
			),
		}
		expect(parsePasswordRecord(record)).toEqual(record)
		expect(parsePasswordRecord({ ...record, n: 1_073_741_824 })).toBeUndefined()
		await expect(verifyPassword(password, record)).resolves.toBe(true)
		await expect(verifyPassword('wrong', record)).resolves.toBe(false)
	})

	it('hashes and verifies PBKDF2 without Node builtins and rejects legacy scrypt cleanly', async () => {
		const password = 'portable runtime passphrase'
		const salt = Buffer.alloc(16, 7)
		const legacyRecord = {
			algorithm: 'scrypt' as const,
			n: 32_768,
			r: 8,
			p: 1,
			keyLength: 32,
			salt: salt.toString('base64url'),
			hash: scryptSync(password, salt, 32, { N: 32_768, maxmem: 64 * 1024 * 1024 }).toString(
				'base64url',
			),
		}
		const spy = vi.spyOn(process, 'getBuiltinModule').mockImplementation(() => undefined)
		try {
			const record = await hashPassword(password)
			await expect(verifyPassword(password, record)).resolves.toBe(true)
			await expect(verifyPassword('wrong passphrase', record)).resolves.toBe(false)
			await expect(verifyPassword(password, legacyRecord)).rejects.toThrow(
				'Legacy password credentials require native scrypt.',
			)
		} finally {
			spy.mockRestore()
		}
	})
})

describe('TOTP credentials', () => {
	it('matches the RFC SHA-1 vector and prevents counter replay', async () => {
		const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
		const now = 59_000
		const counter = await verifyTotp('287082', { secret, lastAcceptedCounter: -1 }, now)
		expect(counter).toBe(1)
		await expect(
			verifyTotp('287082', { secret, lastAcceptedCounter: counter! }, now),
		).resolves.toBeUndefined()
	})

	it('creates and validates fixed-size authenticator secrets', async () => {
		const secret = createTotpSecret()
		const now = Date.now()
		const token = await generateTotpForTesting(secret, now)
		const counter = await verifyTotp(token, { secret, lastAcceptedCounter: -1 }, now)
		expect(counter).toBeTypeOf('number')
		expect(
			parseTotpRecord({
				algorithm: 'sha1',
				digits: 6,
				period: 30,
				secret,
				lastAcceptedCounter: counter,
			}),
		).toBeDefined()
	})
})
