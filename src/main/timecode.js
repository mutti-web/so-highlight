/**
 * 秒 ↔ タイムコード（NDF）。Resolve マーカー／ASS 用。
 */

function normalizeFps(fps, fallback = 60) {
  const value = Number(fps);
  if (!Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return value;
}

function secondsToFrameIndex(seconds, fps, fallbackFps = 60) {
  const rate = normalizeFps(fps, fallbackFps);
  const sec = Math.max(0, Number(seconds) || 0);
  return Math.round(sec * rate);
}

function frameIndexToComponents(frameIndex, fps, fallbackFps = 60) {
  const rate = normalizeFps(fps, fallbackFps);
  const framesPerSecond = Math.round(rate);
  const total = Math.max(0, Math.floor(Number(frameIndex) || 0));
  const ff = total % framesPerSecond;
  const totalSeconds = Math.floor(total / framesPerSecond);
  const ss = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const mm = totalMinutes % 60;
  const hh = Math.floor(totalMinutes / 60);
  return { hh, mm, ss, ff, fps: rate, framesPerSecond };
}

function formatTimecodeFromSeconds(seconds, fps, fallbackFps = 60) {
  const frame = secondsToFrameIndex(seconds, fps, fallbackFps);
  const { hh, mm, ss, ff } = frameIndexToComponents(frame, fps, fallbackFps);
  return [
    String(hh).padStart(2, '0'),
    String(mm).padStart(2, '0'),
    String(ss).padStart(2, '0'),
    String(ff).padStart(2, '0'),
  ].join(':');
}

/** ASS は H:MM:SS.cc（センチ秒） */
function formatAssTimestamp(seconds) {
  const totalCs = Math.max(0, Math.round((Number(seconds) || 0) * 100));
  const cs = totalCs % 100;
  const totalSeconds = Math.floor(totalCs / 100);
  const ss = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const mm = totalMinutes % 60;
  const hh = Math.floor(totalMinutes / 60);
  return `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function resolveExportFps(exportConfig = {}, media = null) {
  if (exportConfig.resolve_fps != null && exportConfig.resolve_fps !== 'auto') {
    return normalizeFps(exportConfig.resolve_fps, 60);
  }
  const probed = Number(media?.fps || media?.frame_rate);
  if (Number.isFinite(probed) && probed > 0) {
    return probed;
  }
  return 60;
}

module.exports = {
  normalizeFps,
  secondsToFrameIndex,
  frameIndexToComponents,
  formatTimecodeFromSeconds,
  formatAssTimestamp,
  resolveExportFps,
};
