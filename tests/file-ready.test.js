const assert = require('node:assert/strict');
const test = require('node:test');
const { waitUntilFileReady } = require('../src/main/file-ready');

test('marks a file ready after consecutive stable sizes', async () => {
  let now = 0;
  const sizes = [100, 100];
  let openCount = 0;

  const result = await waitUntilFileReady('clip.mkv', {
    pollSec: 0,
    stableChecks: 2,
    timeoutSec: 10,
    now: () => {
      now += 1000;
      return now;
    },
    sleepFn: async () => {},
    statFn: async () => ({
      isFile: () => true,
      size: sizes.shift() ?? 100,
      mtimeMs: 1234567890,
    }),
    openFn: async () => {
      openCount += 1;
      return { close: async () => {} };
    },
  });

  assert.equal(result.ready, true);
  assert.equal(result.size_bytes, 100);
  assert.equal(openCount, 1);
});

test('times out when size never stabilizes', async () => {
  let now = 0;
  let size = 1;
  const result = await waitUntilFileReady('clip.mkv', {
    pollSec: 0,
    stableChecks: 2,
    timeoutSec: 3,
    now: () => {
      now += 1000;
      return now;
    },
    sleepFn: async () => {},
    statFn: async () => {
      size += 1;
      return {
        isFile: () => true,
        size,
        mtimeMs: 1,
      };
    },
    openFn: async () => ({ close: async () => {} }),
  });

  assert.equal(result.ready, false);
  assert.equal(result.code, 'file_not_ready');
});
