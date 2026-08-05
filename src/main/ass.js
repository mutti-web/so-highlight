const { formatAssTimestamp } = require('./timecode');

/** ASS PrimaryColour は &HAABBGGRR */
const DEFAULT_TRACK_ASS_COLORS = {
  1: '&H0000FFFF', // yellow
  2: '&H0000FFFF',
  3: '&H00FFFF00', // cyan-ish (BGR)
  4: '&H00FFA0A0',
  5: '&H00A0FFA0',
  6: '&H00FFA0FF',
  7: '&H00A0A0FF',
  8: '&H00FFFFFF',
};

function hexRgbToAssColor(hex) {
  const raw = String(hex || '').replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(raw)) {
    return null;
  }
  const rr = raw.slice(0, 2);
  const gg = raw.slice(2, 4);
  const bb = raw.slice(4, 6);
  return `&H00${bb}${gg}${rr}`.toUpperCase();
}

function assColorForTrack(track, trackColors = {}) {
  const key = String(track);
  const fromProfile = hexRgbToAssColor(trackColors[key] || trackColors[Number(track)]);
  if (fromProfile) {
    return fromProfile;
  }
  return DEFAULT_TRACK_ASS_COLORS[Number(track)] || '&H00FFFFFF';
}

function collectCuesFromCandidates(candidates, { timeMode = 'relative' } = {}) {
  const cues = [];
  for (const candidate of candidates || []) {
    const clipStart = Number(candidate.start_sec) || 0;
    for (const item of candidate.transcripts || []) {
      const absStart = Number(item.start_sec) || 0;
      const absEnd = Math.max(absStart + 0.2, Number(item.end_sec) || absStart + 0.2);
      const start = timeMode === 'absolute' ? absStart : Math.max(0, absStart - clipStart);
      const end = timeMode === 'absolute' ? absEnd : Math.max(start + 0.2, absEnd - clipStart);
      const track = Number(item.track) || 1;
      const label = item.label || `トラック${track}`;
      const text = String(item.text || '').trim();
      if (!text) continue;
      cues.push({
        track,
        start,
        end,
        text: `[${label}] ${text}`,
      });
    }
  }
  cues.sort((left, right) => left.start - right.start || left.track - right.track);
  return cues;
}

function buildAssDocument(cues, {
  trackColors = {},
  title = 'SO Highlight',
} = {}) {
  const tracks = [...new Set(cues.map((cue) => Number(cue.track) || 1))].sort((a, b) => a - b);
  if (tracks.length === 0) {
    tracks.push(1);
  }

  const styleLines = tracks.map((track, index) => {
    const color = assColorForTrack(track, trackColors);
    const alignment = track === 2 ? 2 : (track === 3 ? 1 : 2);
    const marginV = 40 + (index % 3) * 36;
    return `Style: Track${track},Arial,48,${color},&H00000000,&H00000000,&H80000000,1,0,0,0,100,100,0,0,1,2,1,${alignment},20,20,${marginV},1`;
  });

  const dialogue = cues.map((cue) => {
    const track = Number(cue.track) || 1;
    const start = formatAssTimestamp(cue.start);
    const end = formatAssTimestamp(cue.end);
    const safe = String(cue.text).replace(/\r?\n/g, '\\N');
    return `Dialogue: 0,${start},${end},Track${track},,0,0,0,,${safe}`;
  });

  return [
    '[Script Info]',
    `Title: ${title}`,
    'ScriptType: v4.00+',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: None',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...styleLines,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...dialogue,
    '',
  ].join('\n');
}

function buildAssForCandidate(candidate, options = {}) {
  const cues = collectCuesFromCandidates([candidate], { timeMode: 'relative' });
  if (cues.length === 0) {
    return '';
  }
  return buildAssDocument(cues, {
    ...options,
    title: `SO Highlight ${candidate.id || ''}`.trim(),
  });
}

function buildAssForCandidatesAbsolute(candidates, options = {}) {
  const cues = collectCuesFromCandidates(candidates, { timeMode: 'absolute' });
  if (cues.length === 0) {
    return '';
  }
  return buildAssDocument(cues, options);
}

function collectCuesFromTranscripts(transcripts) {
  const cues = [];
  for (const item of transcripts || []) {
    const absStart = Number(item.start_sec) || 0;
    const absEnd = Math.max(absStart + 0.2, Number(item.end_sec) || absStart + 0.2);
    const track = Number(item.track) || 1;
    const label = item.label || `トラック${track}`;
    const text = String(item.text || '').trim();
    if (!text) continue;
    cues.push({
      track,
      start: absStart,
      end: absEnd,
      text: `[${label}] ${text}`,
    });
  }
  cues.sort((left, right) => left.start - right.start || left.track - right.track);
  return cues;
}

function buildAssForTranscriptsAbsolute(transcripts, options = {}) {
  const cues = collectCuesFromTranscripts(transcripts);
  if (cues.length === 0) {
    return '';
  }
  return buildAssDocument(cues, {
    title: 'SO Highlight full',
    ...options,
  });
}

module.exports = {
  DEFAULT_TRACK_ASS_COLORS,
  hexRgbToAssColor,
  assColorForTrack,
  collectCuesFromCandidates,
  collectCuesFromTranscripts,
  buildAssDocument,
  buildAssForCandidate,
  buildAssForCandidatesAbsolute,
  buildAssForTranscriptsAbsolute,
};
