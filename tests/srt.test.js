const assert = require('node:assert/strict');
const test = require('node:test');
const {
  buildSrtForCandidate,
  buildSrtDocumentsBySpeakerTrack,
  formatSrtTimestamp,
  isGameAudioTrack,
} = require('../src/main/srt');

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

test('isGameAudioTrack detects game labels and unlabeled track 1', () => {
  assert.equal(isGameAudioTrack(1, 'ゲーム音'), true);
  assert.equal(isGameAudioTrack(1, ''), true);
  assert.equal(isGameAudioTrack(1, 'マイク1'), false);
  assert.equal(isGameAudioTrack(2, 'マイク1'), false);
});

test('buildSrtDocumentsBySpeakerTrack splits mics and drops game', () => {
  const docs = buildSrtDocumentsBySpeakerTrack([
    { track: 1, label: 'ゲーム', start_sec: 1, end_sec: 2, text: 'BGM' },
    { track: 2, label: 'マイク1', start_sec: 1.5, end_sec: 2.5, text: 'やあ' },
    { track: 3, label: 'マイク2', start_sec: 3, end_sec: 4, text: 'はい' },
  ]);
  assert.deepEqual(docs.map((item) => item.track), [2, 3]);
  assert.match(docs[0].content, /やあ/);
  assert.doesNotMatch(docs[0].content, /\[マイク1\]/);
  assert.doesNotMatch(docs.map((item) => item.content).join('\n'), /BGM/);
});
