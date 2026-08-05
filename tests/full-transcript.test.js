const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  buildAssForTranscriptsAbsolute,
} = require('../src/main/ass');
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

test('buildAssForTranscriptsAbsolute uses absolute times and labels', () => {
  const ass = buildAssForTranscriptsAbsolute(SAMPLE, {
    trackColors: { 2: '#0ea5e9' },
  });
  assert.match(ass, /\[Script Info\]/);
  assert.match(ass, /Dialogue: 0,0:00:10\.50,0:00:12\.00,Track2/);
  assert.match(ass, /\[マイク1\] やあ/);
  assert.match(ass, /full/i);
});

test('buildSrtForTranscriptsAbsolute keeps absolute times', () => {
  const srt = buildSrtForTranscriptsAbsolute(SAMPLE);
  assert.match(srt, /00:00:10,500 --> 00:00:12,000/);
  assert.match(srt, /\[マイク1\] やあ/);
});

test('buildFullTranscriptCsv uses Resolve-style timecode', () => {
  const csv = buildFullTranscriptCsv(SAMPLE, { fps: 60 });
  assert.match(csv, /^Timecode In,Timecode Out,Track,Label,Text/m);
  assert.match(csv, /00:00:10:30/);
  assert.match(csv, /マイク1/);
});

test('export settings include full srt/csv toggles default false', () => {
  const picked = pickExportSettings({ output_dir: 'D:/out' });
  assert.equal(picked.export_full_srt, false);
  assert.equal(picked.export_full_csv, false);
  const next = validateAndNormalizeExportPatch(picked, {
    export_full_srt: true,
    export_full_csv: true,
  });
  assert.equal(next.export_full_srt, true);
  assert.equal(next.export_full_csv, true);
});

test('writeFullTranscriptOutputs writes ass and optional companions', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-full-tx-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const result = writeFullTranscriptOutputs({
    job: {
      id: 'jobabc',
      source: { path: path.join(root, 'stream.mkv') },
      settings_snapshot: { track_colors: { 2: '#0ea5e9' } },
      media: { fps: 60 },
    },
    transcripts: SAMPLE,
    exportConfig: {
      output_dir: root,
      export_full_srt: true,
      export_full_csv: true,
      resolve_fps: 60,
    },
  });

  assert.ok(result.paths.ass);
  assert.ok(result.paths.srt);
  assert.ok(result.paths.csv);
  assert.match(path.basename(result.paths.ass), /stream_jobabc_source_full\.ass$/);
  assert.ok(fs.existsSync(result.paths.ass));
  assert.match(fs.readFileSync(result.paths.ass, 'utf8'), /やあ/);
});
