const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { EventEmitter } = require('node:events');
const {
  pregenerateThumbnails,
  thumbnailCachePath,
} = require('../src/main/thumbnails');

test('pregenerateThumbnails skips existing and generates missing', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-thumbs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'source.mkv');
  fs.writeFileSync(sourcePath, 'x');
  const cacheDir = path.join(root, 'cache');
  const existing = thumbnailCachePath(cacheDir, sourcePath, 1);
  fs.mkdirSync(path.dirname(existing), { recursive: true });
  fs.writeFileSync(existing, 'jpg');

  let runs = 0;
  const result = await pregenerateThumbnails({
    sourcePath,
    timeSecs: [1, 2, 2, 3],
    cacheDir,
    ffmpegPath: '/fake/ffmpeg',
    concurrency: 2,
    spawnFn: (_cmd, args) => {
      runs += 1;
      const outputPath = args[args.length - 1];
      const child = new EventEmitter();
      child.stderr = new EventEmitter();
      process.nextTick(() => {
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        fs.writeFileSync(outputPath, 'jpg');
        child.emit('close', 0);
      });
      return child;
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.skipped, 1);
  assert.equal(result.generated, 2);
  assert.equal(result.total, 3);
  assert.equal(runs, 2);
  assert.ok(fs.existsSync(thumbnailCachePath(cacheDir, sourcePath, 2)));
  assert.ok(fs.existsSync(thumbnailCachePath(cacheDir, sourcePath, 3)));
});
