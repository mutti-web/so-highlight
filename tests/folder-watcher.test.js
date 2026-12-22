const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { FolderWatcher } = require('../src/main/folder-watcher');

test('ignores existing files and picks up new ones', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-watch-'));
  fs.writeFileSync(path.join(root, 'old.mkv'), 'old');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const seen = [];
  const watcher = new FolderWatcher({
    folder: root,
    extensions: ['mkv'],
    pollMs: 50,
    onCandidate: async (filePath) => {
      seen.push(filePath);
    },
  });
  t.after(() => watcher.stop());
  watcher.start();

  fs.writeFileSync(path.join(root, 'new.mkv'), 'new');
  await new Promise((resolve) => setTimeout(resolve, 200));

  assert.equal(seen.length, 1);
  assert.match(seen[0], /new\.mkv$/);
});

test('ingests existing files when ingestExisting is enabled', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-watch-existing-'));
  fs.writeFileSync(path.join(root, 'old.mkv'), 'old');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const seen = [];
  const watcher = new FolderWatcher({
    folder: root,
    extensions: ['mkv'],
    pollMs: 50,
    ingestExisting: true,
    onCandidate: async (filePath) => {
      seen.push(filePath);
    },
  });
  t.after(() => watcher.stop());
  watcher.start();

  await new Promise((resolve) => setTimeout(resolve, 80));

  assert.equal(seen.length, 1);
  assert.match(seen[0], /old\.mkv$/);
});
