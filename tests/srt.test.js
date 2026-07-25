const assert = require('node:assert/strict');
const test = require('node:test');
const { buildSrtForCandidate, formatSrtTimestamp } = require('../src/main/srt');

test('builds relative SRT cues with speaker labels', () => {
  assert.equal(formatSrtTimestamp(1.5), '00:00:01,500');
  const srt = buildSrtForCandidate({
    start_sec: 100,
    transcripts: [
      {
        track: 2,
        label: 'マイク1',
        start_sec: 101,
        end_sec: 103,
        text: 'きた',
      },
    ],
  });
  assert.match(srt, /00:00:01,000 --> 00:00:03,000/);
  assert.match(srt, /\[マイク1\] きた/);
});
