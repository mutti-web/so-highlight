const assert = require('node:assert/strict');
const test = require('node:test');

/**
 * renderer の reviewJobStamp と同ロジック（確認画面の過剰再描画防止）。
 */
function reviewJobStamp(job) {
  if (!job) {
    return null;
  }
  const candidateSig = (job.candidates || [])
    .map((item) => [
      item.id,
      item.selected ? 1 : 0,
      item.start_sec,
      item.end_sec,
    ].join(':'))
    .join(',');
  return `${job.status}|${candidateSig}`;
}

test('reviewJobStamp ignores progress-only updates', () => {
  const base = {
    status: 'ready_for_review',
    candidates: [{ id: 'c1', selected: true, start_sec: 1, end_sec: 2 }],
    progress: { pct: 10 },
  };
  const progressed = {
    ...base,
    progress: { pct: 90 },
    timestamps: { updated_at: 'later' },
  };
  assert.equal(reviewJobStamp(base), reviewJobStamp(progressed));
});

test('reviewJobStamp changes when candidates change', () => {
  const a = {
    status: 'ready_for_review',
    candidates: [{ id: 'c1', selected: true, start_sec: 1, end_sec: 2 }],
  };
  const b = {
    status: 'ready_for_review',
    candidates: [{ id: 'c1', selected: false, start_sec: 1, end_sec: 2 }],
  };
  assert.notEqual(reviewJobStamp(a), reviewJobStamp(b));
});
