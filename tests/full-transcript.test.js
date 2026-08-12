const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  buildSrtForTranscriptsAbsolute,
} = require('../src/main/srt');
const {
  buildFullTranscriptCsv,
  writeFullTranscriptOutputs,
} = require('../src/main/full-transcript');
const {
  pickExportSettings,
  validateAndNormalizeExportPatch,
} = require('../src/main/export-settings');

const SAMPLE = [
  {
    track: 2,
    label: 'マイク1',
    start_sec: 10.5,
    end_sec: 12,
    text: 'やあ',
  },
  {
    track: 3,
    label: 'マイク2',
    start_sec: 11,
    end_sec: 11.5,
    text: 'はい',
  },
];

test('buildSrtForTranscriptsAbsolute keeps absolute times without labels by default', () => {
  const srt = buildSrtForTranscriptsAbsolute(SAMPLE);
  assert.match(srt, /00:00:10,500 --> 00:00:12,000/);
  assert.match(srt, /^やあ$/m);
  assert.doesNotMatch(srt, /\[マイク1\]/);
});

test('buildFullTranscriptCsv uses Resolve-style timecode', () => {
  const csv = buildFullTranscriptCsv(SAMPLE, { fps: 60 });
  assert.match(csv, /^Timecode In,Timecode Out,Track,Label,Text/m);
  assert.match(csv, /00:00:10:30/);
  assert.match(csv, /マイク1/);
});

test('export settings default full srt on and csv off', () => {
  const picked = pickExportSettings({ output_dir: 'D:/out' });
  assert.equal(picked.export_full_srt, true);
  assert.equal(picked.export_full_csv, false);
  const next = validateAndNormalizeExportPatch(picked, {
    export_full_srt: false,
    export_full_csv: true,
  });
  assert.equal(next.export_full_srt, false);
  assert.equal(next.export_full_csv, true);
});

test('writeFullTranscriptOutputs uses title folder and track names', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-full-tx-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const result = writeFullTranscriptOutputs({
    job: {
      id: 'jobabc',
      export_title: 'TestShow',
      source: { path: path.join(root, 'stream.mkv') },
      settings_snapshot: {
        track_names: { 2: 'mic1', 3: 'mic2' },
        track_labels: { 2: 'マイク1', 3: 'マイク2' },
      },
      media: { fps: 60 },
    },
    transcripts: [
      ...SAMPLE,
      {
        track: 1,
        label: 'ゲーム音',
        start_sec: 10,
        end_sec: 11,
        text: 'BGM',
      },
    ],
    exportConfig: {
      output_dir: root,
      export_full_csv: true,
      resolve_fps: 60,
    },
  });

  assert.equal(result.title, 'TestShow');
  assert.equal(result.paths.srt_tracks.length, 2);
  assert.match(result.paths.srt_tracks[0].path, /TestShow[/\\]source_full_mic1\.srt$/);
  assert.match(result.paths.srt_tracks[1].path, /TestShow[/\\]source_full_mic2\.srt$/);
  assert.ok(fs.existsSync(result.paths.srt_tracks[0].path));
  assert.match(fs.readFileSync(result.paths.srt_tracks[0].path, 'utf8'), /やあ/);
  assert.doesNotMatch(fs.readFileSync(result.paths.srt_tracks[0].path, 'utf8'), /BGM/);
  assert.match(result.paths.csv, /source_full\.csv$/);
});
