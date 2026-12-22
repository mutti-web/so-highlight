const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ExportQueue } = require('../src/main/export-queue');
const { JobStore } = require('../src/main/job-store');
const { buildVideoFilters } = require('../src/main/exporter');

test('buildVideoFilters keeps source without filter', () => {
  assert.equal(buildVideoFilters({ aspect_ratio: 'source' }), null);
  assert.match(
    buildVideoFilters({ aspect_ratio: '9:16', target_size_9x16: '1080x1920' }),
    /crop=1080:1920/,
  );
});

test('buildExportArgs places -vf before -c:v and appends format=yuv420p', () => {
  const { buildExportArgs } = require('../src/main/exporter');
  const args = buildExportArgs({
    sourcePath: 'C:/in.mkv',
    start: 1,
    duration: 10,
    exportConfig: {
      aspect_ratio: '16:9',
      target_size_16x9: '1920x1080',
      crop_mode: 'center',
      video_crf: 18,
      video_preset: 'medium',
      audio_export_mode: 'copy_selected',
      audio_export_tracks: [2, 3],
    },
    encoder: 'h264_nvenc',
    outputPath: 'C:/out.mkv',
    partialPath: 'C:/out.mkv.partial',
    audioMode: 'copy',
  });
  const vfAt = args.indexOf('-vf');
  const cvAt = args.indexOf('-c:v');
  assert.ok(vfAt >= 0);
  assert.ok(cvAt > vfAt);
  assert.match(args[vfAt + 1], /format=yuv420p$/);
  assert.match(args[vfAt + 1], /crop=1920:1080:\(iw-1920\)\/2:\(ih-1080\)\/2/);
  assert.ok(args.includes('0:a:1?'));
  assert.ok(args.includes('0:a:2?'));
  assert.equal(args.includes('0:a?'), false);
});

test('muxerForExtension maps container extensions', () => {
  const { muxerForExtension } = require('../src/main/exporter');
  assert.equal(muxerForExtension('clip.mkv'), 'matroska');
  assert.equal(muxerForExtension('clip.mp4'), 'mp4');
  assert.equal(muxerForExtension('clip.mov'), 'mov');
  assert.equal(muxerForExtension('clip.bin'), null);
});

test('looksLikeAudioCopyIssue detects DTS copy failures', () => {
  const { looksLikeAudioCopyIssue } = require('../src/main/exporter');
  assert.equal(
    looksLikeAudioCopyIssue('Non-monotonous DTS in output stream 0:1'),
    true,
  );
  assert.equal(looksLikeAudioCopyIssue('CUDA encoder failed'), false);
});

test('summarizeFfmpegError keeps real Error lines over progress spam', () => {
  const { summarizeFfmpegError } = require('../src/main/exporter');
  const stderr = [
    'Input #0, matroska, from source.mkv:',
    '[h264_nvenc @ 0x1] OpenEncodeSessionEx failed: unsupported device (2)',
    'Error initializing output stream 0:0 -- Error while opening encoder',
    'frame=    0 fps=0.0 q=0.0 size=0kB time=00:00:00.00 bitrate=N/A speed=N/A',
    'A elapsed=0:00:00.09',
    'Conversion failed!',
  ].join('\r');
  const summary = summarizeFfmpegError(stderr);
  assert.match(summary, /OpenEncodeSessionEx failed/i);
  assert.match(summary, /Error while opening encoder/i);
  assert.doesNotMatch(summary, /elapsed=/i);
});

