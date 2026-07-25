/**
 * ハイライト説明文の生成経路。
 * format で本文生成を差し替え、id_prefix で候補ID接頭を付与する。
 * max_chars であらすじ風に省略する。
 */

const DEFAULT_FORMAT = 'synopsis';
const DEFAULT_MAX_CHARS = 40;
const FORMAT_IDS = ['synopsis', 'stub_joined', 'first_utterance', 'labeled_lines'];

/**
 * @typedef {object} HighlightDescription
 * @property {string} text 説明本文（形式は format に依存。id_prefix 時は `{id}: ` 付き）
 * @property {string} format 生成フォーマットID
 * @property {'whisper_transcripts'} source 元データ
 */

function textsFromTranscripts(candidate) {
  return (candidate?.transcripts || [])
    .map((item) => String(item?.text || '').trim())
    .filter(Boolean);
}

/** 発話テキストを空白結合 */
function formatStubJoined(candidate) {
  return textsFromTranscripts(candidate).join(' ');
}

/** 先頭発話のみ */
function formatFirstUtterance(candidate) {
  return textsFromTranscripts(candidate)[0] || '';
}

/** `[ラベル] 文` を ` / ` 結合 */
function formatLabeledLines(candidate) {
  return (candidate?.transcripts || [])
    .map((item) => {
      const text = String(item?.text || '').trim();
      if (!text) {
        return '';
      }
      const label = String(item?.label || `T${item?.track ?? '?'}`).trim();
      return `[${label}] ${text}`;
    })
    .filter(Boolean)
    .join(' / ');
}

/**
 * あらすじ風: 先頭発話を優先し、なければ結合。
 * 実際の長さ制限は truncateSynopsis 側で行う。
 */
function formatSynopsis(candidate) {
  return formatFirstUtterance(candidate) || formatStubJoined(candidate);
}

const FORMATTERS = {
  synopsis: formatSynopsis,
  stub_joined: formatStubJoined,
  first_utterance: formatFirstUtterance,
  labeled_lines: formatLabeledLines,
};

function resolveFormat(format) {
  if (format && FORMATTERS[format]) {
    return format;
  }
  // 旧設定の互換
  if (format === 'stub_joined') {
    return 'stub_joined';
  }
  return DEFAULT_FORMAT;
}

function resolveMaxChars(maxChars) {
  if (maxChars == null || maxChars === '') {
    return DEFAULT_MAX_CHARS;
  }
  const value = Number(maxChars);
  if (!Number.isFinite(value) || value <= 0) {
    return DEFAULT_MAX_CHARS;
  }
  return Math.min(200, Math.floor(value));
}

/**
 * 句読点や空白付近で切って「…」を付ける。
 * id 接頭辞は呼び出し側で付けるため、ここでは本文のみ。
 */
function truncateSynopsis(text, maxChars = DEFAULT_MAX_CHARS) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  const limit = resolveMaxChars(maxChars);
  if (!normalized || normalized.length <= limit) {
    return normalized;
  }

  const window = normalized.slice(0, limit);
  const breakChars = ['。', '！', '？', '!', '?', '、', '，', ',', ' ', '　'];
  let best = -1;
  let includeBreak = false;
  for (const marker of breakChars) {
    const idx = window.lastIndexOf(marker);
    if (idx > best) {
      best = idx;
      includeBreak = marker === '。' || marker === '！' || marker === '？'
        || marker === '!' || marker === '?';
    }
  }

  let cut;
  if (best >= Math.floor(limit * 0.45)) {
    cut = window.slice(0, includeBreak ? best + 1 : best).trimEnd();
  } else {
    cut = window.trimEnd();
  }
  if (!cut) {
    cut = window.trimEnd();
  }
  return `${cut}…`;
}

function applyIdPrefix(candidate, body, idPrefix) {
  if (!idPrefix) {
    return body;
  }
  const id = String(candidate?.id || '').trim();
  if (!id) {
    return body;
  }
  if (!body) {
    return `${id}:`;
  }
  return `${id}: ${body}`;
}

function buildHighlightDescription(candidate, {
  format = DEFAULT_FORMAT,
  idPrefix = true,
  maxChars = DEFAULT_MAX_CHARS,
} = {}) {
  const resolved = resolveFormat(format);
  const formatter = FORMATTERS[resolved];
  const rawBody = formatter(candidate) || '';
  // synopsis / 既定は省略。全文系 format でも max_chars があれば省略する
  const shouldTruncate = resolved === 'synopsis' || maxChars != null;
  const body = shouldTruncate
    ? truncateSynopsis(rawBody, maxChars)
    : String(rawBody).replace(/\s+/g, ' ').trim();
  return {
    text: applyIdPrefix(candidate, body, idPrefix !== false),
    format: resolved,
    source: 'whisper_transcripts',
  };
}

function attachHighlightDescriptions(candidates, options = {}) {
  return (candidates || []).map((candidate) => ({
    ...candidate,
    description: buildHighlightDescription(candidate, options),
  }));
}

function pickHighlightDescriptionSettings(config = {}) {
  const raw = config.highlight_description || {};
  return {
    format: resolveFormat(raw.format),
    enabled: raw.enabled !== false,
    id_prefix: raw.id_prefix !== false,
    max_chars: resolveMaxChars(raw.max_chars),
  };
}

function validateHighlightDescriptionPatch(current, patch = {}) {
  const next = { ...pickHighlightDescriptionSettings({ highlight_description: current }) };
  if (Object.prototype.hasOwnProperty.call(patch, 'format')) {
    const format = String(patch.format || '').trim();
    if (!FORMATTERS[format]) {
      throw new Error(`未対応の説明文形式です: ${format}`);
    }
    next.format = format;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'enabled')) {
    next.enabled = Boolean(patch.enabled);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'id_prefix')) {
    next.id_prefix = Boolean(patch.id_prefix);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'max_chars')) {
    next.max_chars = resolveMaxChars(patch.max_chars);
  }
  return next;
}

module.exports = {
  DEFAULT_FORMAT,
  DEFAULT_MAX_CHARS,
  FORMAT_IDS,
  FORMATTERS,
  truncateSynopsis,
  buildHighlightDescription,
  attachHighlightDescriptions,
  resolveFormat,
  pickHighlightDescriptionSettings,
  validateHighlightDescriptionPatch,
};
