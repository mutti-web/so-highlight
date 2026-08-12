const path = require('node:path');
const { formatTimestamp } = require('./export-naming');

const INVALID_PATH_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g;

/**
 * トラック用 name（半角英数と _ のみ）。空なら null。
 */
function slugifyTrackName(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) {
    return null;
  }
  const ascii = raw
    .normalize('NFKD')
    .replace(/[^\x00-\x7F]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');
  // 英字を1つ以上含むこと（日本語ラベルから残った数字だけの "1" は無効）
  if (!ascii || !/[a-z]/.test(ascii)) {
    return null;
  }
  return ascii.slice(0, 32);
}

function normalizeTrackNames(trackNames) {
  const names = {};
  for (const [key, value] of Object.entries(trackNames || {})) {
    const trackNo = Number(key);
    if (!Number.isInteger(trackNo) || trackNo < 1) {
      continue;
    }
    const slug = slugifyTrackName(value);
    if (slug) {
      names[trackNo] = slug;
    }
  }
  return names;
}

/**
 * 表示ラベルや明示 name からファイル名用 slug を決める。
 */
function resolveTrackName(track, {
  trackNames = {},
  trackLabels = {},
} = {}) {
  const key = Number(track) || 1;
  const explicit = trackNames[key] ?? trackNames[String(key)];
  const fromExplicit = slugifyTrackName(explicit);
  if (fromExplicit) {
    return fromExplicit;
  }
  const label = trackLabels[key] ?? trackLabels[String(key)];
  const fromLabel = slugifyTrackName(label);
  if (fromLabel) {
    return fromLabel;
  }
  return `t${key}`;
}

/**
 * 同一ジョブ内で name が被らないようにする。
 * @returns {Map<number, string>}
 */
function resolveUniqueTrackNames(tracks, options = {}) {
  const used = new Map();
  const result = new Map();
  for (const track of tracks) {
    const key = Number(track);
    let base = resolveTrackName(key, options);
    let candidate = base;
    let suffix = 2;
    while ([...used.values()].includes(candidate)) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    used.set(key, candidate);
    result.set(key, candidate);
  }
  return result;
}

function sanitizeExportTitle(title, fallback = 'untitled') {
  let text = String(title || '').trim();
  text = text.replace(INVALID_PATH_CHARS, '_').replace(/\s+/g, ' ').trim();
  text = text.replace(/[. ]+$/g, '');
  if (!text) {
    text = fallback;
  }
  return text.slice(0, 80);
}

function resolveExportTitle(job) {
  const fromJob = sanitizeExportTitle(job?.export_title || '');
  if (job?.export_title && fromJob) {
    return fromJob;
  }
  const stem = path.parse(job?.source?.path || 'source').name;
  return sanitizeExportTitle(stem, 'untitled');
}

function resolveJobExportRoot(outputDir, job) {
  if (!outputDir) {
    throw new Error('出力フォルダが未設定です');
  }
  const title = resolveExportTitle(job);
  return {
    title,
    rootDir: path.join(outputDir, title),
    highlightDir: path.join(outputDir, title, 'highlight'),
  };
}

function formatHighlightIndex(index) {
  return String(Math.max(1, Number(index) || 1)).padStart(2, '0');
}

function highlightClipBaseName(index, startSec) {
  const nn = formatHighlightIndex(index);
  const clock = formatTimestamp(startSec);
  return `${nn}_${clock}`;
}

/**
 * @returns {{ track: number, name: string, path: string }[]}
 */
function mapSpeakerDocsToPaths(docs, {
  dir,
  prefix,
  trackNames = {},
  trackLabels = {},
  ext = '.srt',
}) {
  const tracks = docs.map((doc) => doc.track);
  const nameMap = resolveUniqueTrackNames(tracks, { trackNames, trackLabels });
  return docs.map((doc) => {
    const name = nameMap.get(Number(doc.track)) || `t${doc.track}`;
    return {
      track: doc.track,
      label: doc.label,
      name,
      path: path.join(dir, `${prefix}${name}${ext}`),
      content: doc.content,
    };
  });
}

module.exports = {
  slugifyTrackName,
  normalizeTrackNames,
  resolveTrackName,
  resolveUniqueTrackNames,
  sanitizeExportTitle,
  resolveExportTitle,
  resolveJobExportRoot,
  formatHighlightIndex,
  highlightClipBaseName,
  mapSpeakerDocsToPaths,
};
