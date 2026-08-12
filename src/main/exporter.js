const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { renderFilename, uniqueOutputPath } = require('./export-naming');
const { buildSrtForCandidate, buildSrtDocumentsBySpeakerTrack, withUtf8Bom } = require('./srt');
const { mapSpeakerDocsToPaths } = require('./export-layout');
const {
  buildVideoEncodeArgs,
  isGpuEncoder,
  listHardwareEncoders,
  resolveVideoEncoder,
} = require('./video-encoder');
const { buildExportAudioPlan } = require('./export-audio');

function buildVideoFilters(exportConfig) {
  if (!exportConfig || exportConfig.aspect_ratio === 'source') {
    return null;
  }
  const cropMode = exportConfig.crop_mode || 'center';
  if (exportConfig.aspect_ratio === '16:9') {
    const { width, height } = parseEvenSize(
      exportConfig.target_size_16x9,
      '1920x1080',
    );
    const y = cropYExpr(cropMode, height);
    return `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}:(iw-${width})/2:${y}`;
  }
  if (exportConfig.aspect_ratio === '9:16') {
    const { width, height } = parseEvenSize(
      exportConfig.target_size_9x16,
      '1080x1920',
    );
    const y = cropYExpr(cropMode, height);
    return `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}:(iw-${width})/2:${y}`;
  }
  return null;
}

function parseEvenSize(value, fallback) {
  const raw = String(value || fallback || '');
  const parts = raw.toLowerCase().split('x').map(Number);
  let width = parts[0];
  let height = parts[1];
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 2 || height < 2) {
    const fb = String(fallback).toLowerCase().split('x').map(Number);
    width = fb[0];
    height = fb[1];
  }
  return {
    width: Math.max(2, Math.floor(width / 2) * 2),
    height: Math.max(2, Math.floor(height / 2) * 2),
  };
}

function cropYExpr(cropMode, height) {
  if (cropMode === 'top') {
    return '0';
  }
  if (cropMode === 'bottom') {
    return `ih-${height}`;
  }
  return `(ih-${height})/2`;
}

/** .partial など非標準拡張子でも muxer を明示できるようにする */
function muxerForExtension(filePathOrExt) {
  const asPathExt = path.extname(String(filePathOrExt || '')).replace(/^\./, '').toLowerCase();
  const asBareExt = String(filePathOrExt || '').replace(/^\./, '').toLowerCase();
  const ext = asPathExt || asBareExt;
  if (ext === 'mkv' || ext === 'webm') {
    return 'matroska';
  }
  if (ext === 'mp4' || ext === 'm4v') {
    return 'mp4';
  }
  if (ext === 'mov') {
    return 'mov';
  }
  return null;
}

function isFfmpegProgressLine(line) {
  const text = String(line || '').trim();
  if (!text) {
    return true;
  }
  if (/^(frame|fps|bitrate|speed|size|time|progress)=/i.test(text)) {
    return true;
  }
  if (/\belapsed=/i.test(text) && !/error|invalid|unable|failed/i.test(text)) {
    return true;
  }
  // \r 上書き進捗が連結された行
  if (/frame=\s*\d+/i.test(text) && /fps=/i.test(text)) {
    return true;
  }
  return false;
}

/**
 * ffmpeg stderr から本命エラー行を残す。
 * 進捗の \r 上書きで末尾が Conversion failed! だけになる問題を避ける。
 */
function summarizeFfmpegError(stderr, max = 1200) {
  const normalized = String(stderr || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
  const lines = normalized
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !isFfmpegProgressLine(line));

  const useful = lines.filter((line) => (
    /error|invalid|unable|failed|not found|does not|unsupported|cannot|could not|openencodesession|nvenc|qsv|amf/i.test(line)
    && !/^conversion failed!?$/i.test(line)
  ));
  const picked = (useful.length > 0 ? useful : lines).slice(-8);
  let text = picked.join('\n').trim();
  if (!text) {
    return 'ffmpeg failed';
  }
  if (text.length > max) {
    return `…${text.slice(-max)}`;
  }
  return text;
}

