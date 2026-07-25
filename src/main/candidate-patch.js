function applyCandidatePatch(candidate, payload = {}) {
  if (typeof payload.selected === 'boolean') {
    candidate.selected = payload.selected;
  }
  if (payload.start_sec != null) {
    candidate.start_sec = Number(payload.start_sec);
  }
  if (payload.end_sec != null) {
    candidate.end_sec = Number(payload.end_sec);
  }
  if (!(Number(candidate.end_sec) > Number(candidate.start_sec))) {
    const error = new Error('終了時刻は開始より後にしてください');
    error.code = 'invalid_range';
    throw error;
  }
  return candidate;
}

function nextCandidateId(candidates = []) {
  let max = 0;
  for (const item of candidates) {
    const match = /^c(\d+)$/i.exec(String(item?.id || ''));
    if (match) {
      max = Math.max(max, Number(match[1]));
    }
  }
  return `c${String(max + 1).padStart(2, '0')}`;
}

function createManualCandidate(candidates, {
  start_sec,
  end_sec,
  selected = true,
} = {}) {
  const start = Number(start_sec);
  const end = Number(end_sec);
  if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) {
    const error = new Error('終了時刻は開始より後にしてください');
    error.code = 'invalid_range';
    throw error;
  }
  return {
    id: nextCandidateId(candidates),
    start_sec: Math.round(start * 1000) / 1000,
    end_sec: Math.round(end * 1000) / 1000,
    selected: Boolean(selected),
    score: 0,
    volume_peak_dbfs: null,
    volume_mean_dbfs: null,
    transcripts: [],
    description: null,
    manual: true,
  };
}

module.exports = {
  applyCandidatePatch,
  nextCandidateId,
  createManualCandidate,
};
