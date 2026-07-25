const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { JobStore } = require('../src/main/job-store');

test('job store can delete a job without touching other files', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-jobs-del-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new JobStore(root);
  store.write({
    id: 'job-a',
    status: 'failed',
    source: { path: '/tmp/a.mkv' },
  });
  store.write({
    id: 'job-b',
    status: 'queued',
    source: { path: '/tmp/b.mkv' },
  });

  assert.equal(store.exists('job-a'), true);
  assert.equal(store.delete('job-a'), true);
  assert.equal(store.exists('job-a'), false);
  assert.equal(store.exists('job-b'), true);
  assert.equal(store.delete('missing'), false);
});
