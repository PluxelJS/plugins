interface Entry<Parent, Key, Value> {
	readonly parent: Parent
	readonly key: Key
	readonly value: Value
	readonly weight: number
}

/** Bounded by entry count and retained payload. Reads leave the eviction queue alone. */
export class PermissionCache<Parent, Key, Value> {
	private readonly branches = new Map<Parent, Map<Key, Entry<Parent, Key, Value>>>()
	private readonly entries = new Set<Entry<Parent, Key, Value>>()
	private weight = 0

	constructor(
		private readonly limit: number,
		private readonly budget: number,
	) {}

	get(parent: Parent, key: Key): Value | undefined {
		return this.branches.get(parent)?.get(key)?.value
	}

	set(parent: Parent, key: Key, value: Value, weight: number): void {
		const previous = this.branches.get(parent)?.get(key)
		if (previous) this.remove(previous)
		if (weight > this.budget) return
		while (this.entries.size >= this.limit || this.weight + weight > this.budget) {
			const oldest = this.entries.values().next().value
			if (!oldest) break
			this.remove(oldest)
		}
		const entry = { parent, key, value, weight }
		let branch = this.branches.get(parent)
		if (!branch) this.branches.set(parent, (branch = new Map()))
		branch.set(key, entry)
		this.entries.add(entry)
		this.weight += weight
	}

	delete(parent: Parent): void {
		for (const entry of this.branches.get(parent)?.values() ?? []) this.remove(entry)
	}

	deleteKey(parent: Parent, key: Key): void {
		const entry = this.branches.get(parent)?.get(key)
		if (entry) this.remove(entry)
	}

	deleteWhere(match: (parent: Parent, key: Key, value: Value) => boolean): void {
		for (const entry of this.entries) {
			if (match(entry.parent, entry.key, entry.value)) this.remove(entry)
		}
	}

	clear(): void {
		this.branches.clear()
		this.entries.clear()
		this.weight = 0
	}

	private remove(entry: Entry<Parent, Key, Value>): void {
		const branch = this.branches.get(entry.parent)
		if (!branch) return
		branch.delete(entry.key)
		if (branch.size === 0) this.branches.delete(entry.parent)
		this.entries.delete(entry)
		this.weight -= entry.weight
	}
}

export class PermissionReadQueue {
	private readonly waiting: (() => void)[] = []
	private running = 0
	private closed = false

	close(): void {
		this.closed = true
	}

	async run<T>(read: () => Promise<T>): Promise<T> {
		if (this.closed) throw new Error('Permissions read queue has closed')
		if (this.running === 8) {
			if (this.waiting.length >= 128) throw new Error('Permissions read queue is full')
			await new Promise<void>((resolve) => this.waiting.push(resolve))
		} else {
			this.running++
		}
		try {
			if (this.closed) throw new Error('Permissions read queue has closed')
			return await read()
		} finally {
			const next = this.waiting.shift()
			if (next) next()
			else this.running--
		}
	}
}

export function abortable<T>(pending: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
	if (!signal) return pending
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(signal.reason)
		signal.addEventListener('abort', onAbort, { once: true })
		void pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
		if (signal.aborted) onAbort()
	})
}
