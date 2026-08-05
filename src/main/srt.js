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

function buildSrtForCandidate(candidate) {
  const start = Number(candidate.start_sec) || 0;
  const cues = (candidate.transcripts || []).map((item, index) => {
    const relativeStart = Math.max(0, Number(item.start_sec) - start);
    const relativeEnd = Math.max(
      relativeStart + 0.2,
      Number(item.end_sec) - start,
    );
    const label = item.label || `トラック${item.track}`;
    return {
      index: index + 1,
      start: relativeStart,
      end: relativeEnd,
      text: `[${label}] ${item.text || ''}`.trim(),
    };
  });

  if (cues.length === 0) {
    return '';
  }

  return `${cues.map((cue) => (
    `${cue.index}\n${formatSrtTimestamp(cue.start)} --> ${formatSrtTimestamp(cue.end)}\n${cue.text}\n`
  )).join('\n')}\n`;
}

function buildSrtForTranscriptsAbsolute(transcripts) {
  const cues = [];
  for (const item of transcripts || []) {
    const text = String(item.text || '').trim();
    if (!text) continue;
    const start = Number(item.start_sec) || 0;
    const end = Math.max(start + 0.2, Number(item.end_sec) || start + 0.2);
    const label = item.label || `トラック${item.track}`;
    cues.push({
      start,
      end,
      text: `[${label}] ${text}`,
    });
  }
  cues.sort((left, right) => left.start - right.start);
  if (cues.length === 0) {
    return '';
  }
  return `${cues.map((cue, index) => (
    `${index + 1}\n${formatSrtTimestamp(cue.start)} --> ${formatSrtTimestamp(cue.end)}\n${cue.text}\n`
  )).join('\n')}\n`;
}

module.exports = {
  formatSrtTimestamp,
  buildSrtForCandidate,
  buildSrtForTranscriptsAbsolute,
};