test('exportCandidateClip falls back from nvenc to libx264', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-exporter-fb-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { exportCandidateClip } = require('../src/main/exporter');

  const attemptLog = [];
  let attempts = 0;
  const result = await exportCandidateClip({
    ffmpegPath: '/fake/ffmpeg',
    sourcePath: path.join(root, 'source.mkv'),
    candidate: { id: 'c01', start_sec: 1, end_sec: 16, transcripts: [] },
    index: 1,
    jobId: 'job1',
    exportConfig: {
      filename_template: '{source_stem}_{index}.mkv',
      export_overwrite: 'overwrite',
      video_encoder: 'h264_nvenc',
      video_encoder_fallback: true,
      video_crf: 18,
      video_preset: 'medium',
      aspect_ratio: '16:9',
      target_size_16x9: '1920x1080',
      save_transcript_file: false,
    },
    outputDir: root,
    resolvedEncoder: 'h264_nvenc',
    onAttemptFailed: (entry) => attemptLog.push(entry),
    spawnFn: (cmd, args) => {
      attempts += 1;
      const { EventEmitter } = require('node:events');
      const child = new EventEmitter();
      child.stderr = new EventEmitter();
      const encoder = args[args.indexOf('-c:v') + 1];
      process.nextTick(() => {
        if (encoder === 'h264_nvenc') {
          child.stderr.emit(
            'data',
            Buffer.from('[h264_nvenc @ x] OpenEncodeSessionEx failed: unsupported device\rConversion failed!\n'),
          );
          child.emit('close', 1);
          return;
        }
        assert.equal(encoder, 'libx264');
        assert.ok(args.includes('yuv420p'));
        const partial = args[args.length - 1];
        fs.writeFileSync(partial, 'x');
        child.emit('close', 0);
      });
      return child;
    },
  });

  assert.equal(result.encoder, 'libx264');
  assert.equal(attempts, 2);
  assert.equal(attemptLog.length, 1);
  assert.equal(attemptLog[0].encoder, 'h264_nvenc');
  assert.match(attemptLog[0].message, /OpenEncodeSessionEx/i);
});

test('exportCandidateClip retries with AAC when audio copy hits DTS error', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-exporter-aac-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { exportCandidateClip } = require('../src/main/exporter');

  let attempts = 0;
  const result = await exportCandidateClip({
    ffmpegPath: '/fake/ffmpeg',
    sourcePath: path.join(root, 'source.mkv'),
    candidate: { id: 'c01', start_sec: 1, end_sec: 16, transcripts: [] },
    index: 1,
    jobId: 'job1',
    exportConfig: {
      filename_template: '{source_stem}_{index}.mkv',
      export_overwrite: 'overwrite',
      video_encoder: 'libx264',
      video_codec: 'libx264',
      video_crf: 18,
      video_preset: 'medium',
      aspect_ratio: 'source',
      save_transcript_file: false,
    },
    outputDir: root,
    listHardwareEncodersFn: async () => [],
    spawnFn: (cmd, args) => {
      attempts += 1;
      const { EventEmitter } = require('node:events');
      const child = new EventEmitter();
      child.stderr = new EventEmitter();
      process.nextTick(() => {
        if (attempts === 1) {
          child.stderr.emit('data', Buffer.from('Non-monotonous DTS in output stream 0:1\n'));
          child.emit('close', 1);
          return;
        }
        const partial = args[args.length - 1];
        fs.writeFileSync(partial, 'x');
        child.emit('close', 0);
      });
      return child;
    },
  });

  assert.equal(attempts, 2);
  assert.equal(result.audio_mode, 'aac');
  assert.equal(result.audio_fallback, true);
  assert.ok(fs.existsSync(path.join(root, 'source_01.mkv')));
});

test('exportCandidateClip passes -f matroska for .mkv.partial outputs', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-exporter-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { exportCandidateClip } = require('../src/main/exporter');

  let capturedArgs = null;
  await exportCandidateClip({
    ffmpegPath: '/fake/ffmpeg',
    sourcePath: path.join(root, 'source.mkv'),
    candidate: { id: 'c01', start_sec: 1, end_sec: 16, transcripts: [] },
    index: 1,
    jobId: 'job1',
    exportConfig: {
      filename_template: '{source_stem}_{index}.mkv',
      export_overwrite: 'overwrite',
      video_encoder: 'libx264',
      video_codec: 'libx264',
      video_crf: 18,
      video_preset: 'medium',
      aspect_ratio: 'source',
      save_transcript_file: false,
    },
    outputDir: root,
    listHardwareEncodersFn: async () => [],
    spawnFn: (cmd, args) => {
      capturedArgs = args;
      const partial = args[args.length - 1];
      fs.writeFileSync(partial, 'x');
      const { EventEmitter } = require('node:events');
      const child = new EventEmitter();
      child.stderr = new EventEmitter();
      process.nextTick(() => child.emit('close', 0));
      return child;
    },
  });

  assert.ok(capturedArgs.includes('-f'));
  assert.equal(capturedArgs[capturedArgs.indexOf('-f') + 1], 'matroska');
  assert.match(capturedArgs[capturedArgs.length - 1], /\.mkv\.partial$/);
  assert.ok(fs.existsSync(path.join(root, 'source_01.mkv')));
});

