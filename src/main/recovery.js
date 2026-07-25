const fs = require('node:fs');
const path = require('node:path');

const INTERRUPTED = new Set(['analyzing', 'transcribing', 'exporting']);

function deleteIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return;
  }
  try {
    fs.unlinkSync(filePath);
  } catch {
    // best effort
  }
}

function cleanupPartialExports(outputDir) {
  if (!outputDir || !fs.existsSync(outputDir)) {
    return;
  }
  for (const name of fs.readdirSync(outputDir)) {
    if (name.endsWith('.partial')) {
      deleteIfExists(path.join(outputDir, name));
    }
  }
}

function recoverInterruptedJobs(jobStore, {
  now = () => new Date().toISOString(),
  outputDir = null,
} = {}) {
  const recovered = [];
  for (const job of jobStore.list()) {
    if (!INTERRUPTED.has(job.status)) {
      continue;
    }

    if (job.status === 'exporting') {
      for (const output of job.outputs || []) {
        if (output.status === 'pending' && output.path) {
          deleteIfExists(output.path);
          deleteIfExists(`${output.path}.partial`);
        }
        deleteIfExists(output.partial_path);
      }
      cleanupPartialExports(outputDir);
    }

    job.status = 'failed';
    job.error = {
      code: 'abnormal_exit',
      message: '異常終了のため中断されました。再実行できます',
    };
    job.timestamps = {
      ...(job.timestamps || {}),
      finished_at: now(),
      updated_at: now(),
    };
    jobStore.write(job);
    recovered.push(job.id);
  }
  return recovered;
}

function pruneCache(cacheDir, maxBytes) {
  if (!fs.existsSync(cacheDir)) {
    return { deleted: [], freedBytes: 0 };
  }

  const entries = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const fullPath = path.join(dir, name);
      const stats = fs.statSync(fullPath);
      if (stats.isDirectory()) {
        walk(fullPath);
      } else {
        entries.push({
          path: fullPath,
          size: stats.size,
          mtimeMs: stats.mtimeMs,
        });
      }
    }
  };
  walk(cacheDir);

  let total = entries.reduce((sum, item) => sum + item.size, 0);
  if (total <= maxBytes) {
    return { deleted: [], freedBytes: 0 };
  }

  entries.sort((left, right) => left.mtimeMs - right.mtimeMs);
  const deleted = [];
  let freedBytes = 0;
  for (const entry of entries) {
    if (total <= maxBytes) {
      break;
    }
    try {
      fs.unlinkSync(entry.path);
      total -= entry.size;
      freedBytes += entry.size;
      deleted.push(entry.path);
    } catch {
      // ignore
    }
  }
  return { deleted, freedBytes };
}

module.exports = {
  INTERRUPTED,
  recoverInterruptedJobs,
  pruneCache,
};
