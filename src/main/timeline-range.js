/**
 * タイムライン上のドラッグ範囲を正規化する（F4）。
 * a / b はどちらが先でもよい。
 */
function normalizeTimelineDragRange(a, b, durationSec, { minLen = 0.5 } = {}) {
  const duration = Number(durationSec);
  if (!Number.isFinite(duration) || duration <= 0) {
    return null;
  }
  let start = Math.min(Number(a), Number(b));
  let end = Math.max(Number(a), Number(b));
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return null;
  }
  start = Math.max(0, Math.min(duration, start));
  end = Math.max(0, Math.min(duration, end));
  if (end < start) {
    const tmp = start;
    start = end;
    end = tmp;
  }
  if (end - start < minLen) {
    return null;
  }
  return {
    start_sec: Math.round(start * 10) / 10,
    end_sec: Math.round(end * 10) / 10,
  };
}

/** ポインタ移動が「クリック」ではなく「ドラッグ」とみなせるか */
function isDragGesture(startClientX, clientX, { thresholdPx = 6 } = {}) {
  return Math.abs(Number(clientX) - Number(startClientX)) >= thresholdPx;
}

module.exports = {
  normalizeTimelineDragRange,
  isDragGesture,
};