test('export queue rejects empty selection and exports selected clips', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-export-'));
  const jobsDir = path.join(root, 'jobs');
  const outDir = path.join(root, 'out');
  fs.mkdirSync(jobsDir);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = new JobStore(jobsDir);
  store.write({
    schema_version: 1,
    id: 'exp001',
    status: 'ready_for_review',
    source: { path: '/tmp/source.mkv' },
    candidates: [
      {
        id: 'c01',
        start_sec: 1,
        end_sec: 16,
        selected: false,
        transcripts: [],
      },
      {
        id: 'c02',
        start_sec: 20,
        end_sec: 40,
        selected: true,
        transcripts: [
          {
            track: 2,
            label: 'マイク1',
            start_sec: 21,
            end_sec: 22,
            text: 'ok',
          },
        ],
      },
    ],
    outputs: [],
    error: null,
    timestamps: {
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      started_at: null,
      finished_at: null,
    },
  });

  const empty = new ExportQueue({
    jobStore: store,
    readAppConfig: () => ({ export: { output_dir: outDir } }),
    resolveFfmpegPath: () => '/fake/ffmpeg',
  });
  store.write({
    ...store.read('exp001'),
    candidates: store.read('exp001').candidates.map((item) => ({
      ...item,
      selected: false,
    })),
  });
  assert.equal(empty.enqueue('exp001').code, 'no_selection');

  store.write({
    ...store.read('exp001'),
    status: 'ready_for_review',
    candidates: [
      {
        id: 'c02',
        start_sec: 20,
        end_sec: 40,
        selected: true,
        transcripts: [],
      },
    ],
  });

  const queue = new ExportQueue({
    jobStore: store,
    readAppConfig: () => ({
      export: {
        output_dir: outDir,
        filename_template: '{source_stem}_{index}.mkv',
        export_overwrite: 'rename',
        video_codec: 'libx264',
        video_crf: 18,
        video_preset: 'medium',
        aspect_ratio: 'source',
        save_transcript_file: false,
      },
    }),
    resolveFfmpegPath: () => '/fake/ffmpeg',
    exportCandidateClipFn: async ({ candidate, index }) => ({
      candidate_id: candidate.id,
      path: path.join(outDir, `clip_${index}.mkv`),
      srt_path: null,
      status: 'success',
    }),
  });

  assert.equal(queue.enqueue('exp001').ok, true);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (store.read('exp001').status === 'completed') {
      break;
    }
  }
  const job = store.read('exp001');
  assert.equal(job.status, 'completed');
  assert.equal(job.outputs.length, 1);
  assert.equal(job.outputs[0].status, 'success');
});

test('export queue completes with partial warning when some clips fail', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-export-partial-'));
  const jobsDir = path.join(root, 'jobs');
  const outDir = path.join(root, 'out');
  fs.mkdirSync(jobsDir);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = new JobStore(jobsDir);
  store.write({
    schema_version: 1,
    id: 'exp-partial',
    status: 'ready_for_review',
    source: { path: '/tmp/source.mkv' },
    candidates: [
      {
        id: 'c01',
        start_sec: 1,
        end_sec: 10,
        selected: true,
        transcripts: [],
      },
      {
        id: 'c02',
        start_sec: 20,
        end_sec: 30,
        selected: true,
        transcripts: [],
      },
    ],
    outputs: [],
    error: null,
    timestamps: {
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      started_at: null,
      finished_at: null,
    },
  });

  const queue = new ExportQueue({
    jobStore: store,
    readAppConfig: () => ({
      export: {
        output_dir: outDir,
        filename_template: '{source_stem}_{index}.mkv',
        export_overwrite: 'rename',
        aspect_ratio: 'source',
        save_transcript_file: false,
      },
    }),
    resolveFfmpegPath: () => '/fake/ffmpeg',
    listHardwareEncodersFn: async () => ['h264_nvenc'],
    exportCandidateClipFn: async ({ candidate, index }) => {
      if (candidate.id === 'c02') {
        throw new Error('boom');
      }
      return {
        candidate_id: candidate.id,
        path: path.join(outDir, `clip_${index}.mkv`),
        srt_path: null,
        status: 'success',
        encoder: 'h264_nvenc',
      };
    },
  });

  assert.equal(queue.enqueue('exp-partial').ok, true);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (store.read('exp-partial').status === 'completed') {
      break;
    }
  }

  const job = store.read('exp-partial');
  assert.equal(job.status, 'completed');
  assert.equal(job.error.code, 'export_partial');
  assert.equal(job.outputs.length, 2);
  assert.equal(job.outputs[0].status, 'success');
  assert.equal(job.outputs[1].status, 'failed');
  assert.equal(job.export_runtime.encoder, 'h264_nvenc');
});

