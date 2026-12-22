const { app, BrowserWindow, dialog, ipcMain, protocol, net, shell } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { AnalysisQueue } = require('./analysis-queue');
const { initializeAppData } = require('./app-data');
const { readConfig, writeConfig } = require('./config-store');
const { ExportQueue } = require('./export-queue');
const { FolderWatcher } = require('./folder-watcher');
const { IngestService } = require('./ingest');
const { JobStore } = require('./job-store');
const { pruneCache, recoverInterruptedJobs } = require('./recovery');
const {
  readProfile,
  updateAnalysisTracks,
  updateProfile,
  resetProfileToDefaults,
  listProfiles,
  createProfile,
  deleteProfile,
} = require('./profiles');
const {
  pickExportSettings,
  validateAndNormalizeExportPatch,
} = require('./export-settings');
const {
  pickHighlightDescriptionSettings,
  validateHighlightDescriptionPatch,
  attachHighlightDescriptions,
} = require('./highlight-description');
const { listHardwareEncoders } = require('./video-encoder');
const { resolveBinary } = require('./resource-paths');
const {
  evaluateRuntime,
  invalidateRuntimeProbeCache,
  installWhisperModel,
  listInstalledWhisperModels,
  deleteWhisperModel,
} = require('./setup');
const {
  listSelectableModels,
  isSelectableModel,
  isAllowedModel,
  normalizeHaasVocabulary,
  haasVocabularyToText,
  isHaasModel,
  isHaasInstallEnabled,
  migrateRetiredAsrModel,
} = require('./whisper-models');
const { SidecarClient } = require('./sidecar-client');
const { listAnalyzeLogs, readLatestAnalyzeLog } = require('./diagnostics-log');
const {
  pathFromMediaUrl,
  resolvePreviewMedia,
} = require('./preview-media');
const { applyCandidatePatch, createManualCandidate } = require('./candidate-patch');
const { resolveThumbnail, pregenerateThumbnails } = require('./thumbnails');
const {
  thumbTimeSecForCandidate,
  thumbTimeSecForJob,
} = require('./job-filters');
const fs = require('node:fs');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'so-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true,
    },
  },
]);

const projectRoot = path.resolve(__dirname, '../..');
app.setName('SO Highlight');
const appDataDir = path.join(app.getPath('appData'), 'SO Highlight');
app.setPath('userData', appDataDir);

let mainWindow;
let sidecar;
let systemStatus;
let jobStore;
let ingestService;
let analysisQueue;
let exportQueue;
let folderWatcher;
let configPath;
let appData;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 720,
    minWidth: 760,
    minHeight: 520,
    show: false,
    backgroundColor: '#f8f9ff',
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
}

function broadcastJobs() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  mainWindow.webContents.send('jobs:changed', analysisQueue.listJobs());
}

function resolveTools() {
  const ffmpeg = resolveBinary({
    name: 'ffmpeg',
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    projectRoot,
  });
  const ffprobe = resolveBinary({
    name: 'ffprobe',
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    projectRoot,
  });
  return { ffmpeg, ffprobe };
}

function stopWatcher() {
  folderWatcher?.stop();
  folderWatcher = null;
}

function maybeAnalyze(outcome) {
  if (outcome?.created && outcome.job?.status === 'queued') {
    analysisQueue.enqueue(outcome.job.id);
  }
}

function startWatcherIfEnabled() {
  stopWatcher();
  const config = readConfig(configPath);
  if (!config.watch?.enabled || !config.watch?.folder) {
    return { watching: false };
  }

  folderWatcher = new FolderWatcher({
    folder: config.watch.folder,
    extensions: config.watch.extensions || ['mkv', 'mp4', 'mov'],
    recursive: false,
    ingestExisting: Boolean(config.watch.ingest_existing_on_startup),
    onCandidate: async (filePath) => {
      const outcome = await ingestService.ingestWatched(filePath);
      maybeAnalyze(outcome);
    },
  });
  folderWatcher.on('error', (error) => {
    console.error('Folder watcher error:', error);
  });
  folderWatcher.start();
  return { watching: true, folder: config.watch.folder };
}

