export function createTtlLruCache<V>(maxSize: number, defaultTtlMs: number) {
	const cache = new Map<string, { value: V; expiresAt: number }>();
	const inFlight = new Map<string, Promise<any>>();

	function get(key: string): V | undefined {
		const hit = cache.get(key);
		if (!hit) return undefined;
		if (Date.now() > hit.expiresAt) {
			cache.delete(key);
			return undefined;
		}
		// True LRU recency bump
		cache.delete(key);
		cache.set(key, hit);
		return hit.value;
	}

	function set(key: string, value: V, ttlMs = defaultTtlMs): void {
		if (cache.has(key)) {
			cache.delete(key);
		} else if (cache.size >= maxSize) {
			const now = Date.now();
			for (const [k, v] of cache) {
				if (now > v.expiresAt) cache.delete(k);
			}
			if (cache.size >= maxSize) {
				const oldest = cache.keys().next().value;
				if (oldest !== undefined) cache.delete(oldest);
			}
		}
		cache.set(key, { value, expiresAt: Date.now() + ttlMs });
	}

	async function coalesce<T = V>(key: string, loader: () => Promise<T>): Promise<T> {
		let pending = inFlight.get(key) as Promise<T> | undefined;
		if (!pending) {
			pending = loader().finally(() => {
				inFlight.delete(key);
			});
			inFlight.set(key, pending);
		}
		return pending;
	}

	return { get, set, coalesce };
}
