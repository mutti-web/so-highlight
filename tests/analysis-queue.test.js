const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { AnalysisQueue } = require('../src/main/analysis-queue');
const { JobStore } = require('../src/main/job-store');
const { ensureDefaultProfile } = require('../src/main/profiles');

test('analysis queue moves queued job to ready_for_review', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-analyze-'));
  const jobsDir = path.join(root, 'jobs');
  const profilesDir = path.join(root, 'profiles');
  const cacheDir = path.join(root, 'cache');
  fs.mkdirSync(jobsDir);
  ensureDefaultProfile(profilesDir);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = new JobStore(jobsDir);
  store.write({
    schema_version: 1,
    id: 'jobtest1',
    status: 'queued',
    source: { path: '/tmp/a.mkv', size_bytes: 1, mtime_ms: 1, ext: 'mkv', intake: 'manual' },
    profile_id: 'default',
    media: {
      duration_sec: 30,
      audio_streams: [
        { index: 1 },
        { index: 2 },
        { index: 3 },
      ],
    },
    candidates: [],
    outputs: [],
    error: null,
    timestamps: {
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      started_at: null,
      finished_at: null,
    },
  });

  const queue = new AnalysisQueue({
    jobStore: store,
    profilesDir,
    cacheDir,
    readAppConfig: () => ({
      watch: { default_profile_id: 'default' },
      export: {
        audio_export_mode: 'copy_all',
        video_encode_mode: 'reencode',
        aspect_ratio: 'source',
        crop_mode: 'center',
      },
      whisper: { backend: 'local', model: 'base', language: 'ja' },
      performance: { max_concurrent_analyze: 1 },
    }),
    resolveFfmpegPath: () => '/fake/ffmpeg',
    sidecar: {
      request: async () => ({
        ok: true,
        candidates: [
          {
            id: 'c01',
            start_sec: 1,
            end_sec: 16,
            score: 0.9,
            selected: true,
            transcripts: [],
          },
        ],
      }),
    },
  });

  queue.enqueue('jobtest1');
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (store.read('jobtest1').status === 'ready_for_review') {
      break;
    }
  }

  const job = store.read('jobtest1');
  assert.equal(job.status, 'ready_for_review');
  assert.equal(job.candidates.length, 1);
  assert.equal(job.settings_snapshot.whisper.language, 'ja');
});

test('analysis queue fails when selected track is missing', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-analyze-'));
  const jobsDir = path.join(root, 'jobs');
  const profilesDir = path.join(root, 'profiles');
  const cacheDir = path.join(root, 'cache');
  fs.mkdirSync(jobsDir);
  ensureDefaultProfile(profilesDir);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = new JobStore(jobsDir);
  store.write({
    schema_version: 1,
    id: 'job-missing-track',
    status: 'queued',
    source: { path: '/tmp/a.mkv', size_bytes: 1, mtime_ms: 1, ext: 'mkv', intake: 'manual' },
    profile_id: 'default',
    media: {
      duration_sec: 30,
      audio_streams: [{ index: 1 }],
    },
    candidates: [],
    outputs: [],
    error: null,
    timestamps: {
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      started_at: null,
      finished_at: null,
    },
  });

  const queue = new AnalysisQueue({
    jobStore: store,
    profilesDir,
    cacheDir,
    readAppConfig: () => ({
      watch: { default_profile_id: 'default' },
      export: {
        audio_export_mode: 'copy_all',
        video_encode_mode: 'reencode',
        aspect_ratio: 'source',
        crop_mode: 'center',
      },
      whisper: { backend: 'local', model: 'base', language: 'ja' },
      performance: { max_concurrent_analyze: 1 },
    }),
    resolveFfmpegPath: () => '/fake/ffmpeg',
    resolveFfprobePath: () => '/fake/ffprobe',
    sidecar: {
      request: async () => ({ ok: true, candidates: [] }),
    },
  });

  queue.enqueue('job-missing-track');
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (store.read('job-missing-track').status === 'failed') {
      break;
    }
  }

  const job = store.read('job-missing-track');
  assert.equal(job.status, 'failed');
  assert.match(job.error.message, /指定トラックが存在しません: 2/);
  assert.match(job.error.message, /ファイル内の音声トラック: 1/);
});

