const assert = require('node:assert/strict');
const test = require('node:test');
const { applyCandidatePatch } = require('../src/main/candidate-patch');
const { refreshJobDescriptions } = require('../src/main/job-descriptions');
const {
  buildPreviewTranscodeArgs,
  parseFfmpegProgress,
} = require('../src/main/preview-media');

test('applyCandidatePatch updates range and selection', () => {
  const candidate = {
    id: 'c01',
    selected: true,
    start_sec: 10,
    end_sec: 20,
  };
  applyCandidatePatch(candidate, {
    selected: false,
    start_sec: 12.5,
    end_sec: 18,
  });
  assert.equal(candidate.selected, false);
  assert.equal(candidate.start_sec, 12.5);
  assert.equal(candidate.end_sec, 18);
});

test('applyCandidatePatch rejects invalid range', () => {
  const candidate = { id: 'c01', start_sec: 10, end_sec: 20, selected: true };
  assert.throws(
    () => applyCandidatePatch(candidate, { start_sec: 20, end_sec: 10 }),
    (error) => error.code === 'invalid_range',
  );
});

test('refreshJobDescriptions rewrites synopsis without reanalyze', () => {
  const job = {
    id: 'job1',
    candidates: [
      {
        id: 'c01',
        transcripts: [
          { text: 'これはとても長い文字起こしの全文で一覧には長すぎるので省略したい内容です' },
          { text: '続きの発話' },
        ],
        description: {
          text: 'c01: これはとても長い文字起こしの全文で一覧には長すぎるので省略したい内容です 続きの発話',
          format: 'stub_joined',
        },
      },
    ],
  };
  const refreshed = refreshJobDescriptions(job, {
    highlight_description: {
      format: 'synopsis',
      id_prefix: true,
      max_chars: 20,
      enabled: true,
    },
  });
  assert.equal(refreshed.candidates[0].description.format, 'synopsis');
  assert.match(refreshed.candidates[0].description.text, /^c01: /);
  assert.ok(refreshed.candidates[0].description.text.includes('…'));
  assert.ok(refreshed.candidates[0].description.text.length < 40);
});

test('buildPreviewTranscodeArgs prefers ultrafast scale for long media', () => {
  const args = buildPreviewTranscodeArgs('/tmp/in.mkv', '/tmp/out.partial.mp4');
  assert.ok(args.includes('libx264') || args.includes('h264_nvenc') || args.includes('h264_qsv') || args.includes('h264_amf'));
  assert.ok(args.includes('ultrafast') || args.includes('p1'));
  assert.ok(args.some((item) => String(item).includes('854')));
  assert.ok(args.includes('-progress'));
});

test('parseFfmpegProgress converts out_time_ms', () => {
  const parsed = parseFfmpegProgress('out_time_ms=5000000\n', 10);
  assert.equal(parsed.currentSec, 5);
  assert.equal(parsed.pct, 50);
});
