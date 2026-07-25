const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pruneCache, recoverInterruptedJobs } = require('../src/main/recovery');
const { JobStore } = require('../src/main/job-store');

test('recoverInterruptedJobs marks analyzing/exporting as failed', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-recovery-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const jobsDir = path.join(root, 'jobs');
  const outDir = path.join(root, 'out');
  fs.mkdirSync(jobsDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  const store = new JobStore(jobsDir);
  store.write({
    schema_version: 1,
    id: 'job-analyzing',
    status: 'analyzing',
    source: { path: '/tmp/a.mkv' },
  });

  const partialPath = path.join(outDir, 'clip.mkv.partial');
  fs.writeFileSync(partialPath, 'partial');
  store.write({
    schema_version: 1,
    id: 'job-exporting',
    status: 'exporting',
    source: { path: '/tmp/b.mkv' },
    outputs: [
      {
        candidate_id: 'c1',
        path: path.join(outDir, 'clip.mkv'),
        partial_path: partialPath,
        status: 'pending',
      },
    ],
  });

  store.write({
    schema_version: 1,
    id: 'job-ready',
    status: 'ready_for_review',
    source: { path: '/tmp/c.mkv' },
  });

  const recovered = recoverInterruptedJobs(store, { outputDir: outDir });
  assert.deepEqual(recovered.sort(), ['job-analyzing', 'job-exporting']);
  assert.equal(store.read('job-analyzing').status, 'failed');
  assert.equal(store.read('job-analyzing').error.code, 'abnormal_exit');
  assert.equal(store.read('job-exporting').status, 'failed');
  assert.equal(store.read('job-ready').status, 'ready_for_review');
  assert.equal(fs.existsSync(partialPath), false);
});

test('pruneCache deletes oldest files when over limit', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-cache-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const older = path.join(root, 'old.bin');
  const newer = path.join(root, 'new.bin');
  fs.writeFileSync(older, 'a'.repeat(100));
  fs.writeFileSync(newer, 'b'.repeat(100));
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(older, past, past);

  const result = pruneCache(root, 150);
  assert.ok(result.deleted.includes(older));
  assert.equal(fs.existsSync(older), false);
  assert.equal(fs.existsSync(newer), true);
});
