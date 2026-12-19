const { contextBridge, ipcRenderer } = require('electron');

/** sandbox 下では相対 require 不可のため、要約ロジックをここに持つ */
function summarizeAddFilesResult(created = []) {
  const items = Array.isArray(created) ? created : [];
  const skipped = items.filter((item) => item.duplicate).length;
  const added = items.filter((item) => item.created).length;

  if (skipped > 0 && added === 0) {
    return {
      text: `同じファイルのため追加をスキップしました（${skipped} 件）。`
        + ' 一覧の既存ジョブを確認してください（完了済みは「履歴」またはフィルタ「すべて」）。',
      tone: 'warn',
    };
  }
  if (skipped > 0 && added > 0) {
    return {
      text: `新規 ${added} 件を追加し、重複 ${skipped} 件をスキップしました。新規分の解析を開始します。`,
      tone: 'warn',
    };
  }
  if (added > 0) {
    return {
      text: `追加完了（${added} 件）。解析を開始します。`,
      tone: 'ok',
    };
  }
  return {
    text: '追加するファイルがありませんでした。',
    tone: 'muted',
  };
}

/** 正本: src/main/review-leave.js（sandbox のためここへ複製） */
function decideDirtyLeave({ dirty = false, leaveConfirmed = false, saveConfirmed = false } = {}) {
  if (!dirty) return 'leave_clean';
  if (!leaveConfirmed) return 'stay';
  if (saveConfirmed) return 'save_then_leave';
  return 'discard_then_leave';
}

function finalizeDirtyLeave(decision, commitResult = null) {
  if (decision === 'stay') {
    return { leave: false, saved: false, commitFailed: false, message: null };
  }
  if (decision === 'leave_clean' || decision === 'discard_then_leave') {
    return { leave: true, saved: false, commitFailed: false, message: null };
  }
  if (commitResult && commitResult.ok) {
    return { leave: true, saved: true, commitFailed: false, message: null };
  }
  return {
    leave: false,
    saved: false,
    commitFailed: true,
    message: (commitResult && commitResult.message) || '保存に失敗しました',
  };
}

function shouldWarnBeforeUnload({ currentView = '', dirty = false } = {}) {
  return currentView === 'review' && Boolean(dirty);
}

contextBridge.exposeInMainWorld('soHighlight', {
  getSystemStatus: () => ipcRenderer.invoke('system:get-status'),
  listJobs: () => ipcRenderer.invoke('jobs:list'),
  addFiles: () => ipcRenderer.invoke('jobs:add-files'),
  summarizeAddFilesResult: (created) => summarizeAddFilesResult(created),
  decideDirtyLeave: (payload) => decideDirtyLeave(payload),
  finalizeDirtyLeave: (decision, commitResult) => finalizeDirtyLeave(decision, commitResult),
  shouldWarnBeforeUnload: (payload) => shouldWarnBeforeUnload(payload),
  reanalyzeJob: (jobId) => ipcRenderer.invoke('jobs:reanalyze', jobId),
  updateCandidate: (payload) => ipcRenderer.invoke('jobs:update-candidate', payload),
  updateCandidates: (payload) => ipcRenderer.invoke('jobs:update-candidates', payload),
  exportJob: (jobId) => ipcRenderer.invoke('jobs:export', jobId),
  deleteJob: (jobId) => ipcRenderer.invoke('jobs:delete', jobId),
  cancelJob: (jobId) => ipcRenderer.invoke('jobs:cancel', jobId),
  transcribeFull: (jobId) => ipcRenderer.invoke('jobs:transcribe-full', jobId),
  updateExportTitle: (payload) => ipcRenderer.invoke('jobs:update-export-title', payload),
  revealJobOutput: (jobId) => ipcRenderer.invoke('jobs:reveal-output', jobId),
  addCandidate: (payload) => ipcRenderer.invoke('jobs:add-candidate', payload),
  resolvePreviewMedia: (payload) => ipcRenderer.invoke('media:resolve-preview', payload),
  resolveThumbnail: (payload) => ipcRenderer.invoke('media:resolve-thumbnail', payload),
  pregenerateThumbnails: (payload) => ipcRenderer.invoke('media:pregenerate-thumbnails', payload),
  onPreviewProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('preview:progress', listener);
    return () => ipcRenderer.removeListener('preview:progress', listener);
  },
  getHighlightDescriptionSettings: () => ipcRenderer.invoke('highlight-description:get'),
  updateHighlightDescriptionSettings: (payload) => (
    ipcRenderer.invoke('highlight-description:update', payload)
  ),
  getProfile: (profileId) => ipcRenderer.invoke('profile:get', profileId),
  listProfiles: () => ipcRenderer.invoke('profile:list'),
  createProfile: (payload) => ipcRenderer.invoke('profile:create', payload),
  deleteProfile: (payload) => ipcRenderer.invoke('profile:delete', payload),
  updateProfileTracks: (payload) => ipcRenderer.invoke('profile:update-tracks', payload),
  updateProfile: (payload) => ipcRenderer.invoke('profile:update', payload),
  resetProfileDefaults: (profileId) => ipcRenderer.invoke('profile:reset-defaults', profileId),
  getExportSettings: () => ipcRenderer.invoke('export:get'),
  updateExportSettings: (payload) => ipcRenderer.invoke('export:update', payload),
  getWatchConfig: () => ipcRenderer.invoke('watch:get-config'),
  updateWatchConfig: (payload) => ipcRenderer.invoke('watch:update', payload),
  chooseWatchFolder: () => ipcRenderer.invoke('watch:choose-folder'),
  setWatchEnabled: (enabled) => ipcRenderer.invoke('watch:set-enabled', enabled),
  getWhisperSettings: () => ipcRenderer.invoke('whisper:get'),
  updateWhisperSettings: (payload) => ipcRenderer.invoke('whisper:update', payload),
  deleteWhisperModel: (payload) => ipcRenderer.invoke('whisper:delete-model', payload),
  chooseHaasEnrollment: (payload) => ipcRenderer.invoke('haas:choose-enrollment', payload),
  clearHaasEnrollment: (payload) => ipcRenderer.invoke('haas:clear-enrollment', payload),
  getUiSettings: () => ipcRenderer.invoke('ui:get'),
  updateUiSettings: (payload) => ipcRenderer.invoke('ui:update', payload),
  openDiagnosticsLogsFolder: () => ipcRenderer.invoke('diagnostics:open-logs-folder'),
  readLatestDiagnosticsLog: () => ipcRenderer.invoke('diagnostics:read-latest-log'),
  listDiagnosticsLogs: () => ipcRenderer.invoke('diagnostics:list-logs'),
  getSetupState: () => ipcRenderer.invoke('setup:get-state'),
  chooseOutputFolder: () => ipcRenderer.invoke('setup:choose-output-folder'),
  installWhisper: () => ipcRenderer.invoke('setup:install-whisper'),
  completeSetup: () => ipcRenderer.invoke('setup:complete'),
  reopenSetup: () => ipcRenderer.invoke('setup:reopen'),
  onJobsChanged: (callback) => {
    const listener = (_event, jobs) => callback(jobs);
    ipcRenderer.on('jobs:changed', listener);
    return () => ipcRenderer.removeListener('jobs:changed', listener);
  },
});