test('analysis queue fails when expected_audio_track_count mismatches', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-analyze-'));
  const jobsDir = path.join(root, 'jobs');
  const profilesDir = path.join(root, 'profiles');
  const cacheDir = path.join(root, 'cache');
  fs.mkdirSync(jobsDir);
  ensureDefaultProfile(profilesDir);
  const { updateProfile } = require('../src/main/profiles');
  updateProfile(profilesDir, {
    expected_audio_track_count: 4,
    analysis_audio_tracks: [1],
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = new JobStore(jobsDir);
  store.write({
    schema_version: 1,
    id: 'job-expected-count',
    status: 'queued',
    source: { path: '/tmp/a.mkv', size_bytes: 1, mtime_ms: 1, ext: 'mkv', intake: 'manual' },
    profile_id: 'default',
    media: {
      duration_sec: 30,
      audio_streams: [{ index: 1 }, { index: 2 }],
    },
    candidates: [],
    outputs: [],
    error: null,
    timestamps: {
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      started_at: null,
      finished_at: null,
    },
  });

  const queue = new AnalysisQueue({
    jobStore: store,
    profilesDir,
    cacheDir,
    readAppConfig: () => ({
      watch: { default_profile_id: 'default' },
      export: {
        audio_export_mode: 'copy_all',
        video_encode_mode: 'reencode',
        aspect_ratio: 'source',
        crop_mode: 'center',
      },
      whisper: { backend: 'local', model: 'base', language: 'ja' },
      performance: { max_concurrent_analyze: 1 },
    }),
    resolveFfmpegPath: () => '/fake/ffmpeg',
    resolveFfprobePath: () => '/fake/ffprobe',
    sidecar: {
      request: async () => ({ ok: true, candidates: [] }),
    },
  });

  queue.enqueue('job-expected-count');
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (store.read('job-expected-count').status === 'failed') {
      break;
    }
  }

  const job = store.read('job-expected-count');
  assert.equal(job.status, 'failed');
  assert.match(job.error.message, /音声トラック数が想定と異なります/);
  assert.match(job.error.message, /expected=4/);
  assert.match(job.error.message, /actual=2/);
});

test('analysis queue re-probes when media is missing', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-analyze-'));
  const jobsDir = path.join(root, 'jobs');
  const profilesDir = path.join(root, 'profiles');
  const cacheDir = path.join(root, 'cache');
  fs.mkdirSync(jobsDir);
  ensureDefaultProfile(profilesDir);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = new JobStore(jobsDir);
  store.write({
    schema_version: 1,
    id: 'job-reprobe',
    status: 'queued',
    source: { path: '/tmp/a.mkv', size_bytes: 1, mtime_ms: 1, ext: 'mkv', intake: 'manual' },
    profile_id: 'default',
    media: null,
    candidates: [],
    outputs: [],
    error: null,
    timestamps: {
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      started_at: null,
      finished_at: null,
    },
  });

  const queue = new AnalysisQueue({
    jobStore: store,
    profilesDir,
    cacheDir,
    readAppConfig: () => ({
      watch: { default_profile_id: 'default' },
      export: {
        audio_export_mode: 'copy_all',
        video_encode_mode: 'reencode',
        aspect_ratio: 'source',
        crop_mode: 'center',
      },
      whisper: { backend: 'local', model: 'base', language: 'ja' },
      performance: { max_concurrent_analyze: 1 },
    }),
    resolveFfmpegPath: () => '/fake/ffmpeg',
    resolveFfprobePath: () => '/fake/ffprobe',
    probeMediaFileFn: async () => ({
      ok: true,
      media: {
        duration_sec: 30,
        audio_streams: [
          { index: 1 },
          { index: 2 },
          { index: 3 },
        ],
      },
    }),
    sidecar: {
      request: async () => ({
        ok: true,
        candidates: [{ id: 'c01', start_sec: 1, end_sec: 16, score: 1, selected: true, transcripts: [] }],
      }),
    },
  });

  queue.enqueue('job-reprobe');
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (store.read('job-reprobe').status === 'ready_for_review') {
      break;
    }
  }

  const job = store.read('job-reprobe');
  assert.equal(job.status, 'ready_for_review');
  assert.equal(job.media.audio_streams.length, 3);
});

