const fs = require('node:fs');
const path = require('node:path');
const { probeMediaFile } = require('./media-probe');
const {
  buildSettingsSnapshot,
  ensureDefaultProfile,
  readProfile,
} = require('./profiles');
const { attachHighlightDescriptions } = require('./highlight-description');
const { refreshJobsWithDescriptions } = require('./job-descriptions');
const { createAnalyzeLog } = require('./diagnostics-log');
const { isCancelError } = require('./process-tree');
const { migrateRetiredAsrModel } = require('./whisper-models');

function nowIso() {
  return new Date().toISOString();
}

function migrateSnapshotWhisperModel(snapshot, modelsDir) {
  if (!snapshot?.whisper?.model) {
    return snapshot;
  }
  const modelName = migrateRetiredAsrModel(snapshot.whisper.model);
  if (modelName === snapshot.whisper.model) {
    return snapshot;
  }
  return {
    ...snapshot,
    whisper: {
      ...snapshot.whisper,
      model: modelName,
      model_path: modelsDir ? path.join(modelsDir, modelName) : snapshot.whisper.model_path,
    },
  };
}

class AnalysisQueue {
  constructor({
    jobStore,
    profilesDir,
    cacheDir,
    modelsDir,
    logsDir,
    readAppConfig,
    resolveFfmpegPath,
    resolveFfprobePath,
    sidecar,
    maxConcurrent = 1,
    emit,
    probeMediaFileFn = probeMediaFile,
    pregenerateThumbnailsFn = null,
  }) {
    this.jobStore = jobStore;
    this.profilesDir = profilesDir;
    this.cacheDir = cacheDir;
    this.modelsDir = modelsDir || null;
    this.logsDir = logsDir || null;
    this.readAppConfig = readAppConfig;
    this.resolveFfmpegPath = resolveFfmpegPath;
    this.resolveFfprobePath = resolveFfprobePath || (() => null);
    this.sidecar = sidecar;
    this.maxConcurrent = maxConcurrent;
    this.emit = emit || (() => {});
    this.probeMediaFileFn = probeMediaFileFn;
    this.pregenerateThumbnailsFn = pregenerateThumbnailsFn;
    this.active = 0;
    /** @type {{ jobId: string, kind: 'analyze' | 'full_transcript' }[]} */
    this.queue = [];
    /** @type {Set<string>} keys like "analyze:jobId" */
    this.runningKeys = new Set();
    /** @type {Map<string, 'analyze' | 'full_transcript'>} */
    this.runningByJobId = new Map();
  }

