const assert = require('node:assert/strict');
const test = require('node:test');
const {
  formatTimecodeFromSeconds,
  formatAssTimestamp,
  resolveExportFps,
  secondsToFrameIndex,
} = require('../src/main/timecode');
const {
  buildResolveMarkerCsv,
  buildResolveMarkerEdl,
} = require('../src/main/resolve-markers');
const {
  buildAssForCandidate,
  buildAssForCandidatesAbsolute,
} = require('../src/main/ass');

test('formatTimecodeFromSeconds at 60fps', () => {
  assert.equal(formatTimecodeFromSeconds(0, 60), '00:00:00:00');
  assert.equal(formatTimecodeFromSeconds(1.5, 60), '00:00:01:30');
  assert.equal(secondsToFrameIndex(1, 60), 60);
});

test('resolveExportFps defaults to 60', () => {
  assert.equal(resolveExportFps({}), 60);
  assert.equal(resolveExportFps({ resolve_fps: 59.94 }), 59.94);
  assert.equal(resolveExportFps({ resolve_fps: 'auto' }, { fps: 30 }), 30);
});

test('buildResolveMarkerEdl contains ResolveColor and marker name', () => {
  const edl = buildResolveMarkerEdl([
    { id: 'c01', start_sec: 10, end_sec: 25, score: 0.9, description: 'テスト' },
  ], { fps: 60 });
  assert.match(edl, /TITLE:/);
  assert.match(edl, /FCM: NON-DROP FRAME/);
  assert.match(edl, /00:00:10:00/);
  assert.match(edl, /ResolveColorRed/);
  assert.match(edl, /\|M:c01/);
});

test('buildResolveMarkerCsv has expected headers', () => {
  const csv = buildResolveMarkerCsv([
    { id: 'c02', start_sec: 5, end_sec: 8, score: 0.2 },
  ], { fps: 60 });
  assert.match(csv, /^Timecode In,Timecode Out,Name,Comment,Color/m);
  assert.match(csv, /00:00:05:00/);
  assert.match(csv, /c02/);
});

test('formatAssTimestamp uses centiseconds', () => {
  assert.equal(formatAssTimestamp(1.5), '0:00:01.50');
});

test('buildAssForCandidate is clip-relative', () => {
  const ass = buildAssForCandidate({
    id: 'c01',
    start_sec: 100,
    end_sec: 120,
    transcripts: [
      { track: 2, label: 'マイク1', start_sec: 101, end_sec: 103, text: 'やあ' },
    ],
  }, { trackColors: { 2: '#0ea5e9' } });
  assert.match(ass, /\[Script Info\]/);
  assert.match(ass, /Style: Track2/);
  assert.match(ass, /Dialogue: 0,0:00:01\.00,0:00:03\.00,Track2/);
  assert.match(ass, /やあ/);
});

test('buildAssForCandidatesAbsolute keeps source times', () => {
  const ass = buildAssForCandidatesAbsolute([
    {
      id: 'c01',
      start_sec: 100,
      transcripts: [
        { track: 3, label: 'マイク2', start_sec: 101.5, end_sec: 102.5, text: 'はい' },
      ],
    },
  ]);
  assert.match(ass, /Dialogue: 0,0:01:41\.50,0:01:42\.50,Track3/);
});
