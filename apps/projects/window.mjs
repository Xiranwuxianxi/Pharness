// Windowed list range computation (pure, deterministic, no I/O).

function fail(code) {
  throw new Error(code);
}

export function computeWindow(options) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    fail('bad_options');
  }
  const { total, itemHeight, viewportHeight, scrollTop } = options;
  const overscan = options.overscan === undefined ? 3 : options.overscan;

  if (!Number.isInteger(total) || total < 0) fail('bad_total');
  if (!Number.isInteger(itemHeight) || itemHeight <= 0) fail('bad_item_height');
  if (!Number.isInteger(viewportHeight) || viewportHeight <= 0) fail('bad_viewport');
  if (typeof scrollTop !== 'number' || !Number.isFinite(scrollTop) || scrollTop < 0) {
    fail('bad_scroll');
  }
  if (!Number.isInteger(overscan) || overscan < 0) fail('bad_overscan');

  if (total === 0) {
    return { start: 0, end: 0, offsetY: 0, totalHeight: 0, visibleCount: 0 };
  }

  const totalHeight = total * itemHeight;
  const maxScroll = Math.max(0, totalHeight - viewportHeight);
  const clampedScroll = Math.min(Math.max(scrollTop, 0), maxScroll);

  const firstVisible = Math.floor(clampedScroll / itemHeight);
  const visibleCount = Math.min(
    total - firstVisible,
    Math.ceil(viewportHeight / itemHeight) + 1,
  );
  const start = Math.max(0, firstVisible - overscan);
  const end = Math.min(total, firstVisible + visibleCount + overscan);
  const offsetY = start * itemHeight;

  return { start, end, offsetY, totalHeight, visibleCount };
}
