const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { runFfprobeJson } = require('./media-probe');
const {
  buildVideoEncodeArgs,
  listHardwareEncoders,
  resolveVideoEncoder,
} = require('./video-encoder');

const DIRECT_PLAYABLE = new Set(['mp4', 'm4v', 'mov', 'webm']);
const CHROMIUM_VIDEO = new Set(['h264', 'avc1', 'vp8', 'vp9']);
const CHROMIUM_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac']);
/** この秒数以上は全編 remux/transcode せず、再生位置周辺の窓だけ作る */
const LONG_PREVIEW_THRESHOLD_SEC = 15 * 60;
const PREVIEW_WINDOW_PAD_SEC = 45;
const PREVIEW_WINDOW_MAX_SEC = 180;
/** 同一キャッシュへの並行 remux/transcode を直列化 */
const materializeInflight = new Map();

function shouldUsePreviewWindow(durationSec) {
  return Number(durationSec) >= LONG_PREVIEW_THRESHOLD_SEC;
}

function clampPreviewWindow(centerSec, durationSec, {
  padSec = PREVIEW_WINDOW_PAD_SEC,
  maxSec = PREVIEW_WINDOW_MAX_SEC,
} = {}) {
  const duration = Number(durationSec);
  const center = Math.max(0, Number(centerSec) || 0);
  const hasDuration = Number.isFinite(duration) && duration > 0;
  let start = Math.max(0, center - padSec);
  let end = center + padSec;
  if (hasDuration) {
    end = Math.min(duration, end);
  }
  if (end - start > maxSec) {
    start = Math.max(0, center - (maxSec / 2));
    end = start + maxSec;
    if (hasDuration && end > duration) {
      end = duration;
      start = Math.max(0, end - maxSec);
    }
  }
  if (end <= start) {
    end = start + Math.min(maxSec, hasDuration ? Math.max(1, duration - start) : maxSec);
  }
  return {
    startSec: Math.round(start * 10) / 10,
    endSec: Math.round(end * 10) / 10,
  };
}

function fileExtension(filePath) {
  return path.extname(String(filePath || '')).replace(/^\./, '').toLowerCase();
}

function mediaUrlForPath(filePath) {
  const normalized = path.resolve(String(filePath));
  return `so-media://preview/${encodeURIComponent(normalized)}`;
}