function registerIpc() {
  ipcMain.handle('system:get-status', () => systemStatus);
  ipcMain.handle('jobs:list', () => analysisQueue.listJobs());
  ipcMain.handle('jobs:add-files', async () => {
    const config = readConfig(configPath);
    if (!config.setup?.completed) {
      return {
        canceled: true,
        blocked: true,
        message: '初回セットアップを完了してください',
        jobs: analysisQueue.listJobs(),
      };
    }
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '録画ファイルを追加',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Videos', extensions: ['mkv', 'mp4', 'mov', 'MKV', 'MP4', 'MOV'] },
      ],
    });
    if (result.canceled) {
      return { canceled: true, jobs: analysisQueue.listJobs() };
    }
    const created = [];
    const errors = [];
    for (const filePath of result.filePaths) {
      try {
        const outcome = await ingestService.ingestManual(filePath);
        created.push({
          path: filePath,
          jobId: outcome.job?.id,
          duplicate: Boolean(outcome.duplicate),
          created: Boolean(outcome.created),
        });
        maybeAnalyze(outcome);
      } catch (error) {
        errors.push({
          path: filePath,
          code: error.code || 'ingest_failed',
          message: error.message || '取り込みに失敗しました',
        });
      }
    }
    return {
      canceled: false,
      created,
      errors,
      jobs: analysisQueue.listJobs(),
    };
  });
  ipcMain.handle('jobs:reanalyze', (_event, jobId) => {
    analysisQueue.requeue(jobId);
    return { jobs: analysisQueue.listJobs() };
  });
  ipcMain.handle('jobs:update-candidate', (_event, payload) => {
    const job = jobStore.read(payload.jobId);
    if (job.status !== 'ready_for_review') {
      return {
        ok: false,
        code: 'invalid_status',
        message: '確認待ち状態でのみ編集できます',
        jobs: analysisQueue.listJobs(),
      };
    }
    const candidate = (job.candidates || []).find((item) => item.id === payload.candidateId);
    if (!candidate) {
      return {
        ok: false,
        code: 'not_found',
        message: '候補が見つかりません',
        jobs: analysisQueue.listJobs(),
      };
    }
    try {
      applyCandidatePatch(candidate, payload);
    } catch (error) {
      return {
        ok: false,
        code: error.code || 'invalid_range',
        message: error.message,
        jobs: analysisQueue.listJobs(),
      };
    }
    jobStore.write(job);
    broadcastJobs();
    return { ok: true, jobs: analysisQueue.listJobs() };
  });
  ipcMain.handle('jobs:update-candidates', (_event, payload = {}) => {
    const job = jobStore.read(payload.jobId);
    if (job.status !== 'ready_for_review') {
      return {
        ok: false,
        code: 'invalid_status',
        message: '確認待ち状態でのみ編集できます',
        jobs: analysisQueue.listJobs(),
      };
    }
    const patches = Array.isArray(payload.patches) ? payload.patches : [];
    try {
      for (const patch of patches) {
        const candidate = (job.candidates || []).find((item) => item.id === patch.id);
        if (!candidate) {
          const error = new Error(`候補が見つかりません: ${patch.id}`);
          error.code = 'not_found';
          throw error;
        }
        applyCandidatePatch(candidate, {
          selected: patch.selected,
          start_sec: patch.start_sec,
          end_sec: patch.end_sec,
        });
      }
    } catch (error) {
      return {
        ok: false,
        code: error.code || 'update_failed',
        message: error.message,
        jobs: analysisQueue.listJobs(),
      };
    }
    jobStore.write(job);
    broadcastJobs();
    return { ok: true, jobs: analysisQueue.listJobs() };
  });
  ipcMain.handle('jobs:export', (_event, jobId) => {
    const result = exportQueue.enqueue(jobId);
    return { ...result, jobs: analysisQueue.listJobs() };
  });
  ipcMain.handle('jobs:cancel', (_event, jobId) => {
    const result = analysisQueue.cancel(jobId, { markCancelled: true });
    broadcastJobs();
    return {
      ok: Boolean(result?.ok),
      aborted: Boolean(result?.aborted),
      kind: result?.kind || null,
      jobs: analysisQueue.listJobs(),
    };
  });
  ipcMain.handle('jobs:transcribe-full', (_event, jobId) => {
    try {
      const result = analysisQueue.enqueueFullTranscript(jobId);
      broadcastJobs();
      return {
        ok: Boolean(result?.ok),
        already: Boolean(result?.already),
        jobs: analysisQueue.listJobs(),
      };
    } catch (error) {
      return {
        ok: false,
        message: error.message || String(error),
        jobs: analysisQueue.listJobs(),
      };
    }
  });
  ipcMain.handle('jobs:update-export-title', (_event, payload = {}) => {
    try {
      const jobId = payload.jobId;
      if (!jobId || !jobStore.exists(jobId)) {
        return { ok: false, message: 'ジョブが見つかりません', jobs: analysisQueue.listJobs() };
      }
      const { sanitizeExportTitle } = require('./export-layout');
      const job = jobStore.read(jobId);
      const title = sanitizeExportTitle(payload.title || '', '');
      if (!title) {
        return { ok: false, message: 'タイトルを入力してください', jobs: analysisQueue.listJobs() };
      }
      job.export_title = title;
      jobStore.write(job);
      broadcastJobs();
      return { ok: true, title, jobs: analysisQueue.listJobs() };
    } catch (error) {
      return {
        ok: false,
        message: error.message || String(error),
        jobs: analysisQueue.listJobs(),
      };
    }
  });
  ipcMain.handle('jobs:delete', (_event, jobId) => {
    analysisQueue.cancel(jobId, { markCancelled: false });
    const deleted = jobStore.delete(jobId);
    broadcastJobs();
    return {
      ok: deleted,
      message: deleted
        ? 'ジョブを削除しました（元録画・書き出し済みファイルは残ります）'
        : 'ジョブが見つかりません',
      jobs: analysisQueue.listJobs(),
    };
  });
  ipcMain.handle('jobs:reveal-output', async (_event, jobId) => {
    try {
      const job = jobStore.read(jobId);
      const config = readConfig(configPath);
      const successOutput = (job.outputs || []).find(
        (item) => item.status === 'success' && item.path && fs.existsSync(item.path),
      );
      let target = null;
      if (job.export_root_dir && fs.existsSync(job.export_root_dir)) {
        target = job.export_root_dir;
      } else if (job.resolve_exports?.root_dir && fs.existsSync(job.resolve_exports.root_dir)) {
        target = job.resolve_exports.root_dir;
      } else if (successOutput?.path) {
        target = path.dirname(successOutput.path);
      } else {
        target = config.export?.output_dir || null;
      }
      if (!target || !fs.existsSync(target)) {
        return {
          ok: false,
          message: '開ける出力フォルダがありません',
        };
      }
      const result = await shell.openPath(target);
      if (result) {
        return { ok: false, message: result };
      }
      return { ok: true, path: target };
    } catch (error) {
      return {
        ok: false,
        message: error.message || '出力フォルダを開けませんでした',
      };
    }
  });
  ipcMain.handle('jobs:add-candidate', (_event, payload = {}) => {
    try {
      const job = jobStore.read(payload.jobId);
      if (job.status !== 'ready_for_review') {
        return {
          ok: false,
          code: 'invalid_status',
          message: '確認待ち状態でのみ候補を追加できます',
          jobs: analysisQueue.listJobs(),
        };
      }
      const candidate = createManualCandidate(job.candidates || [], {
        start_sec: payload.start_sec,
        end_sec: payload.end_sec,
        selected: payload.selected !== false,
      });
      const config = readConfig(configPath);
      const descriptionEnabled = config.highlight_description?.enabled !== false;
      const withDesc = descriptionEnabled
        ? attachHighlightDescriptions([candidate], {
          format: config.highlight_description?.format,
          idPrefix: config.highlight_description?.id_prefix !== false,
          maxChars: config.highlight_description?.max_chars,
        })[0]
        : candidate;
      job.candidates = [...(job.candidates || []), withDesc];
      jobStore.write(job);
      broadcastJobs();
      return {
        ok: true,
        candidate: withDesc,
        jobs: analysisQueue.listJobs(),
      };
    } catch (error) {
      return {
        ok: false,
        code: error.code || 'add_failed',
        message: error.message || '候補の追加に失敗しました',
        jobs: analysisQueue.listJobs(),
      };
    }
  });
  ipcMain.handle('media:resolve-preview', async (event, payload = {}) => {
    const sourcePath = payload.sourcePath || payload.path;
    if (!sourcePath) {
      return { ok: false, message: 'ソースパスがありません' };
    }
    let analysisAudioTracks = payload.analysisAudioTracks;
    if ((!analysisAudioTracks || analysisAudioTracks.length === 0) && payload.jobId) {
      try {
        const job = jobStore.read(payload.jobId);
        analysisAudioTracks = job.settings_snapshot?.analysis_audio_tracks || [];
      } catch {
        analysisAudioTracks = [];
      }
    }
    return resolvePreviewMedia({
      sourcePath,
      cacheDir: appData.directories.cache,
      ffmpegPath: systemStatus.ffmpeg?.exists ? systemStatus.ffmpeg.path : null,
      ffprobePath: systemStatus.ffprobe?.exists ? systemStatus.ffprobe.path : null,
      centerSec: payload.centerSec,
      windowStartSec: payload.windowStartSec,
      windowEndSec: payload.windowEndSec,
      analysisAudioTracks,
      onProgress: (progress) => {
        if (event.sender && !event.sender.isDestroyed()) {
          event.sender.send('preview:progress', progress);
        }
      },
    });
  });
  ipcMain.handle('media:resolve-thumbnail', async (_event, payload = {}) => {
    const sourcePath = payload.sourcePath || payload.path;
    let timeSec = payload.timeSec;
    if (timeSec == null && payload.jobId) {
      try {
        const job = jobStore.read(payload.jobId);
        if (payload.candidateId) {
          const candidate = (job.candidates || []).find((item) => item.id === payload.candidateId);
          timeSec = thumbTimeSecForCandidate(candidate);
        } else {
          timeSec = thumbTimeSecForJob(job);
        }
        if (!sourcePath) {
          return resolveThumbnail({
            sourcePath: job.source?.path,
            timeSec,
            cacheDir: appData.directories.cache,
            ffmpegPath: systemStatus.ffmpeg?.exists ? systemStatus.ffmpeg.path : null,
          });
        }
      } catch (error) {
        return {
          ok: false,
          message: error.message || 'サムネ対象ジョブが見つかりません',
        };
      }
    }
    if (!sourcePath) {
      return { ok: false, message: 'ソースパスがありません' };
    }
    return resolveThumbnail({
      sourcePath,
      timeSec: timeSec ?? 0,
      cacheDir: appData.directories.cache,
      ffmpegPath: systemStatus.ffmpeg?.exists ? systemStatus.ffmpeg.path : null,
    });
  });
  ipcMain.handle('media:pregenerate-thumbnails', async (_event, payload = {}) => {
    const jobId = payload.jobId;
    if (!jobId) {
      return { ok: false, message: 'jobId がありません' };
    }
    try {
      const job = jobStore.read(jobId);
      return pregenerateThumbnails({
        sourcePath: job.source?.path,
        timeSecs: (job.candidates || []).map((candidate) => thumbTimeSecForCandidate(candidate)),
        cacheDir: appData.directories.cache,
        ffmpegPath: systemStatus.ffmpeg?.exists ? systemStatus.ffmpeg.path : null,
      });
    } catch (error) {
      return { ok: false, message: error.message || 'サムネ事前生成に失敗しました' };
    }
  });
  ipcMain.handle('highlight-description:get', () => (
    pickHighlightDescriptionSettings(readConfig(configPath))
  ));
  ipcMain.handle('highlight-description:update', (_event, payload = {}) => {
    try {
      const config = readConfig(configPath);
      config.highlight_description = validateHighlightDescriptionPatch(
        config.highlight_description,
        payload,
      );
      writeConfig(configPath, config);
      broadcastJobs();
      return { ok: true, highlight_description: pickHighlightDescriptionSettings(config) };
    } catch (error) {
      return {
        ok: false,
        message: error.message || 'ハイライト説明設定の更新に失敗しました',
      };
    }
  });

  ipcMain.handle('profile:list', () => (
    listProfiles(appData.directories.profiles)
  ));
  ipcMain.handle('profile:get', (_event, profileId = 'default') => (
    readProfile(appData.directories.profiles, profileId)
  ));
  ipcMain.handle('profile:create', (_event, payload = {}) => {
    try {
      const profile = createProfile(appData.directories.profiles, {
        name: payload.name,
        fromId: payload.fromId || 'default',
      });
      return { ok: true, profile, profiles: listProfiles(appData.directories.profiles) };
    } catch (error) {
      return {
        ok: false,
        message: error.message || 'プロファイルの作成に失敗しました',
      };
    }
  });
  ipcMain.handle('profile:delete', (_event, payload = {}) => {
    try {
      const config = readConfig(configPath);
      const result = deleteProfile(appData.directories.profiles, payload.profileId, {
        defaultProfileId: config.watch?.default_profile_id || 'default',
      });
      return {
        ok: true,
        ...result,
        profiles: listProfiles(appData.directories.profiles),
      };
    } catch (error) {
      return {
        ok: false,
        message: error.message || 'プロファイルの削除に失敗しました',
      };
    }
  });
  ipcMain.handle('profile:update-tracks', (_event, payload = {}) => {
    try {
      const profile = updateAnalysisTracks(appData.directories.profiles, {
        profileId: payload.profileId || 'default',
        analysis_audio_tracks: payload.analysis_audio_tracks,
        track_labels: payload.track_labels,
        track_names: payload.track_names,
        track_colors: payload.track_colors,
      });
      return { ok: true, profile };
    } catch (error) {
      return {
        ok: false,
        message: error.message || 'プロファイルの更新に失敗しました',
      };
    }
  });
  ipcMain.handle('profile:update', (_event, payload = {}) => {
    try {
      const profile = updateProfile(appData.directories.profiles, payload);
      return { ok: true, profile };
    } catch (error) {
      return {
        ok: false,
        message: error.message || 'プロファイルの更新に失敗しました',
      };
    }
  });
  ipcMain.handle('profile:reset-defaults', (_event, profileId = 'default') => {
    try {
      const profile = resetProfileToDefaults(appData.directories.profiles, profileId);
      return { ok: true, profile };
    } catch (error) {
      return {
        ok: false,
        message: error.message || '初期値への復元に失敗しました',
      };
    }
  });

  ipcMain.handle('export:get', async () => {
    const settings = pickExportSettings(readConfig(configPath).export);
    const available = systemStatus.ffmpeg?.exists
      ? await listHardwareEncoders(systemStatus.ffmpeg.path)
      : [];
    return {
      ...settings,
      available_gpu_encoders: available,
    };
  });
  ipcMain.handle('export:update', (_event, payload = {}) => {
    try {
      const config = readConfig(configPath);
      const nextExport = validateAndNormalizeExportPatch(config.export, payload);
      config.export = {
        ...config.export,
        ...nextExport,
      };
      writeConfig(configPath, config);
      return { ok: true, export: pickExportSettings(config.export) };
    } catch (error) {
      return {
        ok: false,
        message: error.message || '出力設定の更新に失敗しました',
      };
    }
  });

  ipcMain.handle('watch:get-config', () => readConfig(configPath).watch);
  ipcMain.handle('watch:update', (_event, payload = {}) => {
    try {
      const config = readConfig(configPath);
      const next = { ...config.watch };
      if (Object.prototype.hasOwnProperty.call(payload, 'extensions')) {
        const extensions = Array.isArray(payload.extensions)
          ? payload.extensions
          : String(payload.extensions || '')
            .split(/[,\s]+/)
            .map((value) => value.trim().toLowerCase().replace(/^\./, ''))
            .filter(Boolean);
        if (extensions.length === 0) {
          throw new Error('拡張子を1つ以上指定してください');
        }
        next.extensions = extensions;
      }
      for (const key of [
        'file_ready_poll_sec',
        'file_ready_stable_checks',
        'file_ready_timeout_sec',
      ]) {
        if (!Object.prototype.hasOwnProperty.call(payload, key)) {
          continue;
        }
        const value = Number(payload[key]);
        if (!Number.isFinite(value) || value <= 0) {
          throw new Error(`${key} は正の数で指定してください`);
        }
        next[key] = value;
      }
      if (Object.prototype.hasOwnProperty.call(payload, 'ingest_existing_on_startup')) {
        next.ingest_existing_on_startup = Boolean(payload.ingest_existing_on_startup);
      }
      if (Object.prototype.hasOwnProperty.call(payload, 'default_profile_id')) {
        const profileId = String(payload.default_profile_id || '').trim() || 'default';
        readProfile(appData.directories.profiles, profileId);
        next.default_profile_id = profileId;
      }
      config.watch = next;
      writeConfig(configPath, config);
      startWatcherIfEnabled();
      return { ok: true, watch: config.watch };
    } catch (error) {
      return {
        ok: false,
        message: error.message || '取り込み設定の更新に失敗しました',
      };
    }
  });
  ipcMain.handle('whisper:get', () => {
    const config = readConfig(configPath);
    const migratedModel = migrateRetiredAsrModel(config.whisper?.model || 'base');
    if (config.whisper && migratedModel !== config.whisper.model) {
      config.whisper.model = migratedModel;
      writeConfig(configPath, config);
    }
    const runtime = evaluateRuntime({
      ffmpeg: systemStatus.ffmpeg,
      ffprobe: systemStatus.ffprobe,
      sidecar: systemStatus.sidecar,
      modelsDir: appData.directories.models,
      whisperModel: config.whisper?.model || 'base',
      previous: systemStatus.runtime,
    });
    systemStatus.runtime = runtime;
    const installed = listInstalledWhisperModels(appData.directories.models);
    const haasVocabulary = normalizeHaasVocabulary(config.whisper?.haas_vocabulary);
    return {
      ...config.whisper,
      haas_vocabulary: haasVocabulary,
      haas_vocabulary_text: haasVocabularyToText(haasVocabulary),
      haas_mode: config.whisper?.haas_mode || null,
      model_ready: Boolean(runtime.whisper_model_ok),
      model_detail: runtime.whisper_model_detail || null,
      cuda_ok: Boolean(runtime.cuda_ok),
      cuda_detail: runtime.cuda_detail || null,
      models: listSelectableModels(),
      installed_models: installed,
      legacy_model: config.whisper?.model && !isSelectableModel(config.whisper.model)
        ? config.whisper.model
        : null,
    };
  });

  ipcMain.handle('haas:choose-enrollment', async (_event, payload = {}) => {
    const track = Number(payload.track);
    const profileId = String(payload.profileId || 'default');
    if (!Number.isInteger(track) || track < 1 || track > 16) {
      return { ok: false, message: 'トラック番号が不正です' };
    }
    const result = await dialog.showOpenDialog(mainWindow, {
      title: `トラック ${track} の声登録（単独話者・0.5〜60秒）`,
      properties: ['openFile'],
      filters: [
        { name: 'Audio', extensions: ['wav', 'mp3', 'm4a', 'flac', 'ogg', 'aac'] },
        { name: 'All', extensions: ['*'] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true };
    }
    const sourcePath = result.filePaths[0];
    const enrollDir = path.join(appData.directories.enrollments, profileId);
    fs.mkdirSync(enrollDir, { recursive: true });
    const ext = path.extname(sourcePath) || '.wav';
    const destPath = path.join(enrollDir, `track_${track}${ext}`);
    fs.copyFileSync(sourcePath, destPath);
    const enrollment = {
      wav_path: destPath,
      source_name: path.basename(sourcePath),
    };
    const profile = updateProfile(appData.directories.profiles, {
      profileId,
      track_haas_enrollments: {
        ...(readProfile(appData.directories.profiles, profileId).track_haas_enrollments || {}),
        [track]: enrollment,
      },
    });
    return {
      ok: true,
      canceled: false,
      enrollment,
      profile,
    };
  });

  ipcMain.handle('haas:clear-enrollment', (_event, payload = {}) => {
    const track = Number(payload.track);
    const profileId = String(payload.profileId || 'default');
    if (!Number.isInteger(track) || track < 1 || track > 16) {
      return { ok: false, message: 'トラック番号が不正です' };
    }
    const current = readProfile(appData.directories.profiles, profileId);
    const nextEnrollments = { ...(current.track_haas_enrollments || {}) };
    const existing = nextEnrollments[track] || nextEnrollments[String(track)];
    delete nextEnrollments[track];
    delete nextEnrollments[String(track)];
    if (existing?.wav_path && String(existing.wav_path).includes(`${path.sep}enrollments${path.sep}`)) {
      try {
        fs.unlinkSync(existing.wav_path);
      } catch {
        // ignore missing file
      }
    }
    const profile = updateProfile(appData.directories.profiles, {
      profileId,
      track_haas_enrollments: nextEnrollments,
    });
    return { ok: true, profile };
  });
  ipcMain.handle('whisper:update', (_event, payload = {}) => {
    try {
      const config = readConfig(configPath);
      if (!config.whisper) {
        config.whisper = {};
      }
      if (payload.model != null) {
        const model = String(payload.model).trim();
        const current = config.whisper.model;
        if (!isSelectableModel(model) && model !== current) {
          throw new Error(
            'モデルは large-v3-turbo / large-v3 / base / tiny / haas-ja-v1.5 から選んでください',
          );
        }
        if (isHaasModel(model) && !isHaasInstallEnabled()) {
          throw new Error('Haas-ja-v1.5 は現在無効です。Whisper を選んでください。');
        }
        config.whisper.model = model;
      }
      if (payload.language != null) {
        config.whisper.language = String(payload.language).trim() || 'ja';
      }
      if (payload.device != null) {
        const device = String(payload.device).trim().toLowerCase();
        if (!['auto', 'cuda', 'cpu'].includes(device)) {
          throw new Error('device は auto / cuda / cpu のいずれかにしてください');
        }
        config.whisper.device = device;
      }
      if (payload.compute_type != null) {
        const compute = String(payload.compute_type).trim().toLowerCase();
        if (!['auto', 'float16', 'int8', 'int8_float16'].includes(compute)) {
          throw new Error('compute_type が不正です');
        }
        config.whisper.compute_type = compute;
      }
      if (payload.vad_filter != null) {
        config.whisper.vad_filter = payload.vad_filter === true
          || payload.vad_filter === 'true'
          || payload.vad_filter === 1
          || payload.vad_filter === '1';
      }
      if (payload.vad_threshold != null) {
        const threshold = Number(payload.vad_threshold);
        if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
          throw new Error('VAD閾値は 0〜1 で指定してください');
        }
        config.whisper.vad_threshold = threshold;
      }
      if (payload.word_timestamps != null) {
        config.whisper.word_timestamps = payload.word_timestamps === true
          || payload.word_timestamps === 'true'
          || payload.word_timestamps === 1
          || payload.word_timestamps === '1';
      }
      if (payload.hallucination_silence_threshold != null) {
        const hallu = Number(payload.hallucination_silence_threshold);
        if (!Number.isFinite(hallu) || hallu < 0 || hallu > 30) {
          throw new Error('幻覚抑制（無音秒）は 0〜30 で指定してください');
        }
        config.whisper.hallucination_silence_threshold = hallu;
      }
      if (payload.initial_prompt != null) {
        const prompt = String(payload.initial_prompt);
        if (prompt.length > 500) {
          throw new Error('初期プロンプトは500文字以内にしてください');
        }
        config.whisper.initial_prompt = prompt;
      }
      if (payload.haas_vocabulary != null) {
        config.whisper.haas_vocabulary = normalizeHaasVocabulary(payload.haas_vocabulary);
      }
      if (Object.prototype.hasOwnProperty.call(payload, 'haas_mode')) {
        const mode = payload.haas_mode == null ? '' : String(payload.haas_mode).trim();
        if (mode && !['verbatim', 'intended'].includes(mode)) {
          throw new Error('haas_mode は verbatim / intended / 空欄のいずれかにしてください');
        }
        config.whisper.haas_mode = mode || null;
      }
      writeConfig(configPath, config);
      // モデル切替では Python/CUDA 再プローブしない（UI 固まり防止）
      systemStatus.runtime = evaluateRuntime({
        ffmpeg: systemStatus.ffmpeg,
        ffprobe: systemStatus.ffprobe,
        sidecar: systemStatus.sidecar,
        modelsDir: appData.directories.models,
        whisperModel: config.whisper?.model || 'base',
        previous: systemStatus.runtime,
      });
      return {
        ok: true,
        whisper: {
          ...config.whisper,
          model_ready: Boolean(systemStatus.runtime.whisper_model_ok),
          cuda_ok: Boolean(systemStatus.runtime.cuda_ok),
          cuda_detail: systemStatus.runtime.cuda_detail,
        },
      };
    } catch (error) {
      return {
        ok: false,
        message: error.message || 'Whisper設定の更新に失敗しました',
      };
    }
  });
  ipcMain.handle('whisper:delete-model', (_event, payload = {}) => {
    try {
      const config = readConfig(configPath);
      const deleted = deleteWhisperModel(
        appData.directories.models,
        payload.model,
        { currentModel: config.whisper?.model },
      );
      systemStatus.runtime = evaluateRuntime({
        ffmpeg: systemStatus.ffmpeg,
        ffprobe: systemStatus.ffprobe,
        sidecar: systemStatus.sidecar,
        modelsDir: appData.directories.models,
        whisperModel: config.whisper?.model || 'base',
        previous: systemStatus.runtime,
      });
      return {
        ok: true,
        ...deleted,
        installed_models: listInstalledWhisperModels(appData.directories.models),
      };
    } catch (error) {
      return {
        ok: false,
        message: error.message || 'モデルの削除に失敗しました',
      };
    }
  });
  ipcMain.handle('ui:get', () => {
    const config = readConfig(configPath);
    return {
      show_runtime_monitor: config.ui?.show_runtime_monitor !== false,
    };
  });
  ipcMain.handle('ui:update', (_event, payload = {}) => {
    try {
      const config = readConfig(configPath);
      if (!config.ui) {
        config.ui = {};
      }
      if (payload.show_runtime_monitor != null) {
        config.ui.show_runtime_monitor = payload.show_runtime_monitor === true
          || payload.show_runtime_monitor === 'true'
          || payload.show_runtime_monitor === 1
          || payload.show_runtime_monitor === '1';
      }
      writeConfig(configPath, config);
      return { ok: true, ui: config.ui };
    } catch (error) {
      return {
        ok: false,
        message: error.message || 'UI設定の更新に失敗しました',
      };
    }
  });
  ipcMain.handle('diagnostics:open-logs-folder', async () => {
    try {
      const logsDir = appData.directories.logs;
      fs.mkdirSync(logsDir, { recursive: true });
      const err = await shell.openPath(logsDir);
      if (err) {
        return { ok: false, message: err };
      }
      return { ok: true, path: logsDir };
    } catch (error) {
      return {
        ok: false,
        message: error.message || 'ログフォルダを開けませんでした',
      };
    }
  });
  ipcMain.handle('diagnostics:read-latest-log', () => {
    try {
      return readLatestAnalyzeLog(appData.directories.logs);
    } catch (error) {
      return {
        ok: false,
        message: error.message || 'ログの読み取りに失敗しました',
      };
    }
  });
  ipcMain.handle('diagnostics:list-logs', () => {
    try {
      return {
        ok: true,
        logs: listAnalyzeLogs(appData.directories.logs).slice(0, 20).map((item) => ({
          name: item.name,
          size: item.size,
          mtime: item.mtime,
        })),
      };
    } catch (error) {
      return {
        ok: false,
        message: error.message || 'ログ一覧の取得に失敗しました',
        logs: [],
      };
    }
  });
  ipcMain.handle('watch:choose-folder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '監視フォルダを選択',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true, watch: readConfig(configPath).watch };
    }
    const config = readConfig(configPath);
    config.watch.folder = result.filePaths[0];
    writeConfig(configPath, config);
    return { canceled: false, watch: config.watch };
  });
  ipcMain.handle('watch:set-enabled', (_event, enabled) => {
    const config = readConfig(configPath);
    config.watch.enabled = Boolean(enabled);
    writeConfig(configPath, config);
    const watcher = startWatcherIfEnabled();
    return { watch: config.watch, watcher };
  });

  ipcMain.handle('setup:get-state', () => {
    const config = readConfig(configPath);
    const runtime = evaluateRuntime({
      ffmpeg: systemStatus.ffmpeg,
      ffprobe: systemStatus.ffprobe,
      sidecar: systemStatus.sidecar,
      modelsDir: appData.directories.models,
      whisperModel: config.whisper?.model || 'base',
      previous: systemStatus.runtime,
    });
    systemStatus.runtime = runtime;
    return {
      setup: config.setup,
      runtime,
      watch: config.watch,
      export: {
        output_dir: config.export.output_dir,
      },
    };
  });

  ipcMain.handle('setup:choose-output-folder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '出力フォルダを選択',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true, output_dir: readConfig(configPath).export.output_dir };
    }
    const config = readConfig(configPath);
    config.export.output_dir = result.filePaths[0];
    writeConfig(configPath, config);
    return { canceled: false, output_dir: config.export.output_dir };
  });

  ipcMain.handle('setup:install-whisper', async () => {
    try {
      const config = readConfig(configPath);
      const installed = await installWhisperModel({
        modelsDir: appData.directories.models,
        modelName: config.whisper?.model || 'base',
        haasVenvDir: path.join(appData.directories.venvs, 'haas'),
        haasRepoDir: path.join(appData.directories.vendor, 'Haas-ASR'),
        stub: process.env.SO_HIGHLIGHT_WHISPER_STUB === '1' || !systemStatus.sidecar.ok,
      });
      config.setup.whisper_model = installed.model;
      config.setup.whisper_model_path = installed.path;
      if (installed.haas_python) {
        config.setup.haas_python = installed.haas_python;
        config.whisper = config.whisper || {};
        config.whisper.haas_python = installed.haas_python;
      }
      if (installed.haas_repo) {
        config.setup.haas_repo = installed.haas_repo;
        config.whisper = config.whisper || {};
        config.whisper.haas_repo = installed.haas_repo;
      }
      writeConfig(configPath, config);
      invalidateRuntimeProbeCache();
      systemStatus.runtime = evaluateRuntime({
        ffmpeg: systemStatus.ffmpeg,
        ffprobe: systemStatus.ffprobe,
        sidecar: systemStatus.sidecar,
        modelsDir: appData.directories.models,
        whisperModel: config.whisper?.model || 'base',
        refreshProbes: true,
      });
      return { ok: true, installed, runtime: systemStatus.runtime };
    } catch (error) {
      return {
        ok: false,
        message: error.message || 'モデル導入に失敗しました',
        runtime: systemStatus.runtime,
      };
    }
  });

  ipcMain.handle('setup:complete', () => {
    const config = readConfig(configPath);
    const runtime = evaluateRuntime({
      ffmpeg: systemStatus.ffmpeg,
      ffprobe: systemStatus.ffprobe,
      sidecar: systemStatus.sidecar,
      modelsDir: appData.directories.models,
      whisperModel: config.whisper?.model || 'base',
      previous: systemStatus.runtime,
      refreshProbes: !systemStatus.runtime?.python_ok,
    });
    if (!runtime.ffmpeg_ok || !runtime.sidecar_ok) {
      return {
        ok: false,
        message: 'FFmpeg またはサイドカーが利用できません',
        runtime,
      };
    }
    if (!runtime.whisper_model_ok) {
      return {
        ok: false,
        message: 'モデルを先に導入してください',
        runtime,
      };
    }
    config.setup.completed = true;
    config.setup.completed_at = new Date().toISOString();
    config.setup.ffmpeg_ok = runtime.ffmpeg_ok;
    config.setup.sidecar_ok = runtime.sidecar_ok;
    writeConfig(configPath, config);
    systemStatus.setupCompleted = true;
    systemStatus.runtime = runtime;
    analysisQueue.enqueueQueuedJobs();
    return { ok: true, setup: config.setup, runtime };
  });

  ipcMain.handle('setup:reopen', () => {
    const config = readConfig(configPath);
    config.setup.completed = false;
    writeConfig(configPath, config);
    systemStatus.setupCompleted = false;
    return { ok: true, setup: config.setup };
  });
}

