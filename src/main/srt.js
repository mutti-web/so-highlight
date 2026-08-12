const GAME_AUDIO_LABEL_RE = /ゲーム音|ゲーム|game\s*audio|gameplay|\bbgm\b|\bse\b|desktop|システム音|配信音|pc音/i;
const SPEAKER_LABEL_RE = /マイク|mic|cam|カメラ|voice|声|話/i;

function padTime(value) {
  return String(value).padStart(2, '0');
}

function formatSrtTimestamp(seconds) {
  const totalMs = Math.max(0, Math.round(Number(seconds) * 1000));
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${padTime(hours)}:${padTime(minutes)}:${padTime(secs)},${String(ms).padStart(3, '0')}`;
}

function isGameAudioTrack(track, label) {
  const text = String(label || '').trim();
  if (GAME_AUDIO_LABEL_RE.test(text)) {
    return true;
  }
  if (SPEAKER_LABEL_RE.test(text)) {
    return false;
  }
  // ラベルなしのトラック1は OBS のゲーム／デスクトップ想定
  return Number(track) === 1 && !text;
}

function groupTranscriptsBySpeakerTrack(transcripts) {
  const all = new Map();
  for (const item of transcripts || []) {
    const text = String(item.text || '').trim();
    if (!text) continue;
    const track = Number(item.track) || 1;
    if (!all.has(track)) {
      all.set(track, []);
    }
    all.get(track).push(item);
  }
  const speakers = new Map();
  for (const [track, items] of all) {
    const label = items[0]?.label || '';
    if (isGameAudioTrack(track, label)) {
      continue;
    }
    speakers.set(track, items);
  }
  return speakers.size > 0 ? speakers : all;
}

function formatSrtFromCues(cues) {
  if (!cues.length) {
    return '';
  }
  return `${cues.map((cue, index) => (
    `${index + 1}\n${formatSrtTimestamp(cue.start)} --> ${formatSrtTimestamp(cue.end)}\n${cue.text}\n`
  )).join('\n')}\n`;
}

function cueText(item, includeLabel) {
  const text = String(item.text || '').trim();
  if (!includeLabel) {
    return text;
  }
  const label = item.label || `トラック${item.track}`;
  return `[${label}] ${text}`.trim();
}

function buildSrtForCandidate(candidate) {
  const start = Number(candidate.start_sec) || 0;
  const cues = (candidate.transcripts || [])
    .filter((item) => String(item.text || '').trim())
    .map((item) => {
      const relativeStart = Math.max(0, Number(item.start_sec) - start);
      const relativeEnd = Math.max(
        relativeStart + 0.2,
        Number(item.end_sec) - start,
      );
      return {
        start: relativeStart,
        end: relativeEnd,
        text: cueText(item, true),
      };
    });
  return formatSrtFromCues(cues);
}

function buildSrtForTranscriptsAbsolute(transcripts, { includeLabel = false } = {}) {
  const cues = [];
  for (const item of transcripts || []) {
    const text = String(item.text || '').trim();
    if (!text) continue;
    const start = Number(item.start_sec) || 0;
    const end = Math.max(start + 0.2, Number(item.end_sec) || start + 0.2);
    cues.push({
      start,
      end,
      text: cueText(item, includeLabel),
    });
  }
  cues.sort((left, right) => left.start - right.start);
  return formatSrtFromCues(cues);
}

/**
 * Resolve 用: ゲーム音以外をトラック別 SRT にする（1トラック＝1色）。
 * @returns {{ track: number, label: string, content: string }[]}
 */
function buildSrtDocumentsBySpeakerTrack(transcripts, {
  includeLabel = false,
  timeOffset = 0,
} = {}) {
  const groups = groupTranscriptsBySpeakerTrack(transcripts);
  const docs = [];
  const offset = Number(timeOffset) || 0;
  for (const track of [...groups.keys()].sort((left, right) => left - right)) {
    const items = groups.get(track) || [];
    const cues = items.map((item) => {
      const absStart = Number(item.start_sec) || 0;
      const absEnd = Math.max(absStart + 0.2, Number(item.end_sec) || absStart + 0.2);
      return {
        start: Math.max(0, absStart - offset),
        end: Math.max(0.2, absEnd - offset),
        text: cueText(item, includeLabel),
      };
    }).sort((left, right) => left.start - right.start);
    const content = formatSrtFromCues(cues);
    if (!content) continue;
    docs.push({
      track,
      label: String(items[0]?.label || `トラック${track}`),
      content,
    });
  }
  return docs;
}

/** Resolve（Windows）は日本語 SRT を UTF-8 BOM 付きで読むのが安定 */
function withUtf8Bom(text) {
  const body = String(text || '');
  return body.startsWith('\uFEFF') ? body : `\uFEFF${body}`;
}

module.exports = {
  formatSrtTimestamp,
  isGameAudioTrack,
  groupTranscriptsBySpeakerTrack,
  buildSrtForCandidate,
  buildSrtForTranscriptsAbsolute,
  buildSrtDocumentsBySpeakerTrack,
  withUtf8Bom,
};