function pathFromMediaUrl(urlString) {
  const parsed = new URL(urlString);
  if (parsed.hostname !== 'preview') {
    throw new Error('不正なメディアURLです');
  }
  const encoded = parsed.pathname.replace(/^\//, '');
  return path.resolve(decodeURIComponent(encoded));
}

function cacheKeyForSource(sourcePath, sizeBytes, mtimeMs) {
  return crypto
    .createHash('sha1')
    .update(`${sourcePath}|${sizeBytes}|${mtimeMs}`)
    .digest('hex');
}

function summarizeFfmpegError(stderr) {
  const lines = String(stderr || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const useful = lines.filter((line) => (
    /error|invalid|unable|failed|not found|does not|unsupported/i.test(line)
  ));
  const picked = (useful.length > 0 ? useful : lines).slice(-6);
  return picked.join('\n') || 'ffmpeg failed';
}

function normalizeCodecName(codec) {
  return String(codec || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isChromiumFriendlyVideo(codec) {
  return CHROMIUM_VIDEO.has(normalizeCodecName(codec));
}

function isChromiumFriendlyAudio(codec) {
  const name = normalizeCodecName(codec);
  if (!name) {
    return true;
  }
  return CHROMIUM_AUDIO.has(name);
}

async function inspectPreviewCodecs(ffprobePath, sourcePath, { spawnFn = spawn } = {}) {
  if (!ffprobePath) {
    return {
      videoCodec: null,
      audioCodec: null,
      durationSec: null,
      canCopy: false,
      canPlayDirect: false,
    };
  }
  const probe = await runFfprobeJson(ffprobePath, sourcePath, { spawnFn });
  const streams = probe.streams || [];
  const video = streams.find((stream) => stream.codec_type === 'video') || null;
  const audio = streams.find((stream) => stream.codec_type === 'audio') || null;
  const videoCodec = video?.codec_name || null;
  const audioCodec = audio?.codec_name || null;
  const videoOk = isChromiumFriendlyVideo(videoCodec);
  const audioOk = isChromiumFriendlyAudio(audioCodec);
  const ext = fileExtension(sourcePath);
  const durationSec = Number(probe.format?.duration) || Number(video?.duration) || null;
  return {
    videoCodec,
    audioCodec,
    durationSec: Number.isFinite(durationSec) && durationSec > 0 ? durationSec : null,
    canCopy: videoOk && audioOk,
    canPlayDirect: DIRECT_PLAYABLE.has(ext) && videoOk && audioOk,
  };
}

function normalizePreviewTracks(tracks) {
  return [...new Set((tracks || []).map(Number))]
    .filter((track) => Number.isInteger(track) && track >= 1 && track <= 8)
    .sort((left, right) => left - right);
}

/**
 * 解析トラック番号（1始まり）からプレビュー音声の map / amix 計画を作る。
 * 空または [1] のみ → 従来どおり 0:a:0
 */
function buildPreviewAudioPlan(analysisTracks = []) {
  const tracks = normalizePreviewTracks(analysisTracks);
  if (tracks.length === 0 || (tracks.length === 1 && tracks[0] === 1)) {
    return {
      kind: 'default',
      tracks,
      filterComplex: null,
      mapArgs: ['-map', '0:a:0?'],
      encodeAudio: false,
      cacheTag: 'a0',
    };
  }
  if (tracks.length === 1) {
    const index = tracks[0] - 1;
    return {
      kind: 'single',
      tracks,
      filterComplex: null,
      mapArgs: ['-map', `0:a:${index}?`],
      encodeAudio: true,
      cacheTag: `a${tracks[0]}`,
    };
  }
  const inputs = tracks.map((track) => `[0:a:${track - 1}]`).join('');
  return {
    kind: 'mix',
    tracks,
    filterComplex:
      `${inputs}amix=inputs=${tracks.length}:duration=longest:dropout_transition=0,`
      + 'aformat=sample_fmts=fltp:channel_layouts=stereo[aout]',
    mapArgs: ['-map', '[aout]'],
    encodeAudio: true,
    cacheTag: `mix${tracks.join('-')}`,
  };
}

function needsCustomPreviewAudio(analysisTracks = []) {
  return buildPreviewAudioPlan(analysisTracks).kind !== 'default';
}

function buildPreviewRemuxArgs(sourcePath, partialPath, {
  startSec = null,
  clipDurationSec = null,
  audioPlan = null,
} = {}) {
  const plan = audioPlan || buildPreviewAudioPlan([]);
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
  ];
  // 入力前 seek（長尺の窓切り出しを速くする）
  if (startSec != null && Number(startSec) > 0) {
    args.push('-ss', String(startSec));
  }
  args.push(
    '-i',
    sourcePath,
  );
  if (clipDurationSec != null && Number(clipDurationSec) > 0) {
    args.push('-t', String(clipDurationSec));
  }
  if (plan.filterComplex) {
    args.push('-filter_complex', plan.filterComplex);
  }
  args.push(
    '-map',
    '0:v:0',
    ...plan.mapArgs,
  );
  if (plan.encodeAudio) {
    args.push(
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-ac',
      '2',
      '-b:a',
      '128k',
    );
  } else {
    args.push('-c', 'copy');
  }
  args.push(
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    '-nostats',
    '-f',
    'mp4',
    partialPath,
  );
  return args;
}

function buildPreviewTranscodeArgs(sourcePath, partialPath, {
  videoEncoder = 'libx264',
  startSec = null,
  clipDurationSec = null,
  windowed = false,
  audioPlan = null,
} = {}) {
  const plan = audioPlan || buildPreviewAudioPlan([]);
  const encodeArgs = buildVideoEncodeArgs(videoEncoder, {
    video_preset: 'ultrafast',
    video_crf: windowed ? 32 : 30,
    video_cq: windowed ? 30 : 28,
  });
  const args = [
    '-hide_banner',
    '-y',
  ];
  if (startSec != null && Number(startSec) > 0) {
    args.push('-ss', String(startSec));
  }
  args.push(
    '-i',
    sourcePath,
  );
  if (clipDurationSec != null && Number(clipDurationSec) > 0) {
    args.push('-t', String(clipDurationSec));
  }
  if (plan.filterComplex) {
    args.push('-filter_complex', plan.filterComplex);
  }
  args.push(
    '-map',
    '0:v:0',
    ...plan.mapArgs,
    ...encodeArgs,
    '-pix_fmt',
    'yuv420p',
    // 窓切り出し時はさらに軽く（長尺待ちを避ける）
    '-vf',
    windowed ? 'fps=12,scale=min(640\\,iw):-2' : 'scale=min(854\\,iw):-2',
    '-c:a',
    'aac',
    '-ac',
    '2',
    '-b:a',
    '96k',
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    '-nostats',
    '-f',
    'mp4',
    partialPath,
  );
  return args;
}

function parseFfmpegProgress(chunk, durationSec) {
  const text = String(chunk || '');
  const match = /out_time_ms=(\d+)/.exec(text);
  if (!match) {
    return null;
  }
  const currentSec = Number(match[1]) / 1_000_000;
  if (!Number.isFinite(currentSec)) {
    return null;
  }
  if (durationSec && durationSec > 0) {
    const ratio = Math.min(0.99, Math.max(0, currentSec / durationSec));
    return {
      currentSec,
      durationSec,
      ratio,
      pct: Math.round(ratio * 100),
    };
  }
  return { currentSec, durationSec: null, ratio: null, pct: null };
}

function runFfmpeg(ffmpegPath, args, {
  spawnFn = spawn,
  onProgress = null,
  durationSec = null,
} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnFn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    let progressBuf = '';
    child.stdout.on('data', (chunk) => {
      progressBuf += chunk.toString('utf8');
      const parts = progressBuf.split(/\r?\n/);
      progressBuf = parts.pop() || '';
      for (const line of parts) {
        const parsed = parseFfmpegProgress(`${line}\n`, durationSec);
        if (parsed && onProgress) {
          onProgress(parsed);
        }
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        if (onProgress) {
          onProgress({
            currentSec: durationSec,
            durationSec,
            ratio: 1,
            pct: 100,
          });
        }
        resolve();
        return;
      }
      reject(new Error(summarizeFfmpegError(stderr) || `ffmpeg exited with code ${code}`));
    });
  });
}

async function materializePreviewFile({
  ffmpegPath,
  sourcePath,
  cachedPath,
  mode,
  videoEncoder = 'libx264',
  durationSec = null,
  window = null,
  audioPlan = null,
  onProgress = null,
  spawnFn = spawn,
}) {
  if (fs.existsSync(cachedPath)) {
    return;
  }
  const existing = materializeInflight.get(cachedPath);
  if (existing) {
    await existing;
    return;
  }

  const run = (async () => {
    const partial = path.join(
      path.dirname(cachedPath),
      `${path.basename(cachedPath, path.extname(cachedPath))}.partial.mp4`,
    );
    const startSec = window ? Number(window.startSec) : null;
    const clipDurationSec = window
      ? Math.max(0.5, Number(window.endSec) - Number(window.startSec))
      : null;
    const plan = audioPlan || buildPreviewAudioPlan([]);
    const args = mode === 'transcode'
      ? buildPreviewTranscodeArgs(sourcePath, partial, {
        videoEncoder,
        startSec,
        clipDurationSec,
        windowed: Boolean(window),
        audioPlan: plan,
      })
      : buildPreviewRemuxArgs(sourcePath, partial, {
        startSec,
        clipDurationSec,
        audioPlan: plan,
      });
    const progressDuration = clipDurationSec || durationSec;
    try {
      await runFfmpeg(ffmpegPath, args, {
        spawnFn,
        onProgress,
        durationSec: progressDuration,
      });
      if (!fs.existsSync(cachedPath)) {
        fs.renameSync(partial, cachedPath);
      } else if (fs.existsSync(partial)) {
        fs.unlinkSync(partial);
      }
    } catch (error) {
      try {
        if (fs.existsSync(partial)) {
          fs.unlinkSync(partial);
        }
      } catch {
        // ignore cleanup errors
      }
      throw error;
    }
  })();

  materializeInflight.set(cachedPath, run);
  try {
    await run;
  } finally {
    materializeInflight.delete(cachedPath);
  }
}

/**
 * プレビュー再生用のローカルファイルを解決する。
 * Chromium が直接再生できるコーデックならそのまま／copy remux。
 * AV1 等は H.264+AAC の互換 mp4 を cache に作る（可能なら GPU エンコード）。
 * 長尺（既定 15 分以上）で変換が必要な場合は、centerSec 周辺の短窓だけ作る。
 */
async function resolvePreviewMedia({
  sourcePath,
  cacheDir,
  ffmpegPath,
  ffprobePath = null,
  spawnFn = spawn,
  onProgress = null,
  listHardwareEncodersFn = listHardwareEncoders,
  centerSec = null,
  windowStartSec = null,
  windowEndSec = null,
  analysisAudioTracks = null,
}) {
  const absolute = path.resolve(sourcePath);
  if (!fs.existsSync(absolute)) {
    return {
      ok: false,
      code: 'missing_source',
      message: 'ソースファイルが見つかりません',
    };
  }

  const report = (payload) => {
    if (typeof onProgress === 'function') {
      onProgress(payload);
    }
  };

  const audioPlan = buildPreviewAudioPlan(analysisAudioTracks);
  const customAudio = audioPlan.kind !== 'default';

  const stat = fs.statSync(absolute);
  let codecs;
  try {
    codecs = await inspectPreviewCodecs(ffprobePath, absolute, { spawnFn });
  } catch (error) {
    codecs = {
      videoCodec: null,
      audioCodec: null,
      durationSec: null,
      canCopy: false,
      canPlayDirect: false,
      probeError: error.message,
    };
  }

  // 解析トラックの混合／差し替えが必要なときは直接再生しない
  if (codecs.canPlayDirect && !customAudio) {
    report({ phase: 'ready', pct: 100, mode: 'direct' });
    return {
      ok: true,
      remuxed: false,
      mode: 'direct',
      windowed: false,
      window_start_sec: 0,
      window_end_sec: codecs.durationSec,
      path: absolute,
      url: mediaUrlForPath(absolute),
      video_codec: codecs.videoCodec,
      audio_codec: codecs.audioCodec,
      audio_mix: audioPlan.kind,
      analysis_audio_tracks: audioPlan.tracks,
    };
  }

  if (!ffmpegPath) {
    return {
      ok: false,
      code: 'ffmpeg_missing',
      message: 'プレビュー変換用の FFmpeg がありません',
      path: absolute,
    };
  }

  let window = null;
  if (windowStartSec != null && windowEndSec != null
    && Number(windowEndSec) > Number(windowStartSec)) {
    window = {
      startSec: Number(windowStartSec),
      endSec: Number(windowEndSec),
    };
  } else if (shouldUsePreviewWindow(codecs.durationSec)) {
    window = clampPreviewWindow(centerSec ?? 0, codecs.durationSec);
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  const key = cacheKeyForSource(absolute, stat.size, Math.trunc(stat.mtimeMs));
  // 混合音声があるときは copy remux でも AAC 再エンコードが必要 → cache 名を分ける
  const mode = codecs.canCopy && !customAudio ? 'copy' : (codecs.canCopy ? 'copy-mix' : 'transcode');
  const ffmpegMode = mode === 'transcode' ? 'transcode' : 'copy';
  const windowPart = window
    ? `w${Math.floor(window.startSec)}-${Math.floor(window.endSec)}`
    : 'full';
  // v4 = 解析トラック混合プレビュー
  const cachedPath = path.join(
    cacheDir,
    `preview-${key}-${mode}-v4-${audioPlan.cacheTag}-${windowPart}.mp4`,
  );

  let videoEncoder = 'libx264';
  if (ffmpegMode === 'transcode') {
    const gpu = await listHardwareEncodersFn(ffmpegPath, { spawnFn });
    videoEncoder = resolveVideoEncoder({ video_encoder: 'auto' }, gpu);
  }

  const progressLabel = customAudio
    ? (audioPlan.kind === 'mix'
      ? `解析トラック（${audioPlan.tracks.join('+')}）を混合してプレビュー準備中…`
      : `解析トラック ${audioPlan.tracks[0]} の音声でプレビュー準備中…`)
    : (window
      ? `プレビュー区間を準備中…（${Math.round(window.startSec)}s〜${Math.round(window.endSec)}s）`
      : (ffmpegMode === 'transcode'
        ? 'プレビュー用に変換中…（初回のみ。GPU があれば加速します）'
        : 'プレビュー用に変換中…'));

  if (!fs.existsSync(cachedPath)) {
    report({
      phase: ffmpegMode === 'transcode' ? 'transcode' : 'remux',
      pct: 0,
      mode: ffmpegMode,
      encoder: videoEncoder,
      windowed: Boolean(window),
      message: progressLabel,
    });
    try {
      await materializePreviewFile({
        ffmpegPath,
        sourcePath: absolute,
        cachedPath,
        mode: ffmpegMode,
        videoEncoder,
        durationSec: codecs.durationSec,
        window,
        audioPlan,
        onProgress: (progress) => {
          report({
            phase: ffmpegMode === 'transcode' ? 'transcode' : 'remux',
            mode: ffmpegMode,
            encoder: videoEncoder,
            windowed: Boolean(window),
            ...progress,
            message: progress.pct != null
              ? `プレビュー準備中 ${progress.pct}%`
              : progressLabel,
          });
        },
        spawnFn,
      });
    } catch (error) {
      if (ffmpegMode === 'copy') {
        const fallbackPath = path.join(
          cacheDir,
          `preview-${key}-transcode-v4-${audioPlan.cacheTag}-${windowPart}.mp4`,
        );
        if (!fs.existsSync(fallbackPath)) {
          const gpu = await listHardwareEncodersFn(ffmpegPath, { spawnFn });
          videoEncoder = resolveVideoEncoder({ video_encoder: 'auto' }, gpu);
          try {
            await materializePreviewFile({
              ffmpegPath,
              sourcePath: absolute,
              cachedPath: fallbackPath,
              mode: 'transcode',
              videoEncoder,
              durationSec: codecs.durationSec,
              window,
              audioPlan,
              onProgress: (progress) => {
                report({
                  phase: 'transcode',
                  mode: 'transcode',
                  encoder: videoEncoder,
                  windowed: Boolean(window),
                  ...progress,
                  message: progress.pct != null
                    ? `プレビュー準備中 ${progress.pct}%`
                    : 'プレビュー変換中…',
                });
              },
              spawnFn,
            });
          } catch (fallbackError) {
            return {
              ok: false,
              code: 'remux_failed',
              message: fallbackError.message || 'プレビュー用変換に失敗しました',
              path: absolute,
            };
          }
        }
        report({ phase: 'ready', pct: 100, mode: 'transcode', windowed: Boolean(window) });
        return {
          ok: true,
          remuxed: true,
          mode: 'transcode',
          encoder: videoEncoder,
          windowed: Boolean(window),
          window_start_sec: window?.startSec ?? 0,
          window_end_sec: window?.endSec ?? codecs.durationSec,
          path: fallbackPath,
          source_path: absolute,
          url: mediaUrlForPath(fallbackPath),
          video_codec: codecs.videoCodec,
          audio_codec: codecs.audioCodec,
          audio_mix: audioPlan.kind,
          analysis_audio_tracks: audioPlan.tracks,
        };
      }
      return {
        ok: false,
        code: 'remux_failed',
        message: error.message || 'プレビュー用変換に失敗しました',
        path: absolute,
      };
    }
  }

  report({ phase: 'ready', pct: 100, mode: ffmpegMode, windowed: Boolean(window) });
  return {
    ok: true,
    remuxed: true,
    mode: ffmpegMode,
    encoder: ffmpegMode === 'transcode' ? videoEncoder : null,
    windowed: Boolean(window),
    window_start_sec: window?.startSec ?? 0,
    window_end_sec: window?.endSec ?? codecs.durationSec,
    path: cachedPath,
    source_path: absolute,
    url: mediaUrlForPath(cachedPath),
    video_codec: codecs.videoCodec,
    audio_codec: codecs.audioCodec,
    audio_mix: audioPlan.kind,
    analysis_audio_tracks: audioPlan.tracks,
  };
}

module.exports = {
  DIRECT_PLAYABLE,
  CHROMIUM_VIDEO,
  CHROMIUM_AUDIO,
  LONG_PREVIEW_THRESHOLD_SEC,
  PREVIEW_WINDOW_PAD_SEC,
  PREVIEW_WINDOW_MAX_SEC,
  mediaUrlForPath,
  pathFromMediaUrl,
  pathToFileURL,
  resolvePreviewMedia,
  cacheKeyForSource,
  buildPreviewRemuxArgs,
  buildPreviewTranscodeArgs,
  buildPreviewAudioPlan,
  needsCustomPreviewAudio,
  normalizePreviewTracks,
  inspectPreviewCodecs,
  isChromiumFriendlyVideo,
  isChromiumFriendlyAudio,
  parseFfmpegProgress,
  summarizeFfmpegError,
  shouldUsePreviewWindow,
  clampPreviewWindow,
};