async function bootstrap() {
  const outputDir = path.join(app.getPath('videos'), 'SO Highlight');
  appData = initializeAppData({ appDataDir, outputDir });
  configPath = appData.configPath;
  jobStore = new JobStore(appData.directories.jobs);
  const bootConfig = readConfig(configPath);
  const migratedModel = migrateRetiredAsrModel(bootConfig.whisper?.model || 'base');
  if (bootConfig.whisper && migratedModel !== bootConfig.whisper.model) {
    bootConfig.whisper.model = migratedModel;
    writeConfig(configPath, bootConfig);
  }
  recoverInterruptedJobs(jobStore, {
    outputDir: bootConfig.export?.output_dir,
  });
  pruneCache(
    appData.directories.cache,
    bootConfig.performance?.cache_max_bytes || 10 * 1024 * 1024 * 1024,
  );

  const tools = resolveTools();
  sidecar = new SidecarClient();
  let sidecarStatus;
  try {
    const response = await sidecar.ping();
    sidecarStatus = { ok: true, version: response.version };
  } catch (error) {
    sidecarStatus = { ok: false, error: error.message };
  }

  const onJobsChanged = () => broadcastJobs();

  analysisQueue = new AnalysisQueue({
    jobStore,
    profilesDir: appData.directories.profiles,
    cacheDir: appData.directories.cache,
    modelsDir: appData.directories.models,
    logsDir: appData.directories.logs,
    readAppConfig: () => readConfig(configPath),
    resolveFfmpegPath: () => (tools.ffmpeg.exists ? tools.ffmpeg.path : null),
    resolveFfprobePath: () => (tools.ffprobe.exists ? tools.ffprobe.path : null),
    sidecar,
    maxConcurrent: readConfig(configPath).performance?.max_concurrent_analyze || 1,
    emit: (eventName) => {
      if (eventName === 'jobs-changed') {
        onJobsChanged();
      }
    },
    pregenerateThumbnailsFn: async (job) => {
      if (!job?.source?.path) {
        return;
      }
      return pregenerateThumbnails({
        sourcePath: job.source.path,
        timeSecs: (job.candidates || []).map((candidate) => thumbTimeSecForCandidate(candidate)),
        cacheDir: appData.directories.cache,
        ffmpegPath: tools.ffmpeg.exists ? tools.ffmpeg.path : null,
      });
    },
  });

  exportQueue = new ExportQueue({
    jobStore,
    readAppConfig: () => readConfig(configPath),
    resolveFfmpegPath: () => (tools.ffmpeg.exists ? tools.ffmpeg.path : null),
    logsDir: appData.directories.logs,
    maxConcurrent: readConfig(configPath).performance?.max_concurrent_export || 1,
    emit: (eventName) => {
      if (eventName === 'jobs-changed') {
        onJobsChanged();
      }
    },
  });

  ingestService = new IngestService({
    jobStore,
    resolveFfprobePath: () => (tools.ffprobe.exists ? tools.ffprobe.path : null),
    getWatchConfig: () => readConfig(configPath).watch,
    emit: (eventName) => {
      if (eventName === 'jobs-changed') {
        onJobsChanged();
      }
    },
  });

  const config = readConfig(configPath);
  const runtime = evaluateRuntime({
    ffmpeg: tools.ffmpeg,
    ffprobe: tools.ffprobe,
    sidecar: sidecarStatus,
    modelsDir: appData.directories.models,
    whisperModel: config.whisper?.model || 'base',
  });

  systemStatus = {
    appDataDir: appData.appDataDir,
    configPath: appData.configPath,
    appVersion: app.getVersion(),
    sidecar: sidecarStatus,
    ffmpeg: tools.ffmpeg,
    ffprobe: tools.ffprobe,
    runtime,
    setupCompleted: Boolean(config.setup?.completed),
  };

  registerIpc();
  protocol.handle('so-media', (request) => {
    try {
      const filePath = pathFromMediaUrl(request.url);
      return net.fetch(pathToFileURL(filePath).href);
    } catch (error) {
      return new Response(error.message || 'media error', { status: 400 });
    }
  });
  createWindow();
  startWatcherIfEnabled();
  if (config.setup?.completed && runtime.can_analyze) {
    analysisQueue.enqueueQueuedJobs();
  }
}

app.whenReady().then(bootstrap).catch((error) => {
  console.error('SO Highlight failed to start:', error);
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

app.on('before-quit', () => {
  stopWatcher();
  sidecar?.stop();
});
