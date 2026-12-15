import { describe, expect, it } from 'vitest'
import { DecodeScheduler, waitForDecode } from '../src/decode-scheduler.ts'

describe('DecodeScheduler', () => {
	it('bounds queues per owner and dispatches waiting owners round-robin', async () => {
		const scheduler = new DecodeScheduler(1, 3, 2)
		const firstOwner = scheduler.createOwner()
		const secondOwner = scheduler.createOwner()
		const order: string[] = []
		const firstGate = Promise.withResolvers<void>()
		const first = scheduler.run(firstOwner, new AbortController().signal, async () => {
			order.push('first')
			await firstGate.promise
			return 'first'
		})
		const second = scheduler.run(firstOwner, new AbortController().signal, async () => {
			order.push('second')
			return 'second'
		})
		const third = scheduler.run(firstOwner, new AbortController().signal, async () => {
			order.push('third')
			return 'third'
		})
		await expect(
			scheduler.run(firstOwner, new AbortController().signal, async () => 'overflow'),
		).rejects.toMatchObject({ code: 'decode_busy' })
		const other = scheduler.run(secondOwner, new AbortController().signal, async () => {
			order.push('other')
			return 'other'
		})

		await Promise.resolve()
		firstGate.resolve()
		await expect(Promise.all([first, second, third, other])).resolves.toEqual([
			'first',
			'second',
			'third',
			'other',
		])
		expect(order).toEqual(['first', 'second', 'other', 'third'])
		await scheduler.close(new Error('test complete'))
	})

	it('keeps decode failures intact and normalizes a non-Error cancellation reason', async () => {
		const native = Promise.withResolvers<void>()
		const controller = new AbortController()
		const waiting = waitForDecode(native.promise, controller.signal)
		controller.abort('cancelled')
		await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
		const failure = new Error('decode failed')
		native.reject(failure)
		await expect(waitForDecode(native.promise, new AbortController().signal)).rejects.toBe(failure)
	})

	it('keeps an aborted native decode slot until held work actually settles', async () => {
		const scheduler = new DecodeScheduler(1, 1, 1)
		const owner = scheduler.createOwner()
		const controller = new AbortController()
		const nativeGate = Promise.withResolvers<void>()
		const entered = Promise.withResolvers<void>()
		let secondStarted = false
		const first = scheduler.run(owner, controller.signal, async (hold) => {
			hold(nativeGate.promise)
			entered.resolve()
			await waitForDecode(nativeGate.promise, controller.signal)
		})
		await entered.promise
		const second = scheduler.run(owner, new AbortController().signal, async () => {
			secondStarted = true
		})

		controller.abort(new Error('caller stopped waiting'))
		await expect(first).rejects.toThrow('caller stopped waiting')
		await Promise.resolve()
		expect(secondStarted).toBe(false)

		nativeGate.resolve()
		await second
		expect(secondStarted).toBe(true)
		await scheduler.close(new Error('test complete'))
	})

	it('rejects queued work and waits for held native completion when closed', async () => {
		const scheduler = new DecodeScheduler(1, 1, 1)
		const owner = scheduler.createOwner()
		const nativeGate = Promise.withResolvers<void>()
		const entered = Promise.withResolvers<void>()
		const first = scheduler.run(owner, new AbortController().signal, async (hold) => {
			hold(nativeGate.promise)
			entered.resolve()
		})
		await entered.promise
		await first
		const queued = scheduler.run(owner, new AbortController().signal, async (): Promise<void> => {})
		const close = scheduler.close(new Error('scheduler stopped'))
		let closed = false
		void close.then((): undefined => {
			closed = true
			return undefined
		})

		await expect(queued).rejects.toThrow('scheduler stopped')
		await Promise.resolve()
		expect(closed).toBe(false)
		nativeGate.resolve()
		await close
		expect(closed).toBe(true)
	})
})
