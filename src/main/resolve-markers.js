const { formatTimecodeFromSeconds, secondsToFrameIndex } = require('./timecode');

const RESOLVE_COLORS = [
  'Blue',
  'Cyan',
  'Green',
  'Yellow',
  'Red',
  'Purple',
  'Orange',
  'Rose',
];

function csvEscape(value) {
  const text = String(value ?? '');
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function markerColorForCandidate(candidate, index, { highScoreThreshold = 0.75 } = {}) {
  const score = Number(candidate.score);
  if (Number.isFinite(score) && score >= highScoreThreshold) {
    return 'Red';
  }
  return RESOLVE_COLORS[index % RESOLVE_COLORS.length];
}

function buildResolveMarkerRows(candidates, { fps = 60 } = {}) {
  return (candidates || []).map((candidate, index) => {
    const start = Number(candidate.start_sec) || 0;
    const end = Math.max(start + (1 / Math.max(1, fps)), Number(candidate.end_sec) || start);
    const name = candidate.id || `c${String(index + 1).padStart(2, '0')}`;
    const comment = [
      candidate.description || '',
      Number.isFinite(Number(candidate.score)) ? `score=${Number(candidate.score).toFixed(3)}` : '',
    ].filter(Boolean).join(' | ');
    return {
      name,
      comment,
      color: markerColorForCandidate(candidate, index),
      startSec: start,
      endSec: end,
      timecodeIn: formatTimecodeFromSeconds(start, fps),
      timecodeOut: formatTimecodeFromSeconds(end, fps),
      frameIn: secondsToFrameIndex(start, fps),
      frameOut: secondsToFrameIndex(end, fps),
    };
  });
}

function buildResolveMarkerCsv(candidates, { fps = 60 } = {}) {
  const rows = buildResolveMarkerRows(candidates, { fps });
  const header = ['Timecode In', 'Timecode Out', 'Name', 'Comment', 'Color'];
  const lines = [header.join(',')];
  for (const row of rows) {
    lines.push([
      csvEscape(row.timecodeIn),
      csvEscape(row.timecodeOut),
      csvEscape(row.name),
      csvEscape(row.comment),
      csvEscape(row.color.toLowerCase()),
    ].join(','));
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Resolve: Timelines > Import > Timeline Markers from EDL
 * 形式は Resolve が吐き出すマーカー EDL に合わせる。
 */
function buildResolveMarkerEdl(candidates, {
  fps = 60,
  title = 'SO Highlight Markers',
} = {}) {
  const rows = buildResolveMarkerRows(candidates, { fps });
  const lines = [
    `TITLE: ${title}`,
    'FCM: NON-DROP FRAME',
    '',
  ];

  rows.forEach((row, index) => {
    const event = String(index + 1).padStart(3, '0');
    const inTc = row.timecodeIn;
    const oneFrameOut = formatTimecodeFromSeconds(
      row.startSec + (1 / Math.max(1, Math.round(fps))),
      fps,
    );
    lines.push(
      `${event}  001      V     C        ${inTc} ${oneFrameOut} ${inTc} ${oneFrameOut}`,
    );
    const note = row.comment ? ` ${row.comment}` : '';
    lines.push(` |C:ResolveColor${row.color} |M:${row.name}${note} |D:1`);
    lines.push('');
  });

  return `${lines.join('\n')}\n`;
}

module.exports = {
  RESOLVE_COLORS,
  markerColorForCandidate,
  buildResolveMarkerRows,
  buildResolveMarkerCsv,
  buildResolveMarkerEdl,
};
