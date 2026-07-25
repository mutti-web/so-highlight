const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { mediaUrlForPath } = require('./preview-media');

function buildThumbnailArgs(sourcePath, timeSec, outputPath) {
  const seek = Math.max(0, Number(timeSec) || 0);
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-ss',
    seek.toFixed(3),
    '-i',
    sourcePath,
    '-frames:v',
    '1',
    '-q:v',
    '4',
    '-vf',
    'scale=320:-2',
    outputPath,
  ];
}

function thumbnailCachePath(cacheDir, sourcePath, timeSec) {
  const key = crypto
    .createHash('sha1')
    .update(`${path.resolve(String(sourcePath))}|${Number(timeSec).toFixed(3)}`)
    .digest('hex');
  return path.join(cacheDir, 'thumbs', `${key}.jpg`);
}

function runFfmpegThumb(ffmpegPath, args, { spawnFn = spawn } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnFn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(stderr.trim() || `ffmpeg exited with code ${code}`));
    });
  });
}

/**
 * プレビュー用サムネ JPEG を解決（なければ生成）。
 */
async function resolveThumbnail({
  sourcePath,
  timeSec = 0,
  cacheDir,
  ffmpegPath,
  spawnFn = spawn,
}) {
  const absolute = path.resolve(String(sourcePath || ''));
  if (!absolute || !fs.existsSync(absolute)) {
    return {
      ok: false,
      code: 'missing_source',
      message: 'ソースファイルが見つかりません',
    };
  }
  if (!ffmpegPath) {
    return {
      ok: false,
      code: 'ffmpeg_missing',
      message: 'サムネ生成用の FFmpeg がありません',
    };
  }

  const outputPath = thumbnailCachePath(cacheDir, absolute, timeSec);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  if (!fs.existsSync(outputPath)) {
    try {
      await runFfmpegThumb(
        ffmpegPath,
        buildThumbnailArgs(absolute, timeSec, outputPath),
        { spawnFn },
      );
    } catch (error) {
      return {
        ok: false,
        code: 'thumb_failed',
        message: error.message || 'サムネ生成に失敗しました',
      };
    }
  }

  return {
    ok: true,
    path: outputPath,
    url: mediaUrlForPath(outputPath),
    time_sec: Math.max(0, Number(timeSec) || 0),
  };
}

/**
 * 複数時刻のサムネを並列度制限つきで事前生成（既存キャッシュはスキップ）。
 */
async function pregenerateThumbnails({
  sourcePath,
  timeSecs = [],
  cacheDir,
  ffmpegPath,
  concurrency = 2,
  spawnFn = spawn,
}) {
  const absolute = path.resolve(String(sourcePath || ''));
  if (!absolute || !fs.existsSync(absolute)) {
    return { ok: false, code: 'missing_source', generated: 0, skipped: 0 };
  }
  if (!ffmpegPath) {
    return { ok: false, code: 'ffmpeg_missing', generated: 0, skipped: 0 };
  }

  const unique = [...new Set(
    (timeSecs || [])
      .map((value) => Math.max(0, Number(value) || 0))
      .map((value) => value.toFixed(3)),
  )].map(Number);

  let cursor = 0;
  let generated = 0;
  let skipped = 0;
  let failed = 0;

  const worker = async () => {
    while (cursor < unique.length) {
      const index = cursor;
      cursor += 1;
      const timeSec = unique[index];
      const outputPath = thumbnailCachePath(cacheDir, absolute, timeSec);
      if (fs.existsSync(outputPath)) {
        skipped += 1;
        continue;
      }
      const result = await resolveThumbnail({
        sourcePath: absolute,
        timeSec,
        cacheDir,
        ffmpegPath,
        spawnFn,
      });
      if (result.ok) {
        generated += 1;
      } else {
        failed += 1;
      }
    }
  };

  const limit = Math.max(1, Math.min(4, Number(concurrency) || 2));
  await Promise.all(Array.from({ length: Math.min(limit, unique.length || 1) }, () => worker()));

  return {
    ok: failed === 0,
    generated,
    skipped,
    failed,
    total: unique.length,
  };
}

module.exports = {
  buildThumbnailArgs,
  thumbnailCachePath,
  resolveThumbnail,
  pregenerateThumbnails,
};
