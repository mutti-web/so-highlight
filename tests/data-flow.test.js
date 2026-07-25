const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { AnalysisQueue } = require('../src/main/analysis-queue');
const { ExportQueue } = require('../src/main/export-queue');
const { IngestService } = require('../src/main/ingest');
const { JobStore } = require('../src/main/job-store');
const { ensureDefaultProfile } = require('../src/main/profiles');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeoutMs = 2000, intervalMs = 20 } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await predicate();
    if (value) {
      return value;
    }
    await sleep(intervalMs);
  }
  throw new Error('timeout waiting for condition');
}

function createHarness(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-flow-'));
  const jobsDir = path.join(root, 'jobs');
  const profilesDir = path.join(root, 'profiles');
  const cacheDir = path.join(root, 'cache');
  const outDir = path.join(root, 'out');
  fs.mkdirSync(jobsDir);
  fs.mkdirSync(outDir);
  ensureDefaultProfile(profilesDir);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = new JobStore(jobsDir);
  const statusLog = [];
  const recordStatus = (jobId) => {
    const job = store.read(jobId);
    const last = statusLog[statusLog.length - 1];
    if (!last || last.status !== job.status || last.hasMedia !== Boolean(job.media?.audio_streams?.length)) {
      statusLog.push({
        status: job.status,
        hasMedia: Boolean(job.media?.audio_streams?.length),
        audioCount: job.media?.audio_streams?.length || 0,
        error: job.error?.message || null,
      });
    }
  };

  let probeCalls = 0;
  let analyzeCalls = 0;
  let exportCalls = 0;
  let probeDelayMs = 0;
  let probeResult = {
    ok: true,
    media: {
      duration_sec: 60,
      video_streams: 1,
      audio_streams: [
        { index: 1, title: 'desktop', codec: 'aac', channels: 2, sample_rate: 48000 },
        { index: 2, title: 'mic1', codec: 'aac', channels: 2, sample_rate: 48000 },
        { index: 3, title: 'mic2', codec: 'aac', channels: 2, sample_rate: 48000 },
        { index: 4, title: 'discord', codec: 'aac', channels: 2, sample_rate: 48000 },
      ],
    },
  };

  const probeMediaFileFn = async () => {
    probeCalls += 1;
    if (probeDelayMs > 0) {
      await sleep(probeDelayMs);
    }
    return probeResult;
  };

  const ingest = new IngestService({
    jobStore: store,
    resolveFfprobePath: () => '/fake/ffprobe',
    getWatchConfig: () => ({
      extensions: ['mkv', 'mp4', 'mov'],
      default_profile_id: 'default',
    }),
    probeMediaFileFn,
    emit: () => {},
  });

  const analysis = new AnalysisQueue({
    jobStore: store,
    profilesDir,
    cacheDir,
    readAppConfig: () => ({
      watch: { default_profile_id: 'default' },
      export: {
        output_dir: outDir,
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
    probeMediaFileFn,
    sidecar: {
      request: async (_cmd, payload) => {
        analyzeCalls += 1;
        assert.ok(payload.media?.audio_streams?.length > 0, 'analyze に media が必要');
        assert.ok(
          payload.settings_snapshot?.analysis_audio_tracks?.length > 0,
          'analyze に settings_snapshot が必要',
        );
        return {
          ok: true,
          candidates: [
            {
              id: 'c01',
              start_sec: 10,
              end_sec: 28,
              score: 0.91,
              selected: true,
              transcripts: [
                {
                  track: 2,
                  label: 'マイク1',
                  start_sec: 11,
                  end_sec: 12,
                  text: 'テスト発話',
                },
              ],
            },
          ],
        };
      },
    },
    emit: (eventName) => {
      if (eventName === 'jobs-changed' && statusLog.jobId) {
        recordStatus(statusLog.jobId);
      }
    },
  });

  const exporter = new ExportQueue({
    jobStore: store,
    readAppConfig: () => ({
      export: {
        output_dir: outDir,
        filename_template: '{source_stem}_{start}_{end}_{index}.{source_ext}',
        export_overwrite: 'rename',
        video_codec: 'libx264',
        video_crf: 18,
        video_preset: 'medium',
        aspect_ratio: 'source',
        save_transcript_file: false,
      },
    }),
    resolveFfmpegPath: () => '/fake/ffmpeg',
    exportCandidateClipFn: async ({ candidate, index }) => {
      exportCalls += 1;
      const outputPath = path.join(outDir, `clip_${index}.mkv`);
      fs.writeFileSync(outputPath, 'fake-clip');
      return {
        candidate_id: candidate.id,
        path: outputPath,
        srt_path: null,
        status: 'success',
      };
    },
    emit: () => {},
  });

  return {
    root,
    store,
    ingest,
    analysis,
    exporter,
    statusLog,
    recordStatus,
    counters: () => ({ probeCalls, analyzeCalls, exportCalls }),
    setProbeDelayMs: (ms) => {
      probeDelayMs = ms;
    },
    setProbeResult: (result) => {
      probeResult = result;
    },
    makeSample: (name = 'sample.mkv') => {
      const filePath = path.join(root, name);
      fs.writeFileSync(filePath, 'dummy-mkv');
      return filePath;
    },
  };
}

test('data flow: inspecting → queued(with media) → analyze → export', async (t) => {
  const h = createHarness(t);
  const sample = h.makeSample();

  // 取り込み中は queued ではなく inspecting
  h.setProbeDelayMs(80);
  const ingestPromise = h.ingest.ingestManual(sample);
  await sleep(20);
  const midJobs = h.store.list();
  assert.equal(midJobs.length, 1);
  assert.equal(midJobs[0].status, 'inspecting');
  assert.equal(midJobs[0].media, null);

  // 検査未完了のまま起動時キューに載せない
  h.analysis.enqueueQueuedJobs();
  await sleep(30);
  assert.equal(h.counters().analyzeCalls, 0);

  const outcome = await ingestPromise;
  assert.equal(outcome.created, true);
  assert.equal(outcome.job.status, 'queued');
  assert.equal(outcome.job.media.audio_streams.length, 4);
  assert.ok(outcome.job.media.audio_streams.some((s) => s.index === 2));

  const jobId = outcome.job.id;
  h.statusLog.jobId = jobId;
  h.recordStatus(jobId);

  // 解析は media 付き queued のみ
  h.analysis.enqueue(jobId);
  await waitFor(() => h.store.read(jobId).status === 'ready_for_review');

  const reviewed = h.store.read(jobId);
  assert.equal(reviewed.media.audio_streams.length, 4);
  assert.equal(reviewed.candidates.length, 1);
  assert.equal(reviewed.candidates[0].selected, true);
  assert.ok(reviewed.settings_snapshot.analysis_audio_tracks.includes(2));

  const exportResult = h.exporter.enqueue(jobId);
  assert.equal(exportResult.ok, true);
  await waitFor(() => h.store.read(jobId).status === 'completed');

  const done = h.store.read(jobId);
  assert.equal(done.outputs.length, 1);
  assert.equal(done.outputs[0].status, 'success');
  assert.equal(h.counters().probeCalls, 1);
  assert.equal(h.counters().analyzeCalls, 1);
  assert.equal(h.counters().exportCalls, 1);
});

test('data flow: media 無し queued は起動時に解析しない / 再probeで復帰', async (t) => {
  const h = createHarness(t);
  const sample = h.makeSample('orphan.mkv');

  // 昔のバグで残った「media 無し queued」を模擬
  const orphan = h.store.write({
    schema_version: 1,
    id: 'orphan-job',
    status: 'queued',
    source: {
      path: sample,
      size_bytes: 1,
      mtime_ms: 1,
      ext: 'mkv',
      intake: 'manual',
    },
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

  h.analysis.enqueueQueuedJobs();
  await sleep(50);
  assert.equal(h.store.read(orphan.id).status, 'queued');
  assert.equal(h.counters().analyzeCalls, 0);

  // 明示 enqueue（再解析相当）なら再 probe して通る
  h.analysis.enqueue(orphan.id);
  await waitFor(() => h.store.read(orphan.id).status === 'ready_for_review');
  const fixed = h.store.read(orphan.id);
  assert.equal(fixed.media.audio_streams.length, 4);
  assert.equal(h.counters().probeCalls, 1);
  assert.equal(h.counters().analyzeCalls, 1);
});

test('data flow: 書き出しは ready_for_review 前に拒否', async (t) => {
  const h = createHarness(t);
  const sample = h.makeSample('early.mkv');
  const outcome = await h.ingest.ingestManual(sample);
  assert.equal(outcome.job.status, 'queued');

  const rejected = h.exporter.enqueue(outcome.job.id);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, 'invalid_status');
  assert.equal(h.counters().exportCalls, 0);
});

test('data flow: probe 失敗時は queued にせず failed', async (t) => {
  const h = createHarness(t);
  h.setProbeResult({
    ok: false,
    code: 'no_audio_stream',
    message: '音声ストリームがありません',
  });
  const sample = h.makeSample('bad.mkv');
  const outcome = await h.ingest.ingestManual(sample);
  assert.equal(outcome.job.status, 'failed');
  assert.equal(outcome.job.media, null);
  assert.equal(outcome.job.error.code, 'no_audio_stream');

  h.analysis.enqueueQueuedJobs();
  await sleep(40);
  assert.equal(h.counters().analyzeCalls, 0);
});
