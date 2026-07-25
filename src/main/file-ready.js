const fs = require('node:fs');

async function sleep(ms) {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitUntilFileReady(filePath, {
  pollSec = 5,
  stableChecks = 2,
  timeoutSec = 1800,
  now = () => Date.now(),
  sleepFn = sleep,
  statFn = (target) => fs.promises.stat(target),
  openFn = (target) => fs.promises.open(target, 'r'),
} = {}) {
  const startedAt = now();
  let previousSize = null;
  let matches = 0;

  while ((now() - startedAt) / 1000 < timeoutSec) {
    let stats;
    try {
      stats = await statFn(filePath);
    } catch {
      await sleepFn(pollSec * 1000);
      continue;
    }

    if (!stats.isFile()) {
      return { ready: false, code: 'not_a_file', message: '通常ファイルではありません' };
    }

    if (previousSize === stats.size) {
      matches += 1;
    } else {
      previousSize = stats.size;
      matches = 1;
    }

    if (matches >= stableChecks) {
      try {
        const handle = await openFn(filePath);
        await handle.close();
        return {
          ready: true,
          size_bytes: stats.size,
          mtime_ms: Math.trunc(stats.mtimeMs),
        };
      } catch {
        matches = 0;
      }
    }

    await sleepFn(pollSec * 1000);
  }

  return {
    ready: false,
    code: 'file_not_ready',
    message: 'ファイルが確定しませんでした（タイムアウト）',
  };
}

module.exports = {
  waitUntilFileReady,
};
