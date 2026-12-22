const { exportCandidateClip } = require('./exporter');
const { createExportLog } = require('./diagnostics-log');
const {
  listHardwareEncoders,
  resolveVideoEncoder,
} = require('./video-encoder');
const { resolveExportFps } = require('./timecode');
const {
  buildResolveMarkerCsv,
  buildResolveMarkerEdl,
} = require('./resolve-markers');
const { buildSrtDocumentsBySpeakerTrack, withUtf8Bom } = require('./srt');
const {
  highlightClipBaseName,
  mapSpeakerDocsToPaths,
  resolveJobExportRoot,
} = require('./export-layout');
const path = require('node:path');
const fs = require('node:fs');
const { pickExportSettings } = require('./export-settings');

function nowIso() {
  return new Date().toISOString();
}

function isOutputWriteError(error) {
  return error?.code === 'EACCES' || error?.code === 'EPERM' || error?.code === 'EROFS';
}

function describeOutputDirError(error) {
  if (error?.code === 'output_dir_missing') {
    return {
      code: 'output_dir_missing',
      message: '出力フォルダが未設定です',
    };
  }
  if (isOutputWriteError(error)) {
    return {
      code: 'output_not_writable',
      message: '出力先へ書き込めません。フォルダを選び直してください',
    };
  }
  return {
    code: 'export_failed',
    message: error?.message || '書き出しに失敗しました',
  };
}

function probeOutputDirWritable(outputDir) {
  const dir = String(outputDir || '').trim();
  if (!dir) {
    const error = new Error('出力フォルダが未設定です');
    error.code = 'output_dir_missing';
    throw error;
  }
  fs.mkdirSync(dir, { recursive: true });
  const probePath = path.join(dir, `.so-highlight-write-${process.pid}-${Date.now()}`);
  try {
    fs.writeFileSync(probePath, 'ok');
  } finally {
    try {
      fs.unlinkSync(probePath);
    } catch {
      // 書けない場所では削除も失敗しうる。判定は書き込み側で行う
    }
  }
}

class ExportQueue {
  constructor({
    jobStore,
    readAppConfig,
    resolveFfmpegPath,
    logsDir = null,
    maxConcurrent = 1,
    emit,
    exportCandidateClipFn = exportCandidateClip,
    listHardwareEncodersFn = listHardwareEncoders,
  }) {
    this.jobStore = jobStore;
    this.readAppConfig = readAppConfig;
    this.resolveFfmpegPath = resolveFfmpegPath;
    this.logsDir = logsDir || null;
    this.maxConcurrent = maxConcurrent;
    this.emit = emit || (() => {});
    this.exportCandidateClipFn = exportCandidateClipFn;
    this.listHardwareEncodersFn = listHardwareEncodersFn;
    this.active = 0;
    this.queue = [];
    this.runningIds = new Set();
  }

  enqueue(jobId) {
    if (this.queue.includes(jobId) || this.runningIds.has(jobId)) {
      return { ok: true };
    }
    const job = this.jobStore.read(jobId);
    if (job.status !== 'ready_for_review' && job.status !== 'completed' && job.status !== 'failed') {
      return {
        ok: false,
        code: 'invalid_status',
        message: `書き出しできない状態です: ${job.status}`,
      };
    }
    const selected = (job.candidates || []).filter((item) => item.selected);
    if (selected.length === 0) {
      return {
        ok: false,
        code: 'no_selection',
        message: '採用候補がありません',
      };
    }

    try {
      probeOutputDirWritable(this.readAppConfig()?.export?.output_dir);
    } catch (error) {
      return {
        ok: false,
        ...describeOutputDirError(error),
      };
    }

    this.queue.push(jobId);
    this.#pump();
    return { ok: true };
  }

