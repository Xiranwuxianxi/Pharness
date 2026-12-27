// Activity digest aggregator — pure module, zero dependencies.

const DAY_MS = 86400000;
const MAX_KEPT = 5000;
const TYPES = new Set(['run_end', 'status', 'decision', 'budget', 'lesson', 'ask']);

function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function isValidEntry(e) {
  return (
    isPlainObject(e) &&
    typeof e.type === 'string' &&
    TYPES.has(e.type) &&
    Number.isInteger(e.created) &&
    isPlainObject(e.data)
  );
}

export function buildDigest({ events, now, windowDays = 7 } = {}) {
  if (!Number.isInteger(now)) throw new Error('bad_now');
  if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > 31) {
    throw new Error('bad_window');
  }
  if (!Array.isArray(events)) throw new Error('bad_events');

  const from = now - windowDays * DAY_MS;

  let skipped = 0;
  const inWindow = []; // {e, idx}
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!isValidEntry(e)) {
      skipped++;
      continue;
    }
    if (e.created >= from && e.created <= now) inWindow.push({ e, idx: i });
  }

  let kept = inWindow;
  let truncated = false;
  if (inWindow.length > MAX_KEPT) {
    truncated = true;
    kept = inWindow
      .slice()
      .sort((a, b) => b.e.created - a.e.created || a.idx - b.idx)
      .slice(0, MAX_KEPT);
  }

  const runs = { total: 0, ok: 0, failed: 0 };
  const items = { done: 0, needsYou: 0 };
  const lessons = { accepted: 0, pending: 0, dismissed: 0 };
  let decisions = 0;
  let budgetEvents = 0;
  let asks = 0;
  const runsByItem = new Map();

  for (const { e } of kept) {
    const d = e.data;
    switch (e.type) {
      case 'run_end':
        runs.total++;
        if (d.status === 'ok') runs.ok++;
        else if (d.status === 'failed') runs.failed++;
        if (Number.isInteger(d.item)) {
          runsByItem.set(d.item, (runsByItem.get(d.item) || 0) + 1);
        }
        break;
      case 'status':
        if (d.to === 'done') items.done++;
        else if (d.to === 'needs_you') items.needsYou++;
        break;
      case 'decision':
        decisions++;
        break;
      case 'budget':
        budgetEvents++;
        break;
      case 'lesson':
        if (d.status === 'accepted') lessons.accepted++;
        else if (d.status === 'pending') lessons.pending++;
        else if (d.status === 'dismissed') lessons.dismissed++;
        break;
      case 'ask':
        asks++;
        break;
    }
  }

  const topItems = [...runsByItem.entries()]
    .map(([item, n]) => ({ item, runs: n }))
    .sort((a, b) => b.runs - a.runs || a.item - b.item)
    .slice(0, 5);

  return {
    window: { from, to: now, days: windowDays },
    runs,
    items,
    decisions,
    budgetEvents,
    lessons,
    asks,
    activeItems: runsByItem.size,
    topItems,
    skipped,
    truncated,
  };
}
