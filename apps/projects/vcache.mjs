// Version-invalidation cache. Pure, sync, zero dependencies.

export function createVersionCache(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('bad_options');
  }
  const { compute, serialize } = options;
  if (typeof compute !== 'function') throw new Error('bad_compute');
  if (serialize !== undefined && typeof serialize !== 'function') {
    throw new Error('bad_serialize');
  }

  let version = 0;
  let value;              // last successfully computed value (kept even when stale)
  let fresh = false;      // true when value is valid for computedVersion
  let computedVersion = -1;
  let text;
  let textFresh = false;  // true when text matches current value
  let computes = 0;
  let serializes = 0;
  let hits = 0;

  const isFresh = () => fresh && computedVersion === version;

  function recompute() {
    const v0 = version; // capture before compute: a bump inside compute keeps the result stale
    fresh = false;      // mark stale up front; a throw leaves cache stale (old value kept, not served)
    const next = compute();
    value = next;
    computedVersion = v0;
    fresh = true;
    textFresh = false;
    computes++;
    return value;
  }

  function get() {
    if (isFresh()) {
      hits++;
      return value;
    }
    return recompute();
  }

  function getText() {
    if (typeof serialize !== 'function') throw new Error('no_serialize');
    if (!isFresh()) recompute(); // internal refresh; does not count as a get() hit
    if (textFresh) return text;
    serializes++;
    const s = serialize(value);
    text = s;
    textFresh = true;
    return text;
  }

  function bump() {
    version++;
    return version;
  }

  function stats() {
    return { computes, serializes, hits };
  }

  return Object.freeze({
    get,
    getText,
    bump,
    stats,
    get version() {
      return version;
    },
  });
}
