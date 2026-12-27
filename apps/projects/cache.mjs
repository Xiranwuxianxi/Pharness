// LRU/TTL cache with version invalidation. Pure module: no timers, no I/O,
// no randomness; the clock is injected via `now`.

function checkKey(key) {
  if (typeof key !== 'string' || key.length === 0) throw new Error('bad_key');
}

function checkValue(value) {
  if (value === undefined) throw new Error('bad_value');
}

function checkVersion(version) {
  if (!Number.isInteger(version) || version < 0) throw new Error('bad_version');
}

export function createCache(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('bad_options');
  }
  const { max = 128, ttlMs = 0, now } = options;
  if (!Number.isInteger(max) || max < 1) throw new Error('bad_max');
  if (!Number.isInteger(ttlMs) || ttlMs < 0) throw new Error('bad_ttl');
  if (typeof now !== 'function') throw new Error('bad_clock');

  // Map iteration order == recency order (oldest first).
  // entry: { value, expiresAt (number | null), version (number | null) }
  const store = new Map();
  const counters = { hits: 0, misses: 0, evictions: 0, expirations: 0 };

  const isExpired = (entry) => entry.expiresAt !== null && now() >= entry.expiresAt;

  function put(key, value, version) {
    const expiresAt = ttlMs > 0 ? now() + ttlMs : null;
    store.delete(key); // re-insert to refresh recency
    store.set(key, { value, expiresAt, version });
    while (store.size > max) {
      const oldest = store.keys().next().value;
      store.delete(oldest);
      counters.evictions++;
    }
  }

  const cache = {
    get(key) {
      checkKey(key);
      const entry = store.get(key);
      if (entry === undefined) {
        counters.misses++;
        return undefined;
      }
      if (isExpired(entry)) {
        store.delete(key);
        counters.expirations++;
        counters.misses++;
        return undefined;
      }
      // refresh recency only (expiry unchanged)
      store.delete(key);
      store.set(key, entry);
      counters.hits++;
      return entry.value;
    },

    set(key, value) {
      checkKey(key);
      checkValue(value);
      put(key, value, null);
      return cache;
    },

    setTagged(key, value, version) {
      checkKey(key);
      checkValue(value);
      checkVersion(version);
      put(key, value, version);
      return cache;
    },

    delete(key) {
      checkKey(key);
      const entry = store.get(key);
      if (entry === undefined) return false;
      store.delete(key);
      return !isExpired(entry);
    },

    clear() {
      store.clear();
    },

    invalidateVersion(version) {
      checkVersion(version);
      let removed = 0;
      for (const [key, entry] of [...store]) {
        if (entry.version !== null && entry.version < version) {
          store.delete(key);
          removed++;
        }
      }
      return removed;
    },

    get size() {
      return store.size;
    },

    stats() {
      return { ...counters };
    },
  };

  return cache;
}