  #pump() {
    while (this.active < this.maxConcurrent && this.queue.length > 0) {
      const jobId = this.queue.shift();
      this.active += 1;
      this.runningIds.add(jobId);
      this.#run(jobId)
        .catch((error) => {
          this.#failExport(jobId, error);
        })
        .finally(() => {
          this.active -= 1;
          this.runningIds.delete(jobId);
          this.#pump();
        });
    }
  }

  async #run(jobId) {
    let job = this.jobStore.read(jobId);
    const config = this.readAppConfig();
    const ffmpegPath = this.resolveFfmpegPath();
    if (!ffmpegPath) {
      job.status = 'failed';
      job.error = {
        code: 'ffmpeg_missing',
        message: 'FFmpeg が見つかりません',
      };
      job.timestamps.finished_at = nowIso();
      this.jobStore.write(job);
      this.emit('jobs-changed');
      return;
    }

    const selected = (job.candidates || []).filter((item) => item.selected);
    job.status = 'exporting';
    job.error = null;
    job.timestamps.export_started_at = nowIso();
    job.progress = {
      phase: 'export',
      label: '書き出し',
      current: 0,
      total: selected.length,
      pct: 90,
    };
    job.outputs = selected.map((candidate) => ({
      candidate_id: candidate.id,
      path: null,
      srt_path: null,
      ass_path: null,
      status: 'pending',
    }));
    job.resolve_exports = null;

    let resolvedEncoder = config.export?.video_encoder || 'auto';
    try {
      const availableGpu = await this.listHardwareEncodersFn(ffmpegPath);
      resolvedEncoder = resolveVideoEncoder(config.export, availableGpu);
    } catch {
      resolvedEncoder = config.export?.video_encoder === 'auto'
        ? 'libx264'
        : (config.export?.video_encoder || 'libx264');
    }

    job.export_runtime = {
      preferred: config.export?.video_encoder || 'auto',
      encoder: resolvedEncoder,
    };
    job = this.jobStore.write(job);
    this.emit('jobs-changed');

    let diag = null;
    if (this.logsDir) {
      try {
        diag = createExportLog({
          logsDir: this.logsDir,
          jobId: job.id,
          logFullPaths: Boolean(config.privacy?.log_full_paths),
        });
        job.diagnostics_export_log = diag.fileName;
        job = this.jobStore.write(job);
        diag.info('export_queue_start', {
          selected: selected.length,
          preferred: config.export?.video_encoder || 'auto',
          encoder: resolvedEncoder,
          aspect_ratio: config.export?.aspect_ratio || 'source',
        });
      } catch {
        diag = null;
      }
    }

    const outputs = [];
    let failures = 0;
    let successes = 0;
    try {
      const { title, rootDir, highlightDir } = resolveJobExportRoot(
        config.export.output_dir,
        job,
      );
      probeOutputDirWritable(config.export.output_dir);
      fs.mkdirSync(highlightDir, { recursive: true });
      job.export_title = title;
      job.export_root_dir = rootDir;
      job = this.jobStore.write(job);
      for (let index = 0; index < selected.length; index += 1) {
        const candidate = selected[index];
        job.progress = {
          phase: 'export',
          label: '書き出し',
          current: index + 1,
          total: selected.length,
          pct: Math.min(99, 90 + Math.round(9 * (index / Math.max(1, selected.length)))),
        };
        job = this.jobStore.write(job);
        this.emit('jobs-changed');
        diag?.info('export_clip_start', {
          index: index + 1,
          total: selected.length,
          candidate_id: candidate.id,
          start_sec: candidate.start_sec,
          end_sec: candidate.end_sec,
          encoder: resolvedEncoder,
        });
        try {
          const output = await this.exportCandidateClipFn({
            ffmpegPath,
            sourcePath: job.source.path,
            candidate,
            index: index + 1,
            jobId: job.id,
            exportConfig: {
              ...config.export,
              track_names: job.settings_snapshot?.track_names || {},
              track_labels: job.settings_snapshot?.track_labels || {},
            },
            outputDir: highlightDir,
            clipBaseName: highlightClipBaseName(index + 1, candidate.start_sec),
            resolvedEncoder,
            onAttemptFailed: (entry) => {
              diag?.error('export_attempt_failed', {
                candidate_id: candidate.id,
                index: index + 1,
                ...entry,
              });
            },
          });
          outputs.push({
            ...output,
            description: candidate.description || null,
            description_path: null,
          });
          successes += 1;
          if (output.encoder) {
            resolvedEncoder = output.encoder;
            job.export_runtime = {
              ...(job.export_runtime || {}),
              encoder: output.encoder,
              preferred: config.export?.video_encoder || 'auto',
            };
          }
          diag?.info('export_clip_done', {
            candidate_id: candidate.id,
            encoder: output.encoder,
            audio_mode: output.audio_mode || 'copy',
            audio_fallback: Boolean(output.audio_fallback),
            attempt_count: Array.isArray(output.attempts) ? output.attempts.length : 0,
          });
        } catch (error) {
          failures += 1;
          const message = error.message || String(error);
          const attempts = Array.isArray(error.attempts) ? error.attempts : [];
          outputs.push({
            candidate_id: candidate.id,
            path: null,
            srt_path: null,
            ass_path: null,
            description: candidate.description || null,
            description_path: null,
            status: 'failed',
            error: message,
            attempts,
          });
          diag?.error('export_clip_failed', {
            candidate_id: candidate.id,
            index: index + 1,
            message: message.slice(0, 1200),
            attempts,
          });
        }
        job.outputs = outputs;
        job = this.jobStore.write(job);
        this.emit('jobs-changed');
      }

      // Resolve マーカー + 採用区間の元尺 SRT（話者別）
      try {
        const exportSettings = pickExportSettings(config.export || {});
        const fps = resolveExportFps(exportSettings, job.media);
        const resolvePaths = {
          root_dir: rootDir,
          title,
        };
        if (exportSettings.export_resolve_markers) {
          const edlPath = path.join(rootDir, 'source_markers.edl');
          const csvPath = path.join(rootDir, 'source_markers.csv');
          fs.writeFileSync(
            edlPath,
            buildResolveMarkerEdl(selected, {
              fps,
              title: title || `SO Highlight ${job.id}`,
            }),
            'utf8',
          );
          fs.writeFileSync(
            csvPath,
            buildResolveMarkerCsv(selected, { fps }),
            'utf8',
          );
          resolvePaths.markers_edl = edlPath;
          resolvePaths.markers_csv = csvPath;
        }
        const sourceTranscripts = selected.flatMap((item) => item.transcripts || []);
        const srtDocs = buildSrtDocumentsBySpeakerTrack(sourceTranscripts);
        if (srtDocs.length > 0) {
          const mapped = mapSpeakerDocsToPaths(srtDocs, {
            dir: rootDir,
            prefix: 'source_selected_',
            trackNames: job.settings_snapshot?.track_names || {},
            trackLabels: job.settings_snapshot?.track_labels || {},
          });
          resolvePaths.srt_source_tracks = mapped.map((item) => {
            fs.writeFileSync(item.path, withUtf8Bom(item.content), 'utf8');
            return {
              track: item.track,
              label: item.label,
              name: item.name,
              path: item.path,
            };
          });
        }
        job.resolve_exports = {
          fps,
          ...resolvePaths,
        };
        diag?.info('resolve_sidecar_written', {
          fps,
          ...resolvePaths,
          selected: selected.length,
        });
      } catch (error) {
        diag?.warn('resolve_sidecar_failed', {
          message: String(error.message || error).slice(0, 800),
        });
      }

      if (failures > 0 && successes === 0) {
        job.status = 'failed';
        job.error = {
          code: 'export_failed',
          message: `${failures} 件すべて書き出しに失敗しました`,
        };
      } else if (failures > 0) {
        // 一部成功は completed（成功分は出力済み）。失敗内訳は outputs / メッセージで確認
        job.status = 'completed';
        job.error = {
          code: 'export_partial',
          message: `${successes} 件成功 / ${failures} 件失敗。失敗した候補は outputs を確認してください`,
        };
      } else {
        job.status = 'completed';
        job.error = null;
      }
      job.progress = null;
      job.timestamps.finished_at = nowIso();
      this.jobStore.write(job);
      this.emit('jobs-changed');
      diag?.info('export_queue_done', {
        successes,
        failures,
        encoder: job.export_runtime?.encoder || resolvedEncoder,
      });
    } catch (error) {
      this.#failExport(jobId, error, diag);
    } finally {
      diag?.close('log_close');
    }
  }

  #failExport(jobId, error, diag = null) {
    if (!this.jobStore.exists(jobId)) {
      return;
    }
    const job = this.jobStore.read(jobId);
    if (job.status !== 'exporting') {
      return;
    }
    const described = describeOutputDirError(error);
    job.status = 'failed';
    job.error = described;
    job.progress = null;
    job.timestamps = {
      ...(job.timestamps || {}),
      finished_at: nowIso(),
    };
    this.jobStore.write(job);
    this.emit('jobs-changed');
    diag?.error('export_queue_failed', {
      code: described.code,
      message: String(described.message || '').slice(0, 800),
    });
  }
}

module.exports = { ExportQueue, probeOutputDirWritable, describeOutputDirError };