  #itemKey({ jobId, kind }) {
    return `${kind}:${jobId}`;
  }

  listJobs() {
    const jobs = this.jobStore.list().sort((left, right) => {
      const leftAt = left.timestamps?.created_at || '';
      const rightAt = right.timestamps?.created_at || '';
      return rightAt.localeCompare(leftAt);
    });
    // 再解析なしで説明文設定（あらすじ等）を反映
    try {
      const config = this.readAppConfig();
      return refreshJobsWithDescriptions(jobs, config);
    } catch {
      return jobs;
    }
  }

  enqueueQueuedJobs() {
    for (const job of this.listJobs()) {
      // media 未検査の queued は起動時に回さない（取り込み中の残骸を誤解析しない）
      if (job.status === 'queued' && job.media?.audio_streams?.length) {
        this.enqueue(job.id);
      }
    }
  }

  enqueue(jobId) {
    this.#enqueueItem({ jobId, kind: 'analyze' });
  }

  /**
   * 解析済みジョブのフル尺文字起こし（F25）。job.status は変えない。
   */
  enqueueFullTranscript(jobId) {
    if (!this.jobStore.exists(jobId)) {
      throw new Error('ジョブが見つかりません');
    }
    const job = this.jobStore.read(jobId);
    if (!job.media?.audio_streams?.length && !job.source?.path) {
      throw new Error('メディア情報がありません。先に解析を完了してください');
    }
    const ft = job.full_transcript || {};
    if (ft.status === 'queued' || ft.status === 'running') {
      return { ok: true, already: true };
    }
    job.full_transcript = {
      status: 'queued',
      pct: 0,
      paths: null,
      generated_at: null,
      error: null,
      detail: null,
    };
    this.jobStore.write(job);
    this.emit('jobs-changed');
    this.#enqueueItem({ jobId, kind: 'full_transcript' });
    return { ok: true };
  }

  #enqueueItem(item) {
    const key = this.#itemKey(item);
    if (this.queue.some((queued) => this.#itemKey(queued) === key) || this.runningKeys.has(key)) {
      return;
    }
    this.queue.push(item);
    this.#pump();
  }

  requeue(jobId) {
    const job = this.jobStore.read(jobId);
    job.status = 'queued';
    job.error = null;
    job.progress = null;
    job.candidates = [];
    job.timestamps.finished_at = null;
    job.timestamps.analyzed_at = null;
    job.timestamps.started_at = null;
    this.jobStore.write(job);
    this.emit('jobs-changed');
    this.enqueue(jobId);
  }

  /**
   * 待ち／実行中の解析またはフル尺転写を止める（F20 / F25）。
   * @param {string} jobId
   * @param {{ markCancelled?: boolean }} [options]
   *   markCancelled=false は削除直前用（ジョブ JSON を触らない）
   */
  cancel(jobId, { markCancelled = true } = {}) {
    this.queue = this.queue.filter((item) => item.jobId !== jobId);
    const runningKind = this.runningByJobId.get(jobId);
    const wasRunning = Boolean(runningKind);
    if (wasRunning && typeof this.sidecar?.abort === 'function') {
      this.sidecar.abort('cancelled');
    }

    if (!markCancelled || !this.jobStore.exists(jobId)) {
      return { ok: true, aborted: wasRunning, kind: runningKind || null };
    }

    const job = this.jobStore.read(jobId);

    if (runningKind === 'full_transcript'
      || job.full_transcript?.status === 'queued'
      || job.full_transcript?.status === 'running') {
      job.full_transcript = {
        ...(job.full_transcript || {}),
        status: 'cancelled',
        pct: job.full_transcript?.pct || 0,
        error: null,
        detail: null,
      };
      this.jobStore.write(job);
      this.emit('jobs-changed');
      // フル尺実行中は job.status を触らない（解析キャンセルと混同しない）
      if (runningKind === 'full_transcript' || !wasRunning) {
        return { ok: true, aborted: wasRunning, kind: 'full_transcript' };
      }
    }

    const active = job.status === 'queued'
      || job.status === 'analyzing'
      || job.status === 'transcribing'
      || job.status === 'inspecting';
    if (!active && !wasRunning) {
      return { ok: true, aborted: false, kind: null };
    }

    job.status = 'cancelled';
    job.error = null;
    job.progress = null;
    job.timestamps.finished_at = nowIso();
    this.jobStore.write(job);
    this.emit('jobs-changed');
    return { ok: true, aborted: wasRunning, kind: runningKind || 'analyze' };
  }

  #pump() {
    while (this.active < this.maxConcurrent && this.queue.length > 0) {
      const item = this.queue.shift();
      const key = this.#itemKey(item);
      this.active += 1;
      this.runningKeys.add(key);
      this.runningByJobId.set(item.jobId, item.kind);
      const runner = item.kind === 'full_transcript'
        ? this.#runFullTranscript(item.jobId)
        : this.#run(item.jobId);
      runner
        .catch(() => {})
        .finally(() => {
          this.active -= 1;
          this.runningKeys.delete(key);
          if (this.runningByJobId.get(item.jobId) === item.kind) {
            this.runningByJobId.delete(item.jobId);
          }
          this.#pump();
        });
    }
  }

  async #ensureMedia(job) {
    if (job.media?.audio_streams?.length) {
      return job;
    }
    const ffprobePath = this.resolveFfprobePath();
    if (!ffprobePath) {
      throw new Error(
        'メディア検査が未完了です。FFprobe を確認してから再解析してください',
      );
    }
    if (!job.source?.path) {
      throw new Error('ソースファイルパスがありません');
    }
    const inspected = await this.probeMediaFileFn(ffprobePath, job.source.path);
    if (!inspected.ok) {
      throw new Error(
        inspected.message || `メディア検査に失敗しました（${inspected.code}）`,
      );
    }
    job.media = inspected.media;
    return job;
  }

  async #run(jobId) {
    if (!this.jobStore.exists(jobId)) {
      return;
    }
    let job = this.jobStore.read(jobId);
    if (job.status !== 'queued') {
      return;
    }

    const config = this.readAppConfig();
    ensureDefaultProfile(this.profilesDir);
    const profile = readProfile(
      this.profilesDir,
      job.profile_id || config.watch.default_profile_id || 'default',
    );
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

    job.status = 'analyzing';
    job.profile_name = profile.name;
    const modelName = migrateRetiredAsrModel(config.whisper?.model || 'base');
    const modelPath = this.modelsDir
      ? path.join(this.modelsDir, modelName)
      : null;
    job.settings_snapshot = buildSettingsSnapshot(
      profile,
      config.export,
      {
        ...config.whisper,
        model_path: modelPath,
        haas_python: config.whisper?.haas_python
          || config.setup?.haas_python
          || null,
        haas_repo: config.whisper?.haas_repo
          || config.setup?.haas_repo
          || null,
      },
    );
    job.whisper = {
      ...(job.whisper || {}),
      model: modelName,
      device: null,
      compute_type: config.whisper?.compute_type || 'auto',
      device_fallback: false,
      stub_reason: null,
    };
    job.timestamps.started_at = job.timestamps.started_at || nowIso();
    job.error = null;
    job.progress = {
      phase: 'starting',
      label: '解析準備',
      current: 0,
      total: 0,
      pct: 22,
    };
    if (!this.jobStore.exists(jobId)) {
      return;
    }
    job = this.jobStore.write(job);
    this.emit('jobs-changed');

    const cacheDir = path.join(this.cacheDir, job.id);
    fs.mkdirSync(cacheDir, { recursive: true });

    let diag = null;
    if (this.logsDir) {
      try {
        diag = createAnalyzeLog({
          logsDir: this.logsDir,
          jobId: job.id,
          logFullPaths: Boolean(config.privacy?.log_full_paths),
        });
        job.diagnostics_log = diag.fileName;
        job = this.jobStore.write(job);
        diag.info('analyze_queue_start', {
          model: modelName,
          device_pref: config.whisper?.device || 'auto',
          compute_pref: config.whisper?.compute_type || 'auto',
          tracks: job.settings_snapshot?.analysis_audio_tracks || [],
          duration_sec: job.media?.duration_sec || null,
        });
      } catch {
        diag = null;
      }
    }

    const onSidecarStderr = (text) => {
      diag?.warn('sidecar_stderr', { text: String(text || '').slice(0, 1500) });
    };
    if (diag && this.sidecar?.on) {
      this.sidecar.on('stderr', onSidecarStderr);
    }

    try {
      job = await this.#ensureMedia(job);
      if (!this.jobStore.exists(jobId)) {
        return;
      }
      // ensureMedia の media を先に保存してから cancel 判定用に読み直す
      job = this.jobStore.write(job);
      job = this.jobStore.read(jobId);
      if (job.status === 'cancelled') {
        return;
      }
      this.emit('jobs-changed');

      const expected = job.settings_snapshot.expected_audio_track_count;
      const actual = job.media?.audio_streams?.length;
      if (expected != null && actual != null && expected !== actual) {
        throw new Error(
          `音声トラック数が想定と異なります（expected=${expected}, actual=${actual}）`,
        );
      }
      const selected = job.settings_snapshot.analysis_audio_tracks || [];
      const available = (job.media?.audio_streams || []).map(
        (stream) => Number(stream.index),
      );
      for (const track of selected) {
        const trackNo = Number(track);
        if (!available.includes(trackNo)) {
          throw new Error(
            `指定トラックが存在しません: ${trackNo}`
            + `（ファイル内の音声トラック: ${available.length > 0 ? available.join(', ') : 'なし'}）`,
          );
        }
      }

      let lastProgressEmitAt = 0;
      let lastEmittedKey = '';
      const applySidecarProgress = (progress, { force = false } = {}) => {
        if (!this.jobStore.exists(jobId)) {
          return;
        }
        const live = this.jobStore.read(jobId);
        if (live.status === 'cancelled') {
          return;
        }
        const nextProgress = {
          phase: progress.phase || 'analyzing',
          label: progress.label || '解析中',
          current: Number(progress.current) || 0,
          total: Number(progress.total) || 0,
          pct: Math.max(0, Math.min(99, Number(progress.pct) || 0)),
          detail: progress.detail || null,
        };
        const progressKey = [
          nextProgress.phase,
          nextProgress.current,
          nextProgress.total,
          nextProgress.detail || '',
        ].join(':');
        if (progressKey !== lastEmittedKey) {
          force = true;
        }
        job.progress = nextProgress;
        if (progress.whisper_device || progress.whisper_compute_type || progress.whisper_model) {
          job.whisper = {
            ...(job.whisper || {}),
            model: progress.whisper_model
              || job.whisper?.model
              || job.settings_snapshot?.whisper?.model
              || null,
            device: progress.whisper_device || job.whisper?.device || null,
            compute_type: progress.whisper_compute_type || job.whisper?.compute_type || null,
            device_fallback: progress.whisper_device_fallback != null
              ? Boolean(progress.whisper_device_fallback)
              : Boolean(job.whisper?.device_fallback),
            cuda_runtime: progress.whisper_cuda_runtime || job.whisper?.cuda_runtime || null,
            device_fallback_reason: progress.whisper_device_fallback_reason
              || job.whisper?.device_fallback_reason
              || null,
          };
          force = true;
        }
        job.status = progress.phase === 'whisper' || progress.phase === 'scoring'
          ? 'transcribing'
          : 'analyzing';
        if (force) {
          diag?.info('progress', {
            phase: nextProgress.phase,
            current: nextProgress.current,
            total: nextProgress.total,
            pct: nextProgress.pct,
            detail: nextProgress.detail,
            device: job.whisper?.device || null,
            compute_type: job.whisper?.compute_type || null,
          });
        }
        const now = Date.now();
        if (!force && now - lastProgressEmitAt < 700) {
          return;
        }
        lastProgressEmitAt = now;
        lastEmittedKey = progressKey;
        job = this.jobStore.write(job);
        this.emit('jobs-changed');
      };

      job.settings_snapshot = migrateSnapshotWhisperModel(job.settings_snapshot, this.modelsDir);
      const response = await this.sidecar.request('analyze', {
        source: job.source,
        media: job.media,
        settings_snapshot: job.settings_snapshot,
        ffmpeg_path: ffmpegPath,
        cache_dir: cacheDir,
      }, {
        timeoutMs: 2 * 60 * 60 * 1000,
        onProgress: (progress) => applySidecarProgress(progress),
        onLog: (entry) => {
          const level = entry?.level === 'error' || entry?.level === 'warn'
            ? entry.level
            : 'info';
          diag?.[level]?.(entry?.event || 'sidecar_log', entry?.data || {});
        },
      });

      if (!this.jobStore.exists(jobId)) {
        return;
      }
      job = this.jobStore.read(jobId);
      if (job.status === 'cancelled') {
        return;
      }
      applySidecarProgress({
        phase: 'scoring',
        label: 'スコア計算',
        current: 1,
        total: 1,
        pct: 99,
      }, { force: true });
      const descriptionFormat = config.highlight_description?.format;
      const descriptionEnabled = config.highlight_description?.enabled !== false;
      const idPrefix = config.highlight_description?.id_prefix !== false;
      const maxChars = config.highlight_description?.max_chars;
      job.candidates = descriptionEnabled
        ? attachHighlightDescriptions(response.candidates || [], {
          format: descriptionFormat,
          idPrefix,
          maxChars,
        })
        : (response.candidates || []);
      job.whisper = {
        backend: response.whisper_backend || null,
        stub_reason: response.whisper_stub_reason || null,
        model: job.settings_snapshot?.whisper?.model || config.whisper?.model || null,
        device: response.whisper_device || null,
        compute_type: response.whisper_compute_type || null,
        device_fallback: Boolean(response.whisper_device_fallback),
        cuda_runtime: response.whisper_cuda_runtime || null,
        device_fallback_reason: response.whisper_device_fallback_reason || null,
      };
      job.status = 'ready_for_review';
      job.error = null;
      job.progress = null;
      job.timestamps.analyzed_at = nowIso();
      this.jobStore.write(job);
      this.emit('jobs-changed');
      this.#pregenerateThumbs(job);
      diag?.info('analyze_queue_done', {
        candidate_count: (job.candidates || []).length,
        device: job.whisper?.device,
        compute_type: job.whisper?.compute_type,
        device_fallback: job.whisper?.device_fallback,
      });
    } catch (error) {
      if (!this.jobStore.exists(jobId)) {
        return;
      }
      job = this.jobStore.read(jobId);
      if (job.status === 'cancelled' || isCancelError(error)) {
        if (job.status !== 'cancelled') {
          job.status = 'cancelled';
          job.error = null;
          job.progress = null;
          job.timestamps.finished_at = nowIso();
          this.jobStore.write(job);
          this.emit('jobs-changed');
        }
        diag?.info('analyze_queue_cancelled', {
          message: error.message || String(error),
        });
        return;
      }
      job.status = 'failed';
      job.error = {
        code: 'analyze_failed',
        message: error.message || String(error),
      };
      job.progress = null;
      job.timestamps.finished_at = nowIso();
      this.jobStore.write(job);
      this.emit('jobs-changed');
      diag?.error('analyze_queue_failed', {
        message: error.message || String(error),
      });
    } finally {
      if (diag && this.sidecar?.removeListener) {
        this.sidecar.removeListener('stderr', onSidecarStderr);
      }
      diag?.close('log_close');
    }
  }

  async #runFullTranscript(jobId) {
    if (!this.jobStore.exists(jobId)) {
      return;
    }
    let job = this.jobStore.read(jobId);
    const config = this.readAppConfig();
    const ffmpegPath = this.resolveFfmpegPath();
    if (!ffmpegPath) {
      job.full_transcript = {
        status: 'failed',
        pct: 0,
        paths: null,
        generated_at: null,
        error: { code: 'ffmpeg_missing', message: 'FFmpeg が見つかりません' },
        detail: null,
      };
      this.jobStore.write(job);
      this.emit('jobs-changed');
      return;
    }

    job.full_transcript = {
      status: 'running',
      pct: 2,
      paths: null,
      generated_at: null,
      error: null,
      detail: '準備中',
    };
    job = this.jobStore.write(job);
    this.emit('jobs-changed');

    const cacheDir = path.join(this.cacheDir, job.id);
    fs.mkdirSync(cacheDir, { recursive: true });

    let diag = null;
    if (this.logsDir) {
      try {
        diag = createAnalyzeLog({
          logsDir: this.logsDir,
          jobId: `${job.id}_full`,
          logFullPaths: Boolean(config.privacy?.log_full_paths),
        });
        diag.info('full_transcript_start', {
          tracks: job.settings_snapshot?.analysis_audio_tracks || [],
          duration_sec: job.media?.duration_sec || null,
        });
      } catch {
        diag = null;
      }
    }

    const onSidecarStderr = (text) => {
      diag?.warn('sidecar_stderr', { text: String(text || '').slice(0, 1500) });
    };
    if (diag && this.sidecar?.on) {
      this.sidecar.on('stderr', onSidecarStderr);
    }

    try {
      job = await this.#ensureMedia(job);
      if (!this.jobStore.exists(jobId)) {
        return;
      }
      job = this.jobStore.write(job);
      job = this.jobStore.read(jobId);
      if (job.full_transcript?.status === 'cancelled') {
        return;
      }

      // settings_snapshot が無い場合（古いジョブ）はプロファイルから再構築
      if (!job.settings_snapshot) {
        ensureDefaultProfile(this.profilesDir);
        const profile = readProfile(
          this.profilesDir,
          job.profile_id || config.watch.default_profile_id || 'default',
        );
        const modelName = migrateRetiredAsrModel(config.whisper?.model || 'base');
        const modelPath = this.modelsDir
          ? path.join(this.modelsDir, modelName)
          : null;
        job.settings_snapshot = buildSettingsSnapshot(
          profile,
          config.export,
          {
            ...config.whisper,
            model_path: modelPath,
            haas_python: config.whisper?.haas_python
              || config.setup?.haas_python
              || null,
            haas_repo: config.whisper?.haas_repo
              || config.setup?.haas_repo
              || null,
          },
        );
        job = this.jobStore.write(job);
      }

      let lastProgressEmitAt = 0;
      const applyProgress = (progress, { force = false } = {}) => {
        if (!this.jobStore.exists(jobId)) {
          return;
        }
        const live = this.jobStore.read(jobId);
        if (live.full_transcript?.status === 'cancelled') {
          return;
        }
        const pct = Math.max(0, Math.min(99, Number(progress.pct) || 0));
        job.full_transcript = {
          ...(job.full_transcript || {}),
          status: 'running',
          pct,
          detail: progress.detail || progress.label || null,
          error: null,
        };
        const now = Date.now();
        if (!force && now - lastProgressEmitAt < 700) {
          return;
        }
        lastProgressEmitAt = now;
        job = this.jobStore.write(job);
        this.emit('jobs-changed');
      };

      job.settings_snapshot = migrateSnapshotWhisperModel(job.settings_snapshot, this.modelsDir);
      const response = await this.sidecar.request('transcribe_full', {
        source: job.source,
        media: job.media,
        settings_snapshot: job.settings_snapshot,
        ffmpeg_path: ffmpegPath,
        cache_dir: cacheDir,
      }, {
        timeoutMs: 4 * 60 * 60 * 1000,
        onProgress: (progress) => applyProgress(progress),
        onLog: (entry) => {
          const level = entry?.level === 'error' || entry?.level === 'warn'
            ? entry.level
            : 'info';
          diag?.[level]?.(entry?.event || 'sidecar_log', entry?.data || {});
        },
      });

      if (!this.jobStore.exists(jobId)) {
        return;
      }
      job = this.jobStore.read(jobId);
      if (job.full_transcript?.status === 'cancelled') {
        return;
      }

      const { writeFullTranscriptOutputs } = require('./full-transcript');
      const written = writeFullTranscriptOutputs({
        job,
        transcripts: response.transcripts || [],
        exportConfig: config.export,
        media: job.media,
      });

      job.full_transcript = {
        status: 'completed',
        pct: 100,
        paths: written.paths,
        generated_at: nowIso(),
        error: null,
        detail: null,
        fps: written.fps,
        transcript_count: (response.transcripts || []).length,
      };
      this.jobStore.write(job);
      this.emit('jobs-changed');
      diag?.info('full_transcript_done', {
        paths: written.paths,
        transcript_count: (response.transcripts || []).length,
      });
    } catch (error) {
      if (!this.jobStore.exists(jobId)) {
        return;
      }
      job = this.jobStore.read(jobId);
      if (job.full_transcript?.status === 'cancelled' || isCancelError(error)) {
        if (job.full_transcript?.status !== 'cancelled') {
          job.full_transcript = {
            ...(job.full_transcript || {}),
            status: 'cancelled',
            error: null,
            detail: null,
          };
          this.jobStore.write(job);
          this.emit('jobs-changed');
        }
        diag?.info('full_transcript_cancelled', {
          message: error.message || String(error),
        });
        return;
      }
      job.full_transcript = {
        status: 'failed',
        pct: job.full_transcript?.pct || 0,
        paths: null,
        generated_at: null,
        error: {
          code: 'transcribe_full_failed',
          message: error.message || String(error),
        },
        detail: null,
      };
      this.jobStore.write(job);
      this.emit('jobs-changed');
      diag?.error('full_transcript_failed', {
        message: error.message || String(error),
      });
    } finally {
      if (diag && this.sidecar?.removeListener) {
        this.sidecar.removeListener('stderr', onSidecarStderr);
      }
      diag?.close('log_close');
    }
  }

  #pregenerateThumbs(job) {
    if (typeof this.pregenerateThumbnailsFn !== 'function') {
      return;
    }
    try {
      this.pregenerateThumbnailsFn(job).catch(() => {});
    } catch {
      // ignore
    }
  }
}

module.exports = { AnalysisQueue };