test('export uses live config.export even if settings_snapshot.export differs', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-export-live-'));
  const jobsDir = path.join(root, 'jobs');
  const outDir = path.join(root, 'out');
  fs.mkdirSync(jobsDir);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = new JobStore(jobsDir);
  store.write({
    schema_version: 1,
    id: 'exp-live',
    status: 'ready_for_review',
    source: { path: '/tmp/source.mkv' },
    settings_snapshot: {
      export: {
        aspect_ratio: 'source',
        crop_mode: 'center',
      },
    },
    candidates: [
      {
        id: 'c01',
        start_sec: 1,
        end_sec: 10,
        selected: true,
        transcripts: [],
      },
    ],
    outputs: [],
    error: null,
    timestamps: {
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      started_at: null,
      finished_at: null,
    },
  });

  let seenExportConfig = null;
  const queue = new ExportQueue({
    jobStore: store,
    readAppConfig: () => ({
      export: {
        output_dir: outDir,
        filename_template: '{source_stem}_{index}.mkv',
        export_overwrite: 'rename',
        aspect_ratio: '9:16',
        crop_mode: 'top',
        save_transcript_file: false,
      },
    }),
    resolveFfmpegPath: () => '/fake/ffmpeg',
    exportCandidateClipFn: async ({ exportConfig }) => {
      seenExportConfig = exportConfig;
      return {
        candidate_id: 'c01',
        path: path.join(outDir, 'clip_1.mkv'),
        srt_path: null,
        status: 'success',
      };
    },
  });

  assert.equal(queue.enqueue('exp-live').ok, true);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (store.read('exp-live').status === 'completed') {
      break;
    }
  }

  assert.equal(store.read('exp-live').status, 'completed');
  assert.equal(store.read('exp-live').settings_snapshot.export.aspect_ratio, 'source');
  assert.equal(seenExportConfig.aspect_ratio, '9:16');
  assert.equal(seenExportConfig.crop_mode, 'top');
});

test('export queue rejects unwritable output dir without starting export', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-export-ro-'));
  const jobsDir = path.join(root, 'jobs');
  const outDir = path.join(root, 'out');
  fs.mkdirSync(jobsDir);
  fs.mkdirSync(outDir);
  fs.chmodSync(outDir, 0o555);
  t.after(() => {
    fs.chmodSync(outDir, 0o755);
    fs.rmSync(root, { recursive: true, force: true });
  });

  const store = new JobStore(jobsDir);
  store.write({
    schema_version: 1,
    id: 'exp-ro',
    status: 'ready_for_review',
    source: { path: '/tmp/source.mkv' },
    candidates: [
      {
        id: 'c01',
        start_sec: 1,
        end_sec: 10,
        selected: true,
        transcripts: [],
      },
    ],
    outputs: [],
    error: null,
    timestamps: {
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      started_at: null,
      finished_at: null,
    },
  });

  let exported = false;
  const queue = new ExportQueue({
    jobStore: store,
    readAppConfig: () => ({ export: { output_dir: outDir } }),
    resolveFfmpegPath: () => '/fake/ffmpeg',
    exportCandidateClipFn: async () => {
      exported = true;
      return {
        candidate_id: 'c01',
        path: path.join(outDir, 'clip_1.mkv'),
        srt_path: null,
        status: 'success',
      };
    },
  });

  const result = queue.enqueue('exp-ro');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'output_not_writable');
  assert.match(result.message, /出力先へ書き込めません/);
  assert.equal(store.read('exp-ro').status, 'ready_for_review');
  assert.equal(exported, false);
});