function runFfmpeg(ffmpegPath, args, { spawnFn = spawn } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnFn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      // 進捗で肥大化しても先頭（初期 Error）と末尾を残す
      if (stderr.length > 40000) {
        stderr = `${stderr.slice(0, 8000)}\n…\n${stderr.slice(-16000)}`;
      }
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(summarizeFfmpegError(stderr) || `ffmpeg exited with code ${code}`));
    });
  });
}

function removePartial(partialPath) {
  if (!fs.existsSync(partialPath)) {
    return;
  }
  try {
    fs.unlinkSync(partialPath);
  } catch {
    // ignore
  }
}

function buildExportArgs({
  sourcePath,
  start,
  duration,
  exportConfig,
  encoder,
  outputPath,
  partialPath,
  audioMode = 'copy',
  audioPlan = null,
}) {
  // 重要: -vf を -c:v より前に置く。逆だとフィルタ適用前にエンコーダを開き
  // Invalid argument / Could not open encoder で nvenc・libx264 両方即死する。
  const plan = audioPlan || buildExportAudioPlan(exportConfig);
  const args = [
    '-hide_banner',
    '-y',
    '-fflags',
    '+genpts',
    '-ss',
    start.toFixed(3),
    '-i',
    sourcePath,
    '-t',
    duration.toFixed(3),
  ];

  if (plan.filterComplex) {
    args.push('-filter_complex', plan.filterComplex);
  }

  args.push(
    '-map',
    '0:v:0',
    ...plan.mapArgs,
  );

  const filters = buildVideoFilters(exportConfig);
  if (filters) {
    args.push('-vf', `${filters},format=yuv420p`);
  }

  args.push(...buildVideoEncodeArgs(encoder, exportConfig));

  if (audioMode === 'aac' || !plan.preferCopy) {
    args.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2');
  } else {
    args.push('-c:a', 'copy');
  }

  args.push('-avoid_negative_ts', 'make_zero');

  const muxer = muxerForExtension(outputPath);
  if (muxer) {
    args.push('-f', muxer);
  }
  args.push(partialPath);
  return args;
}

function looksLikeAudioCopyIssue(error) {
  const text = String(error?.message || error || '').toLowerCase();
  return (
    text.includes('non-monotonous dts')
    || text.includes('non monotonically increasing dts')
    || text.includes('invalid dts')
    || (text.includes('dts') && text.includes('out of order'))
    || text.includes('adts')
    || text.includes('could not find codec parameters')
    || text.includes('packet is too small')
    || text.includes('error submitting packet to decoder')
  );
}

function attachAttempts(error, attempts) {
  const err = error instanceof Error ? error : new Error(String(error));
  err.attempts = attempts;
  return err;
}

