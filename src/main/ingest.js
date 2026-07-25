const fs = require('node:fs');
const path = require('node:path');
const { createJobId } = require('./job-id');
const { getFileExtension, isSupportedExtension } = require('./extensions');
const { waitUntilFileReady } = require('./file-ready');
const { probeMediaFile } = require('./media-probe');

function nowIso() {
  return new Date().toISOString();
}

function sourceKeyFromStats(filePath, stats) {
  return {
    path: path.resolve(filePath),
    size_bytes: stats.size,
    mtime_ms: Math.trunc(stats.mtimeMs),
    ext: getFileExtension(filePath),
  };
}

class IngestService {
  constructor({
    jobStore,
    resolveFfprobePath,
    getWatchConfig,
    emit,
    probeMediaFileFn = probeMediaFile,
    waitUntilFileReadyFn = waitUntilFileReady,
  }) {
    this.jobStore = jobStore;
    this.resolveFfprobePath = resolveFfprobePath;
    this.getWatchConfig = getWatchConfig;
    this.emit = emit || (() => {});
    this.probeMediaFileFn = probeMediaFileFn;
    this.waitUntilFileReadyFn = waitUntilFileReadyFn;
  }

  listJobs() {
    return this.jobStore.list().sort((left, right) => {
      const leftAt = left.timestamps?.created_at || '';
      const rightAt = right.timestamps?.created_at || '';
      return rightAt.localeCompare(leftAt);
    });
  }

  async ingestManual(filePath) {
    if (!isSupportedExtension(filePath)) {
      const error = new Error(
        `非対応の拡張子です。対応: .mkv / .mp4 / .mov（大小無視）`,
      );
      error.code = 'unsupported_extension';
      throw error;
    }
    return this.#ingest(filePath, { intake: 'manual', waitForReady: false });
  }

  async ingestWatched(filePath) {
    if (!isSupportedExtension(filePath, this.getWatchConfig().extensions)) {
      return null;
    }
    return this.#ingest(filePath, { intake: 'watch', waitForReady: true });
  }

  async #ingest(filePath, { intake, waitForReady }) {
    const absolutePath = path.resolve(filePath);
    if (!fs.existsSync(absolutePath)) {
      const error = new Error('ファイルが見つかりません');
      error.code = 'file_missing';
      throw error;
    }

    let stats = fs.statSync(absolutePath);
    let source = {
      ...sourceKeyFromStats(absolutePath, stats),
      intake,
    };

    let job = {
      schema_version: 1,
      id: createJobId(),
      status: waitForReady ? 'waiting_file' : 'inspecting',
      source,
      profile_id: this.getWatchConfig().default_profile_id || 'default',
      profile_name: null,
      settings_snapshot: null,
      media: null,
      candidates: [],
      outputs: [],
      error: null,
      timestamps: {
        created_at: nowIso(),
        updated_at: nowIso(),
        started_at: null,
        finished_at: null,
      },
    };

    const duplicate = this.jobStore.findBySourceKey(source);
    if (duplicate) {
      return { job: duplicate, created: false, duplicate: true };
    }

    job = this.jobStore.write(job);
    this.emit('jobs-changed');

    if (waitForReady) {
      const watch = this.getWatchConfig();
      const ready = await this.waitUntilFileReadyFn(absolutePath, {
        pollSec: watch.file_ready_poll_sec,
        stableChecks: watch.file_ready_stable_checks,
        timeoutSec: watch.file_ready_timeout_sec,
      });
      if (!ready.ready) {
        job.status = 'failed';
        job.error = {
          code: ready.code || 'file_not_ready',
          message: ready.message || 'ファイル未確定',
        };
        job.timestamps.finished_at = nowIso();
        job = this.jobStore.write(job);
        this.emit('jobs-changed');
        return { job, created: true, duplicate: false };
      }
      stats = fs.statSync(absolutePath);
      source = {
        ...sourceKeyFromStats(absolutePath, stats),
        intake,
      };
      job.source = source;
      job.status = 'inspecting';
      job = this.jobStore.write(job);
      this.emit('jobs-changed');
    }

    const ffprobePath = this.resolveFfprobePath();
    if (!ffprobePath) {
      job.status = 'failed';
      job.error = {
        code: 'ffprobe_missing',
        message: 'FFprobe が見つかりません。同梱または PATH を確認してください',
      };
      job.timestamps.finished_at = nowIso();
      job = this.jobStore.write(job);
      this.emit('jobs-changed');
      return { job, created: true, duplicate: false };
    }

    const inspected = await this.probeMediaFileFn(ffprobePath, absolutePath);
    if (!inspected.ok) {
      job.status = 'failed';
      job.error = {
        code: inspected.code,
        message: inspected.message,
      };
      job.timestamps.finished_at = nowIso();
      job = this.jobStore.write(job);
      this.emit('jobs-changed');
      return { job, created: true, duplicate: false };
    }

    job.media = inspected.media;
    job.status = 'queued';
    job = this.jobStore.write(job);
    this.emit('jobs-changed');
    return { job, created: true, duplicate: false };
  }
}

module.exports = {
  IngestService,
  sourceKeyFromStats,
};