test('analysis queue cancel marks queued job cancelled without sidecar', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-cancel-q-'));
  const jobsDir = path.join(root, 'jobs');
  const profilesDir = path.join(root, 'profiles');
  const cacheDir = path.join(root, 'cache');
  fs.mkdirSync(jobsDir);
  ensureDefaultProfile(profilesDir);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = new JobStore(jobsDir);
  store.write({
    schema_version: 1,
    id: 'job-cancel-q',
    status: 'queued',
    source: { path: '/tmp/a.mkv', size_bytes: 1, mtime_ms: 1, ext: 'mkv', intake: 'manual' },
    profile_id: 'default',
    media: {
      duration_sec: 30,
      audio_streams: [{ index: 1 }],
    },
    candidates: [],
    outputs: [],
    error: null,
    timestamps: {
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      started_at: null,
      finished_at: null,
    },
  });

  let requestCount = 0;
  const queue = new AnalysisQueue({
    jobStore: store,
    profilesDir,
    cacheDir,
    readAppConfig: () => ({
      watch: { default_profile_id: 'default' },
      export: {},
      whisper: { backend: 'local', model: 'base', language: 'ja' },
      performance: { max_concurrent_analyze: 1 },
    }),
    resolveFfmpegPath: () => '/fake/ffmpeg',
    sidecar: {
      request: async () => {
        requestCount += 1;
        return { ok: true, candidates: [] };
      },
      abort: () => {
        throw new Error('should not abort queued-only cancel before pump');
      },
    },
    maxConcurrent: 0,
  });

  queue.enqueue('job-cancel-q');
  const result = queue.cancel('job-cancel-q');
  assert.equal(result.ok, true);
  assert.equal(result.aborted, false);
  assert.equal(store.read('job-cancel-q').status, 'cancelled');
  assert.equal(requestCount, 0);
});

test('analysis queue cancel aborts running sidecar and marks cancelled', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-cancel-r-'));
  const jobsDir = path.join(root, 'jobs');
  const profilesDir = path.join(root, 'profiles');
  const cacheDir = path.join(root, 'cache');
  fs.mkdirSync(jobsDir);
  ensureDefaultProfile(profilesDir);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = new JobStore(jobsDir);
  store.write({
    schema_version: 1,
    id: 'job-cancel-r',
    status: 'queued',
    source: { path: '/tmp/a.mkv', size_bytes: 1, mtime_ms: 1, ext: 'mkv', intake: 'manual' },
    profile_id: 'default',
    media: {
      duration_sec: 30,
      audio_streams: [{ index: 1 }, { index: 2 }, { index: 3 }],
    },
    candidates: [],
    outputs: [],
    error: null,
    timestamps: {
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      started_at: null,
      finished_at: null,
    },
  });

  let abortCount = 0;
  let rejectRequest;
  const requestPromise = new Promise((_, reject) => {
    rejectRequest = reject;
  });

  const queue = new AnalysisQueue({
    jobStore: store,
    profilesDir,
    cacheDir,
    readAppConfig: () => ({
      watch: { default_profile_id: 'default' },
      export: {
        audio_export_mode: 'copy_all',
        video_encode_mode: 'reencode',
        aspect_ratio: 'source',
        crop_mode: 'center',
      },
      whisper: { backend: 'local', model: 'base', language: 'ja' },
      performance: { max_concurrent_analyze: 1 },
    }),
    resolveFfmpegPath: () => '/fake/ffmpeg',
    sidecar: {
      request: () => requestPromise,
      abort: () => {
        abortCount += 1;
        const error = new Error('Analysis cancelled');
        error.code = 'cancelled';
        rejectRequest(error);
      },
    },
  });

  queue.enqueue('job-cancel-r');
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const status = store.read('job-cancel-r').status;
    if (status === 'analyzing' || status === 'transcribing' || status === 'failed') {
      break;
    }
  }
  assert.equal(store.read('job-cancel-r').status, 'analyzing');

  const result = queue.cancel('job-cancel-r');
  assert.equal(result.ok, true);
  assert.equal(result.aborted, true);
  assert.equal(abortCount, 1);

  for (let attempt = 0; attempt < 50; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (store.read('job-cancel-r').status === 'cancelled') {
      break;
    }
  }
  assert.equal(store.read('job-cancel-r').status, 'cancelled');
});