async function exportCandidateClip({
  ffmpegPath,
  sourcePath,
  candidate,
  index,
  jobId,
  exportConfig,
  outputDir,
  clipBaseName = null,
  spawnFn,
  listHardwareEncodersFn = listHardwareEncoders,
  resolvedEncoder = null,
  onAttemptFailed = null,
}) {
  fs.mkdirSync(outputDir, { recursive: true });
  const start = Number(candidate.start_sec);
  const end = Number(candidate.end_sec);
  const duration = Math.max(0.1, end - start);
  const sourceExt = path.extname(sourcePath || '') || '.mkv';
  const fileName = clipBaseName
    ? `${clipBaseName}${sourceExt}`
    : renderFilename({
      template: exportConfig.filename_template,
      sourcePath,
      startSec: start,
      endSec: end,
      index,
      jobId,
    });

  let outputPath = path.join(outputDir, fileName);
  if (exportConfig.export_overwrite === 'rename') {
    outputPath = uniqueOutputPath(outputDir, fileName, sourcePath);
  }
  const partialPath = `${outputPath}.partial`;

  const availableGpu = resolvedEncoder
    ? null
    : await listHardwareEncodersFn(ffmpegPath, { spawnFn });
  const primaryEncoder = resolvedEncoder
    || resolveVideoEncoder(exportConfig, availableGpu || []);
  const allowFallback = exportConfig.video_encoder_fallback !== false
    && isGpuEncoder(primaryEncoder);

  const audioPlan = buildExportAudioPlan(exportConfig);

  const attempts = [];
  const recordFail = (encoder, audioMode, error) => {
    const entry = {
      encoder,
      audio_mode: audioMode,
      message: String(error?.message || error || '').slice(0, 800),
    };
    attempts.push(entry);
    if (typeof onAttemptFailed === 'function') {
      try {
        onAttemptFailed(entry);
      } catch {
        // ignore listener errors
      }
    }
  };

  const attempt = async (encoder, audioMode) => {
    const args = buildExportArgs({
      sourcePath,
      start,
      duration,
      exportConfig,
      encoder,
      outputPath,
      partialPath,
      audioMode,
      audioPlan,
    });
    await runFfmpeg(ffmpegPath, args, { spawnFn });
  };

  const runWithAudioFallback = async (encoder) => {
    if (!audioPlan.preferCopy) {
      await attempt(encoder, 'aac');
      return { encoder, audioMode: 'aac', audio_plan: audioPlan.kind };
    }
    try {
      await attempt(encoder, 'copy');
      return { encoder, audioMode: 'copy', audio_plan: audioPlan.kind };
    } catch (copyError) {
      removePartial(partialPath);
      recordFail(encoder, 'copy', copyError);
      if (!looksLikeAudioCopyIssue(copyError)) {
        throw copyError;
      }
      try {
        await attempt(encoder, 'aac');
        return { encoder, audioMode: 'aac', audio_fallback: true, audio_plan: audioPlan.kind };
      } catch (aacError) {
        removePartial(partialPath);
        recordFail(encoder, 'aac', aacError);
        throw aacError;
      }
    }
  };

  let usedEncoder = primaryEncoder;
  let audioMode = 'copy';
  let audioFallback = false;
  try {
    const result = await runWithAudioFallback(primaryEncoder);
    usedEncoder = result.encoder;
    audioMode = result.audioMode;
    audioFallback = Boolean(result.audio_fallback);
  } catch (error) {
    removePartial(partialPath);
    if (!allowFallback) {
      throw attachAttempts(error, attempts);
    }
    const primaryMessage = String(error?.message || error || '');
    usedEncoder = 'libx264';
    try {
      const result = await runWithAudioFallback('libx264');
      audioMode = result.audioMode;
      audioFallback = Boolean(result.audio_fallback);
    } catch (fallbackError) {
      removePartial(partialPath);
      throw attachAttempts(
        new Error(
          `GPUエンコード(${primaryEncoder})に失敗し、CPUフォールバックも失敗しました`
          + ` | GPU: ${primaryMessage.slice(0, 400)}`
          + ` | CPU: ${String(fallbackError.message || fallbackError).slice(0, 400)}`,
        ),
        attempts,
      );
    }
  }

  fs.renameSync(partialPath, outputPath);

  let srtPath = null;
  const srtTrackPaths = [];
  const clipBase = outputPath.replace(path.extname(outputPath), '');
  const speakerDocs = buildSrtDocumentsBySpeakerTrack(candidate.transcripts || [], {
    timeOffset: Number(candidate.start_sec) || 0,
  });
  const mapped = mapSpeakerDocsToPaths(speakerDocs, {
    dir: path.dirname(outputPath),
    prefix: `${path.basename(clipBase)}_`,
    trackNames: exportConfig.track_names || {},
    trackLabels: exportConfig.track_labels || {},
  });
  for (const item of mapped) {
    fs.writeFileSync(item.path, withUtf8Bom(item.content), 'utf8');
    srtTrackPaths.push({
      track: item.track,
      label: item.label,
      name: item.name,
      path: item.path,
    });
  }
  if (exportConfig.save_transcript_file) {
    const srtContent = buildSrtForCandidate(candidate);
    if (srtContent) {
      srtPath = `${clipBase}.srt`;
      fs.writeFileSync(srtPath, withUtf8Bom(srtContent), 'utf8');
    }
  }

  return {
    candidate_id: candidate.id,
    path: outputPath,
    srt_path: srtPath,
    srt_track_paths: srtTrackPaths,
    ass_path: null,
    status: 'success',
    encoder: usedEncoder,
    audio_mode: audioMode,
    audio_fallback: audioFallback,
    attempts,
  };
}

module.exports = {
  buildVideoFilters,
  buildExportArgs,
  exportCandidateClip,
  muxerForExtension,
  runFfmpeg,
  looksLikeAudioCopyIssue,
  summarizeFfmpegError,
  isFfmpegProgressLine,
};
