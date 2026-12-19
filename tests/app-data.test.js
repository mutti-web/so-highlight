const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  APP_DIRECTORIES,
  createDefaultConfig,
  initializeAppData,
} = require('../src/main/app-data');

test('creates the M0 app data structure and default config', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const result = initializeAppData({
    appDataDir: root,
    outputDir: 'C:/Videos/SO Highlight',
  });

  assert.equal(result.appDataDir, root);
  for (const directory of APP_DIRECTORIES) {
    assert.equal(fs.statSync(path.join(root, directory)).isDirectory(), true);
  }

  const config = JSON.parse(fs.readFileSync(result.configPath, 'utf8'));
  assert.equal(config.schema_version, 1);
  assert.deepEqual(config.whisper.haas_vocabulary, []);
  assert.equal(config.export.audio_export_mode, 'copy_all');
  assert.equal(config.export.output_dir, 'C:/Videos/SO Highlight');
  assert.deepEqual(config.watch.extensions, ['mkv', 'mp4', 'mov']);
});

test('does not overwrite an existing config', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const configPath = path.join(root, 'config.json');
  fs.writeFileSync(configPath, '{"custom":true}\n');

  initializeAppData({
    appDataDir: root,
    outputDir: 'C:/Videos/SO Highlight',
  });

  assert.deepEqual(JSON.parse(fs.readFileSync(configPath, 'utf8')), {
    custom: true,
  });
});

test('default config factory returns independent objects', () => {
  const first = createDefaultConfig({ outputDir: 'A' });
  const second = createDefaultConfig({ outputDir: 'B' });
  first.watch.extensions.push('avi');

  assert.deepEqual(second.watch.extensions, ['mkv', 'mp4', 'mov']);
  assert.equal(second.export.output_dir, 'B');
});
