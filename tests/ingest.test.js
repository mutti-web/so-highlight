const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { JobStore } = require('../src/main/job-store');
const { IngestService } = require('../src/main/ingest');

test('manual ingest creates a queued job with media metadata', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-jobs-'));
  const jobsDir = path.join(root, 'jobs');
  const sample = path.join(root, 'sample.MKV');
  fs.mkdirSync(jobsDir);
  fs.writeFileSync(sample, 'dummy');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = new JobStore(jobsDir);
  const service = new IngestService({
    jobStore: store,
    resolveFfprobePath: () => '/fake/ffprobe',
    getWatchConfig: () => ({
      extensions: ['mkv', 'mp4', 'mov'],
      default_profile_id: 'default',
    }),
    probeMediaFileFn: async () => ({
      ok: true,
      media: {
        duration_sec: 12,
        video_streams: 1,
        audio_streams: [
          { index: 1, title: null, codec: 'aac', channels: 2, sample_rate: 48000 },
          { index: 2, title: 'mic1', codec: 'aac', channels: 2, sample_rate: 48000 },
        ],
      },
    }),
  });

  const outcome = await service.ingestManual(sample);
  assert.equal(outcome.created, true);
  assert.equal(outcome.job.status, 'queued');
  assert.equal(outcome.job.source.ext, 'mkv');
  assert.equal(outcome.job.media.audio_streams.length, 2);

  const again = await service.ingestManual(sample);
  assert.equal(again.duplicate, true);
  assert.equal(again.created, false);
});

test('manual ingest rejects unsupported extensions', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-jobs-'));
  const jobsDir = path.join(root, 'jobs');
  const sample = path.join(root, 'sample.webm');
  fs.mkdirSync(jobsDir);
  fs.writeFileSync(sample, 'dummy');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const service = new IngestService({
    jobStore: new JobStore(jobsDir),
    resolveFfprobePath: () => '/fake/ffprobe',
    getWatchConfig: () => ({ extensions: ['mkv'] }),
  });

  await assert.rejects(
    () => service.ingestManual(sample),
    /非対応の拡張子/,
  );
});
