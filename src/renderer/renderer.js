function setReviewPlayButton(playing) {
  const button = document.querySelector('#review-play');
  if (!button || !window.soIcons) {
    return;
  }
  const label = playing ? '一時停止' : '再生';
  const name = playing ? 'pause' : 'play';
  button.dataset.playing = playing ? '1' : '0';
  button.setAttribute('aria-label', label);
  button.innerHTML = window.soIcons.labeled(name, label);
}

function statusLabel(ok, detail) {
  if (ok) {
    return `利用可能${detail ? `（${detail}）` : ''}`;
  }
  return detail || '未導入';
}

const JOB_STATUS_LABELS = {
  waiting_file: 'ファイル待ち',
  inspecting: 'メディア検査中',
  queued: '待機中',
  analyzing: '解析中',
  transcribing: '文字起こし中',
  ready_for_review: '確認待ち',
  exporting: '書き出し中',
  completed: '完了',
  failed: '失敗',
  cancelled: 'キャンセル',
};

const JOB_PROGRESS = {
  waiting_file: { pct: 5, label: 'ファイル待ち', tone: 'muted' },
  inspecting: { pct: 15, label: 'メディア検査中', tone: 'warn' },
  queued: { pct: 20, label: '待機中', tone: 'muted' },
  analyzing: { pct: 40, label: '解析中', tone: 'warn' },
  transcribing: { pct: 60, label: '文字起こし中', tone: 'warn' },
  ready_for_review: { pct: 75, label: '確認待ち', tone: 'ok' },
  exporting: { pct: 90, label: '書き出し中', tone: 'warn' },
  completed: { pct: 100, label: '完了', tone: 'ok' },
  failed: { pct: 100, label: '失敗', tone: 'error' },
  cancelled: { pct: 0, label: 'キャンセル', tone: 'muted' },
};

const ACTIVE_JOB_STATUSES = new Set([
  'waiting_file',
  'inspecting',
  'analyzing',
  'transcribing',
  'exporting',
]);

const CROP_ASPECTS = ['source', '16:9', '9:16'];

const JOB_FILTER_ACTIVE = new Set([
  'waiting_file',
  'inspecting',
  'queued',
  'analyzing',
  'transcribing',
  'ready_for_review',
  'exporting',
]);

const uiState = {
  currentView: 'home',
  reviewJobId: null,
  jobs: [],
  jobFilter: 'active',
  progressTimer: null,
  thumbCache: {},
  settingsProfileId: 'default',
  defaultProfileId: 'default',
  settingsTab: 'analyze',
  showRuntimeMonitor: true,
  asrEngine: 'whisper',
  review: {
    jobId: null,
    baseline: [],
    candidates: [],
    selectedId: null,
    dirty: false,
    editOpen: false,
    addOpen: false,
    cropAspect: 'source',
    durationSec: 0,
    previewUrl: null,
    previewWindow: null,
    previewToken: 0,
    seekToken: 0,
    seeking: false,
    seekReloadTimer: null,
    jobStamp: null,
    trackColors: {},
    candidateFilter: 'all',
  },
};

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function truncateMessage(value, maxLen = 120) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= maxLen) {
    return text;
  }
  return `${text.slice(0, Math.max(0, maxLen - 1))}…`;
}

function formatJobStatus(status) {
  return JOB_STATUS_LABELS[status] || status || '-';
}

function fileNameFromJob(job) {
  const sourcePath = job.source?.path || '';
  const parts = sourcePath.split(/[/\\]/);
  return parts[parts.length - 1] || job.id || '-';
}

function pathStemFromJob(job) {
  const name = fileNameFromJob(job);
  return name.replace(/\.[^.]+$/, '') || job.id || 'untitled';
}

async function ensureReviewExportTitle() {
  const input = document.querySelector('#review-export-title');
  const title = String(input?.value || '').trim();
  if (!title) {
    setMessage('書き出しタイトルを入力してください');
    input?.focus();
    return null;
  }
  const result = await window.soHighlight.updateExportTitle({
    jobId: uiState.review.jobId,
    title,
  });
  if (!result.ok) {
    setMessage(result.message || 'タイトルの保存に失敗しました');
    return null;
  }
  applyJobs(result.jobs || []);
  return result.title;
}

function statusTone(status) {
  if (status === 'failed') return 'error';
  if (status === 'completed' || status === 'ready_for_review') return 'ok';
  if (status === 'analyzing' || status === 'transcribing' || status === 'exporting' || status === 'inspecting') {
    return 'warn';
  }
  return 'muted';
}

function progressForJob(job) {
  const base = JOB_PROGRESS[job.status] || {
    pct: 0,
    label: formatJobStatus(job.status),
    tone: 'muted',
  };
  const live = job.progress;
  if (live && ACTIVE_JOB_STATUSES.has(job.status)) {
    const pct = Number.isFinite(Number(live.pct))
      ? Math.max(base.pct * 0.4, Math.min(99, Number(live.pct)))
      : base.pct;
    return {
      pct,
      label: formatLiveProgressLabel(job, base.label),
      tone: base.tone,
    };
  }
  return base;
}

function formatLiveProgressLabel(job, fallbackLabel) {
  const live = job.progress;
  if (!live) {
    return fallbackLabel;
  }
  const label = live.label || fallbackLabel;
  const current = Number(live.current) || 0;
  const total = Number(live.total) || 0;
  const detail = live.detail ? ` · ${live.detail}` : '';
  if (total > 0) {
    return `${label} ${current}/${total}${detail}`;
  }
  return `${label}${detail}`;
}

function jobTimingStartMs(job) {
  if (
    job.status === 'exporting'
    || job.status === 'completed'
    || (job.status === 'failed' && job.timestamps?.export_started_at)
  ) {
    const exportStarted = Date.parse(job.timestamps?.export_started_at || '');
    if (Number.isFinite(exportStarted)) {
      return exportStarted;
    }
  }
  const started = Date.parse(job.timestamps?.started_at || '');
  return Number.isFinite(started) ? started : null;
}

function jobTimingEndMs(job) {
  if (ACTIVE_JOB_STATUSES.has(job.status)) {
    return Date.now();
  }
  if (job.status === 'ready_for_review') {
    const analyzed = Date.parse(job.timestamps?.analyzed_at || '');
    return Number.isFinite(analyzed) ? analyzed : null;
  }
  const finished = Date.parse(job.timestamps?.finished_at || '');
  if (Number.isFinite(finished)) {
    return finished;
  }
  const analyzed = Date.parse(job.timestamps?.analyzed_at || '');
  return Number.isFinite(analyzed) ? analyzed : null;
}

function elapsedSecForJob(job) {
  const start = jobTimingStartMs(job);
  const end = jobTimingEndMs(job);
  if (start == null || end == null || end < start) {
    return null;
  }
  return Math.max(0, (end - start) / 1000);
}

function estimateRemainingSec(job) {
  if (!ACTIVE_JOB_STATUSES.has(job.status)) {
    return null;
  }
  const elapsed = elapsedSecForJob(job);
  const pct = Number(job.progress?.pct);
  if (elapsed == null || elapsed < 5 || !(pct >= 8 && pct < 100)) {
    return null;
  }
  return Math.max(0, elapsed * ((100 - pct) / pct));
}

function formatProgressMeta(job) {
  const elapsed = elapsedSecForJob(job);
  if (ACTIVE_JOB_STATUSES.has(job.status)) {
    const parts = [];
    if (elapsed != null) {
      parts.push(`経過 ${formatClock(elapsed)}`);
    }
    const remaining = estimateRemainingSec(job);
    if (remaining != null) {
      parts.push(`残り約 ${formatClock(remaining)}`);
    }
    return parts.join(' · ');
  }
  if (job.status === 'ready_for_review' || job.status === 'completed' || job.status === 'failed') {
    if (elapsed != null && elapsed > 0) {
      return `所要 ${formatClock(elapsed)}`;
    }
  }
  return '';
}

function formatClock(sec) {
  const total = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function cloneCandidates(candidates) {
  return (candidates || []).map((item) => ({
    ...item,
    transcripts: (item.transcripts || []).map((t) => ({ ...t })),
    description: item.description ? { ...item.description } : null,
  }));
}

function sortCandidatesByScore(candidates) {
  return [...candidates].sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
}

function getSelectedCandidate() {
  return uiState.review.candidates.find((item) => item.id === uiState.review.selectedId) || null;
}

function markReviewDirty() {
  uiState.review.dirty = true;
}

function buildCandidatePatches() {
  const byId = new Map(uiState.review.baseline.map((item) => [item.id, item]));
  const patches = [];
  for (const candidate of uiState.review.candidates) {
    const base = byId.get(candidate.id);
    if (!base) continue;
    const patch = { id: candidate.id };
    let changed = false;
    if (Boolean(candidate.selected) !== Boolean(base.selected)) {
      patch.selected = Boolean(candidate.selected);
      changed = true;
    }
    if (Number(candidate.start_sec) !== Number(base.start_sec)) {
      patch.start_sec = Number(candidate.start_sec);
      changed = true;
    }
    if (Number(candidate.end_sec) !== Number(base.end_sec)) {
      patch.end_sec = Number(candidate.end_sec);
      changed = true;
    }
    if (changed) {
      patches.push(patch);
    }
  }
  return patches;
}

async function commitReviewDraft() {
  if (!uiState.review.jobId || !uiState.review.dirty) {
    return { ok: true, jobs: uiState.jobs };
  }
  const patches = buildCandidatePatches();
  if (patches.length === 0) {
    uiState.review.dirty = false;
    return { ok: true, jobs: uiState.jobs };
  }
  const result = await window.soHighlight.updateCandidates({
    jobId: uiState.review.jobId,
    patches,
  });
  if (result.ok) {
    uiState.review.dirty = false;
    uiState.review.baseline = cloneCandidates(uiState.review.candidates);
    applyJobs(result.jobs);
  }
  return result;
}

function resetReviewState() {
  const video = document.querySelector('#review-video');
  if (video) {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  if (uiState.review.seekReloadTimer) {
    clearTimeout(uiState.review.seekReloadTimer);
  }
  uiState.review = {
    jobId: null,
    baseline: [],
    candidates: [],
    selectedId: null,
    dirty: false,
    editOpen: false,
    addOpen: false,
    cropAspect: 'source',
    durationSec: 0,
    previewUrl: null,
    previewWindow: null,
    previewToken: (uiState.review.previewToken || 0) + 1,
    seekToken: (uiState.review.seekToken || 0) + 1,
    seeking: false,
    seekReloadTimer: null,
    jobStamp: null,
    trackColors: {},
    candidateFilter: 'all',
  };
}

function reviewJobStamp(job) {
  if (!job) {
    return null;
  }
  const candidateSig = (job.candidates || [])
    .map((item) => [
      item.id,
      item.selected ? 1 : 0,
      item.start_sec,
      item.end_sec,
    ].join(':'))
    .join(',');
  return `${job.status}|${candidateSig}`;
}

function setView(viewName, { reviewJobId = null } = {}) {
  uiState.currentView = viewName;
  uiState.reviewJobId = reviewJobId;

  document.querySelectorAll('[data-view-panel]').forEach((panel) => {
    panel.hidden = panel.dataset.viewPanel !== viewName;
  });

  document.querySelectorAll('.nav-item[data-view]').forEach((button) => {
    button.classList.toggle(
      'is-active',
      button.dataset.view === viewName
        || (viewName === 'review' && button.dataset.view === 'home'),
    );
  });

  const settingsSub = document.querySelector('#settings-nav-sub');
  if (settingsSub) {
    settingsSub.hidden = viewName !== 'settings';
  }

  if (viewName === 'settings') {
    setSettingsTab(uiState.settingsTab || 'analyze');
  }

  if (viewName === 'review') {
    renderReviewView();
  }
}

function setSettingsTab(tabId) {
  const allowed = new Set(['analyze', 'whisper', 'export', 'ingest', 'app']);
  const next = allowed.has(tabId) ? tabId : 'analyze';
  uiState.settingsTab = next;

  document.querySelectorAll('.settings-tab').forEach((button) => {
    const active = button.dataset.settingsTab === next;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  document.querySelectorAll('[data-settings-panel]').forEach((panel) => {
    const active = panel.dataset.settingsPanel === next;
    panel.hidden = !active;
    panel.classList.toggle('is-active', active);
  });

  document.querySelectorAll('[data-settings-nav]').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.settingsNav === next);
  });

  const selectedModel = document.querySelector('[data-whisper-field="model"]')?.value;
  applyAsrEngineVisibility(selectedModel ? asrEngineKind(selectedModel) : uiState.asrEngine);
}

async function leaveReviewIfNeeded() {
  if (uiState.currentView !== 'review') {
    return true;
  }
  // confirm は2択なので「離れるか」→「保存するか」。方針は review-leave（Q3）
  const leaveConfirmed = uiState.review.dirty
    ? window.confirm(
      '未保存の変更があります。確認画面を離れますか？\n\nOK: 離れる\nキャンセル: この画面に留まる',
    )
    : false;
  const saveConfirmed = uiState.review.dirty && leaveConfirmed
    ? window.confirm(
      '変更を保存しますか？\n\nOK: 保存して離れる\nキャンセル: 破棄して離れる',
    )
    : false;
  const decision = window.soHighlight.decideDirtyLeave({
    dirty: uiState.review.dirty,
    leaveConfirmed,
    saveConfirmed,
  });

  let commitResult = null;
  if (decision === 'save_then_leave') {
    commitResult = await commitReviewDraft();
  }
  const final = window.soHighlight.finalizeDirtyLeave(decision, commitResult);
  if (final.commitFailed) {
    setMessage(final.message || '保存に失敗しました');
    return false;
  }
  if (!final.leave) {
    return false;
  }
  resetReviewState();
  return true;
}

function applyJobs(jobs) {
  uiState.jobs = Array.isArray(jobs) ? jobs : [];
  renderHomeJobs();
  renderHistoryJobs();
  syncRuntimeMonitor(uiState.jobs);
  ensureProgressTimer();
  if (uiState.currentView !== 'review' || !uiState.review.jobId) {
    return;
  }
  const job = uiState.jobs.find((item) => item.id === uiState.review.jobId);
  if (!job) {
    resetReviewState();
    setView('home');
    return;
  }
  updateFullTranscriptPanel(job);
  // 他ジョブの進捗通知では確認画面を触らない（短尺プレビューのちらつき／停止の主因）
  if (uiState.review.dirty) {
    return;
  }
  const stamp = reviewJobStamp(job);
  if (stamp === uiState.review.jobStamp) {
    return;
  }
  uiState.review.jobStamp = stamp;
  uiState.review.candidates = cloneCandidates(job.candidates || []);
  uiState.review.baseline = cloneCandidates(job.candidates || []);
  renderReviewView();
}

function jobMatchesHomeFilter(job, filterId) {
  const status = job?.status || '';
  if (filterId === 'all') return true;
  if (filterId === 'active') return JOB_FILTER_ACTIVE.has(status);
  return status === filterId;
}

function filteredHomeJobs() {
  return uiState.jobs.filter((job) => jobMatchesHomeFilter(job, uiState.jobFilter));
}

function filteredHistoryJobs() {
  return uiState.jobs.filter((job) => (
    job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled'
  ));
}

function syncJobFilterChips() {
  document.querySelectorAll('[data-job-filter]').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.jobFilter === uiState.jobFilter);
  });
}

function renderHomeJobs() {
  renderJobTable(filteredHomeJobs(), {
    bodySelector: '#job-table-body',
    emptyText: '該当するジョブはありません。',
    showReveal: false,
  });
  syncJobFilterChips();
}

function renderHistoryJobs() {
  renderJobTable(filteredHistoryJobs(), {
    bodySelector: '#history-table-body',
    emptyText: '履歴はまだありません。',
    showReveal: true,
  });
}

function thumbTimeForCandidate(candidate) {
  const start = Number(candidate?.start_sec) || 0;
  const end = Number(candidate?.end_sec) || start;
  if (!(end > start)) return Math.max(0, start);
  return start + ((end - start) / 2);
}

function thumbTimeForJob(job) {
  const candidates = job?.candidates || [];
  const selected = candidates.find((item) => item.selected) || candidates[0];
  if (selected) return thumbTimeForCandidate(selected);
  const duration = Number(job?.media?.duration_sec) || 0;
  return duration > 0 ? duration / 2 : 0;
}

function thumbCacheKey(sourcePath, timeSec) {
  return `${sourcePath}|${Number(timeSec).toFixed(3)}`;
}

async function fillThumbImages(root = document) {
  const nodes = root.querySelectorAll('[data-thumb]');
  await Promise.all([...nodes].map(async (img) => {
    const jobId = img.dataset.jobId;
    const candidateId = img.dataset.candidateId || null;
    const sourcePath = img.dataset.sourcePath;
    const timeSec = Number(img.dataset.timeSec);
    if (!sourcePath && !jobId) return;
    const key = thumbCacheKey(sourcePath || jobId, timeSec);
    if (uiState.thumbCache[key]) {
      img.src = uiState.thumbCache[key];
      img.hidden = false;
      return;
    }
    try {
      const result = await window.soHighlight.resolveThumbnail({
        jobId,
        candidateId,
        sourcePath,
        timeSec,
      });
      if (result?.ok && result.url) {
        uiState.thumbCache[key] = result.url;
        img.src = result.url;
        img.hidden = false;
      }
    } catch {
      // ignore thumb errors
    }
  }));
}

function renderJobTable(jobs, {
  bodySelector = '#job-table-body',
  emptyText = 'ジョブはまだありません。',
  showReveal = false,
} = {}) {
  const body = document.querySelector(bodySelector);
  if (!body) return;
  if (!jobs || jobs.length === 0) {
    body.innerHTML = `<tr><td colspan="5" class="notice">${escapeHtml(emptyText)}</td></tr>`;
    return;
  }

  body.innerHTML = jobs.map((job) => {
    const progress = progressForJob(job);
    const candidates = job.candidates || [];
    const zeroCandidates = job.status === 'ready_for_review' && candidates.length === 0;
    const canReview = !zeroCandidates && (
      job.status === 'ready_for_review'
      || job.status === 'completed'
      || job.status === 'exporting'
      || candidates.length > 0
    );
    const canCancel = job.status === 'queued'
      || job.status === 'analyzing'
      || job.status === 'transcribing'
      || job.status === 'inspecting';
    const profileName = job.profile_name || job.profile_id || 'デフォルト';
    const fileName = fileNameFromJob(job);
    const errorNotice = job.error?.message
      && (job.status === 'failed' || job.error?.code === 'export_partial')
      ? `<div class="notice" title="${escapeHtml(job.error.message)}">${escapeHtml(truncateMessage(job.error.message, 120))}</div>`
      : '';
    const notice = zeroCandidates
      ? '<div class="notice">候補なし（閾値を見直して再解析）</div>'
      : errorNotice;
    const progressLabel = zeroCandidates
      ? '候補なし'
      : ((job.status === 'failed' || job.error?.code === 'export_partial') && job.error?.message
        ? truncateMessage(job.error.message, 40)
        : progress.label);
    const progressMeta = zeroCandidates ? '' : formatProgressMeta(job);
    const timeSec = thumbTimeForJob(job);
    return `
      <tr data-job-id="${escapeHtml(job.id)}">
        <td>
          <span class="status-badge" data-tone="${statusTone(job.status)}">
            ${escapeHtml(formatJobStatus(job.status))}
          </span>
        </td>
        <td>
          <div class="job-file-row">
            <img
              class="job-thumb"
              alt=""
              hidden
              data-thumb
              data-job-id="${escapeHtml(job.id)}"
              data-source-path="${escapeHtml(job.source?.path || '')}"
              data-time-sec="${escapeHtml(timeSec)}"
            >
            <div class="job-file" title="${escapeHtml(job.source?.path || '')}">
              ${escapeHtml(fileName)}
              ${notice}
            </div>
          </div>
        </td>
        <td>
          <div class="job-progress" title="${escapeHtml(job.error?.message || progress.label)}">${escapeHtml(progressLabel)}</div>
          ${progressMeta ? `<div class="job-progress-meta" data-progress-meta>${escapeHtml(progressMeta)}</div>` : '<div class="job-progress-meta" data-progress-meta></div>'}
          <div class="progress-track" data-tone="${progress.tone === 'ok' ? '' : progress.tone}">
            <span style="width:${progress.pct}%"></span>
          </div>
        </td>
        <td>${escapeHtml(profileName)}</td>
        <td>
          <div class="row-actions">
            <button
              type="button"
              class="btn btn--primary"
              data-action-row="review"
              data-job="${escapeHtml(job.id)}"
              ${canReview ? '' : 'disabled'}
            >${zeroCandidates ? '候補なし' : '確認する'}</button>
            ${showReveal ? `
            <button
              type="button"
              class="btn btn--ghost btn--icon-only"
              data-action-row="reveal"
              data-job="${escapeHtml(job.id)}"
              title="出力を開く"
              aria-label="出力を開く"
            >${window.soIcons.html('folder')}</button>` : ''}
            <button
              type="button"
              class="btn btn--ghost btn--icon-only"
              data-action-row="reanalyze"
              data-job="${escapeHtml(job.id)}"
              title="再解析"
              aria-label="再解析"
            >${window.soIcons.html('refresh')}</button>
            ${canCancel ? `
            <button
              type="button"
              class="btn btn--ghost btn--icon-only"
              data-action-row="cancel"
              data-job="${escapeHtml(job.id)}"
              title="キャンセル"
              aria-label="キャンセル"
            >${window.soIcons.html('ban')}</button>` : ''}
            <button
              type="button"
              class="btn btn--ghost btn--icon-only danger"
              data-action-row="delete"
              data-job="${escapeHtml(job.id)}"
              title="削除"
              aria-label="削除"
            >${window.soIcons.html('trash')}</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  body.querySelectorAll('[data-action-row="review"]').forEach((button) => {
    button.addEventListener('click', async () => {
      await openReview(button.dataset.job);
    });
  });

  body.querySelectorAll('[data-action-row="reveal"]').forEach((button) => {
    button.addEventListener('click', async () => {
      const result = await window.soHighlight.revealJobOutput(button.dataset.job);
      if (!result.ok) {
        setMessage(result.message || '出力フォルダを開けませんでした');
      }
    });
  });

  body.querySelectorAll('[data-action-row="reanalyze"]').forEach((button) => {
    button.addEventListener('click', async () => {
      const result = await window.soHighlight.reanalyzeJob(button.dataset.job);
      applyJobs(result.jobs);
      setMessage(`再解析を開始: ${button.dataset.job}`);
    });
  });

  body.querySelectorAll('[data-action-row="cancel"]').forEach((button) => {
    button.addEventListener('click', async () => {
      const jobId = button.dataset.job;
      const confirmed = window.confirm(`ジョブ ${jobId} の解析をキャンセルしますか？`);
      if (!confirmed) return;
      const result = await window.soHighlight.cancelJob(jobId);
      applyJobs(result.jobs);
      setMessage(result.aborted
        ? `解析を中断しました: ${jobId}`
        : `待機をキャンセルしました: ${jobId}`);
    });
  });

  body.querySelectorAll('[data-action-row="delete"]').forEach((button) => {
    button.addEventListener('click', async () => {
      const jobId = button.dataset.job;
      const confirmed = window.confirm(
        `ジョブ ${jobId} を削除しますか？\n元録画と書き出し済みファイルは削除されません。`,
      );
      if (!confirmed) {
        return;
      }
      const result = await window.soHighlight.deleteJob(jobId);
      applyJobs(result.jobs);
      setMessage(result.message);
      if (uiState.review.jobId === jobId) {
        resetReviewState();
        setView('home');
      }
    });
  });

  fillThumbImages(body);
}

function ensureProgressTimer() {
  const hasActive = uiState.jobs.some((job) => ACTIVE_JOB_STATUSES.has(job.status));
  if (hasActive && !uiState.progressTimer) {
    uiState.progressTimer = window.setInterval(() => {
      refreshJobProgressMeta();
    }, 1000);
  } else if (!hasActive && uiState.progressTimer) {
    window.clearInterval(uiState.progressTimer);
    uiState.progressTimer = null;
  }
}

function refreshJobProgressMeta() {
  for (const job of uiState.jobs) {
    if (!ACTIVE_JOB_STATUSES.has(job.status)) {
      continue;
    }
    const row = document.querySelector(`tr[data-job-id="${CSS.escape(job.id)}"]`);
    if (!row) {
      continue;
    }
    const meta = row.querySelector('[data-progress-meta]');
    const bar = row.querySelector('.progress-track > span');
    const label = row.querySelector('.job-progress');
    const progress = progressForJob(job);
    if (label) {
      label.textContent = job.status === 'failed' && job.error?.message
        ? truncateMessage(job.error.message, 40)
        : progress.label;
    }
    if (bar) {
      bar.style.width = `${progress.pct}%`;
    }
    if (meta) {
      meta.textContent = formatProgressMeta(job);
    }
  }
  ensureProgressTimer();
}

async function openReview(jobId) {
  const job = uiState.jobs.find((item) => item.id === jobId);
  if (!job) {
    setMessage('ジョブが見つかりません');
    return;
  }
  if (job.status === 'ready_for_review' && (job.candidates || []).length === 0) {
    setMessage('候補がありません。設定を見直して再解析してください');
    return;
  }

  uiState.review.jobId = jobId;
  uiState.review.baseline = cloneCandidates(job.candidates || []);
  uiState.review.candidates = cloneCandidates(job.candidates || []);
  uiState.review.selectedId = sortCandidatesByScore(uiState.review.candidates)[0]?.id || null;
  uiState.review.dirty = false;
  uiState.review.editOpen = false;
  uiState.review.addOpen = false;
  uiState.review.candidateFilter = 'all';
  uiState.review.trackColors = { ...(job.settings_snapshot?.track_colors || {}) };
  try {
    const profileId = job.profile_id || uiState.defaultProfileId || 'default';
    const profile = await window.soHighlight.getProfile(profileId);
    // 表示色は現在のプロファイルを優先（設定変更が再解析なしで反映される）
    uiState.review.trackColors = {
      ...uiState.review.trackColors,
      ...(profile.track_colors || {}),
    };
  } catch {
    // snapshot の色だけで続行
  }
  try {
    const exportSettings = await window.soHighlight.getExportSettings();
    const aspect = exportSettings?.aspect_ratio;
    uiState.review.cropAspect = CROP_ASPECTS.includes(aspect) ? aspect : 'source';
  } catch {
    uiState.review.cropAspect = 'source';
  }
  uiState.review.durationSec = Number(job.media?.duration_sec) || 0;
  uiState.review.previewUrl = null;
  uiState.review.previewWindow = null;
  uiState.review.seeking = false;
  uiState.review.jobStamp = reviewJobStamp(job);
  if (uiState.review.seekReloadTimer) {
    clearTimeout(uiState.review.seekReloadTimer);
    uiState.review.seekReloadTimer = null;
  }

  setView('review', { reviewJobId: jobId });
  renderReviewView();
  // F5: 確認画面を開いたときも事前生成をキック（解析完了時と二重でもキャッシュで無害）
  if (typeof window.soHighlight.pregenerateThumbnails === 'function') {
    window.soHighlight.pregenerateThumbnails({ jobId }).catch(() => {});
  }
  const centerSec = Number(uiState.review.candidates.find(
    (item) => item.id === uiState.review.selectedId,
  )?.start_sec) || 0;
  await loadReviewPreview(job, { centerSec });
  renderReviewView();
}

function absolutePreviewTime(videoTimeSec) {
  const window = uiState.review.previewWindow;
  if (!window) {
    return Number(videoTimeSec) || 0;
  }
  return (Number(window.startSec) || 0) + (Number(videoTimeSec) || 0);
}

function relativePreviewTime(absoluteSec) {
  const window = uiState.review.previewWindow;
  if (!window) {
    return Number(absoluteSec) || 0;
  }
  return Math.max(0, (Number(absoluteSec) || 0) - (Number(window.startSec) || 0));
}

function previewWindowContains(absoluteSec, { marginSec = 0.5 } = {}) {
  const window = uiState.review.previewWindow;
  if (!window) {
    return true;
  }
  const t = Number(absoluteSec) || 0;
  return t >= (Number(window.startSec) - marginSec)
    && t <= (Number(window.endSec) + marginSec);
}

function safeSeekVideo(video, timeSec, { resume = null } = {}) {
  if (!video?.src) {
    return;
  }
  const seekToken = (uiState.review.seekToken || 0) + 1;
  uiState.review.seekToken = seekToken;
  const max = Number.isFinite(video.duration) && video.duration > 0
    ? video.duration
    : Number.POSITIVE_INFINITY;
  const target = Math.min(max, Math.max(0, Number(timeSec) || 0));
  const shouldResume = resume == null ? !video.paused : Boolean(resume);
  uiState.review.seeking = true;
  try {
    video.pause();
  } catch {
    // ignore
  }
  let settled = false;
  const finish = () => {
    if (settled || uiState.review.seekToken !== seekToken) {
      return;
    }
    settled = true;
    clearTimeout(timeoutId);
    uiState.review.seeking = false;
    updateReviewPlayhead(absolutePreviewTime(video.currentTime));
    if (shouldResume) {
      video.play().catch(() => {});
    }
  };
  const onSeeked = () => {
    video.removeEventListener('seeked', onSeeked);
    video.removeEventListener('error', onError);
    finish();
  };
  const onError = () => {
    video.removeEventListener('seeked', onSeeked);
    video.removeEventListener('error', onError);
    if (uiState.review.seekToken === seekToken) {
      settled = true;
      clearTimeout(timeoutId);
      uiState.review.seeking = false;
    }
  };
  const timeoutId = setTimeout(() => {
    video.removeEventListener('seeked', onSeeked);
    video.removeEventListener('error', onError);
    finish();
  }, 1500);
  video.addEventListener('seeked', onSeeked);
  video.addEventListener('error', onError);
  try {
    if (Math.abs((Number(video.currentTime) || 0) - target) < 0.05) {
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      finish();
      return;
    }
    video.currentTime = target;
  } catch {
    onError();
  }
}

async function loadReviewPreview(job, { centerSec = 0 } = {}) {
  const fallback = document.querySelector('#review-video-fallback');
  const video = document.querySelector('#review-video');
  fallback.hidden = true;
  fallback.textContent = '';
  if (!job.source?.path) {
    fallback.hidden = false;
    fallback.textContent = 'ソースパスがありません';
    return;
  }
  const token = (uiState.review.previewToken || 0) + 1;
  uiState.review.previewToken = token;
  uiState.review.seekToken = (uiState.review.seekToken || 0) + 1;
  try {
    video.pause();
  } catch {
    // ignore
  }
  // 旧ソースの readyState で誤 seek しないよう一旦クリア
  video.removeAttribute('src');
  video.load();

  fallback.hidden = false;
  fallback.textContent = 'プレビューを準備中…（長尺は再生位置付近のみ変換します）';
  const stopProgress = typeof window.soHighlight.onPreviewProgress === 'function'
    ? window.soHighlight.onPreviewProgress((progress) => {
      if (!progress || uiState.review.previewToken !== token) return;
      if (progress.message) {
        fallback.textContent = progress.message;
        return;
      }
      if (progress.pct != null) {
        fallback.textContent = `プレビュー準備中 ${progress.pct}%`;
      }
    })
    : null;
  let result;
  try {
    result = await window.soHighlight.resolvePreviewMedia({
      sourcePath: job.source.path,
      centerSec,
      jobId: job.id,
      analysisAudioTracks: job.settings_snapshot?.analysis_audio_tracks || [],
    });
  } finally {
    if (typeof stopProgress === 'function') {
      stopProgress();
    }
  }
  if (uiState.review.previewToken !== token) {
    return;
  }
  if (!result.ok) {
    fallback.hidden = false;
    fallback.textContent = result.message || 'プレビューを再生できません';
    uiState.review.previewWindow = null;
    return;
  }
  uiState.review.previewUrl = result.url;
  uiState.review.previewWindow = result.windowed
    ? {
      startSec: Number(result.window_start_sec) || 0,
      endSec: Number(result.window_end_sec) || 0,
    }
    : null;
  const applyRelativeSeek = () => {
    if (uiState.review.previewToken !== token) {
      return;
    }
    const relative = relativePreviewTime(centerSec);
    safeSeekVideo(video, relative, { resume: false });
  };
  video.src = result.url;
  video.load();
  const audioNote = document.querySelector('#review-audio-note');
  if (audioNote) {
    const tracks = result.analysis_audio_tracks || job.settings_snapshot?.analysis_audio_tracks || [];
    if (result.audio_mix === 'mix' && tracks.length > 1) {
      audioNote.hidden = false;
      audioNote.textContent = `プレビュー音声: 解析トラック ${tracks.join(' + ')} の混合`;
    } else if (result.audio_mix === 'single' && tracks.length === 1) {
      audioNote.hidden = false;
      audioNote.textContent = `プレビュー音声: 解析トラック ${tracks[0]}`;
    } else if (tracks.length > 1) {
      audioNote.hidden = false;
      audioNote.textContent = `プレビュー音声: 解析トラック ${tracks.join(' + ')} の混合（準備中のキャッシュを利用）`;
    } else {
      audioNote.hidden = true;
      audioNote.textContent = '';
    }
  }
  if (result.windowed) {
    fallback.hidden = false;
    fallback.textContent = `プレビューは ${formatClock(result.window_start_sec)}〜${formatClock(result.window_end_sec)} の区間です。タイムラインの他の位置を触るとその付近を読み込みます。`;
  } else {
    fallback.hidden = true;
  }
  // 常に新しいメディアの metadata を待つ（短尺でも旧 readyState 誤判定を避ける）
  video.addEventListener('loadedmetadata', applyRelativeSeek, { once: true });
}

function bindReviewVideoEvents(video) {
  if (!video || video.dataset.reviewEventsBound === '1') {
    return;
  }
  video.dataset.reviewEventsBound = '1';
  video.addEventListener('loadedmetadata', () => {
    if (!uiState.review.durationSec && Number.isFinite(video.duration)) {
      // 窓プレビュー時は video.duration は窓長なのでソース長には使わない
      if (!uiState.review.previewWindow) {
        uiState.review.durationSec = video.duration;
        updateReviewTimeline();
        document.querySelector('#review-duration-label').textContent = formatClock(uiState.review.durationSec);
      }
    }
  });
  video.addEventListener('timeupdate', () => {
    if (uiState.review.seeking) {
      return;
    }
    updateReviewPlayhead(absolutePreviewTime(video.currentTime));
  });
  video.addEventListener('play', () => {
    setReviewPlayButton(true);
  });
  video.addEventListener('pause', () => {
    setReviewPlayButton(false);
  });
  video.addEventListener('error', () => {
    if (!uiState.review.jobId) {
      return;
    }
    const fallback = document.querySelector('#review-video-fallback');
    fallback.hidden = false;
    fallback.textContent = 'この形式の再生に失敗しました。タイムラインと文字起こしは利用できます。確認画面を開き直すと再変換を試します。';
  });
}

function candidateTitleFull(candidate) {
  return candidate.description?.text
    || `${candidate.id}: (説明なし)`;
}

function candidateTitle(candidate) {
  return truncateSynopsisDisplay(candidateTitleFull(candidate), 42);
}

function truncateSynopsisDisplay(text, maxChars = 42) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function renderReviewView() {
  const job = uiState.jobs.find((item) => item.id === uiState.review.jobId);
  const title = document.querySelector('#review-title');
  const subtitle = document.querySelector('#review-subtitle');
  const exportButton = document.querySelector('#review-export');
  const list = document.querySelector('#review-candidate-list');
  const count = document.querySelector('#review-candidate-count');
  const editPanel = document.querySelector('#review-edit-panel');
  const frame = document.querySelector('#review-video-frame');

  if (!job) {
    title.textContent = '確認';
    subtitle.textContent = 'ジョブが見つかりません';
    list.innerHTML = '';
    exportButton.disabled = true;
    return;
  }

  const editable = job.status === 'ready_for_review';
  const sorted = sortCandidatesByScore(uiState.review.candidates)
    .filter((candidate) => {
      const filter = uiState.review.candidateFilter || 'all';
      if (filter === 'selected') return Boolean(candidate.selected);
      if (filter === 'unselected') return !candidate.selected;
      return true;
    });
  title.textContent = '確認';
  subtitle.textContent = fileNameFromJob(job);
  const titleInput = document.querySelector('#review-export-title');
  if (titleInput && document.activeElement !== titleInput) {
    titleInput.value = job.export_title || pathStemFromJob(job);
    titleInput.disabled = !(job.status === 'ready_for_review' || job.status === 'completed');
  }
  const totalCount = (uiState.review.candidates || []).length;
  count.textContent = sorted.length === totalCount
    ? `候補 (${totalCount})`
    : `候補 (${sorted.length}/${totalCount})`;
  document.querySelectorAll('[data-candidate-filter]').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.candidateFilter === (uiState.review.candidateFilter || 'all'));
  });
  frame.dataset.aspect = uiState.review.cropAspect;
  editPanel.hidden = !uiState.review.editOpen;
  document.querySelector('#review-edit').classList.toggle('is-active', uiState.review.editOpen);
  document.querySelector('#review-crop').textContent =
    uiState.review.cropAspect === 'source' ? '比率' : `比率 (${uiState.review.cropAspect})`;
  const addButton = document.querySelector('#review-add-candidate');
  const addFields = document.querySelector('#review-add-fields');
  if (addButton && addFields) {
    addButton.disabled = !editable;
    addFields.hidden = !editable || !uiState.review.addOpen;
  }
  document.querySelector('#review-duration-label').textContent = formatClock(
    uiState.review.durationSec || job.media?.duration_sec || 0,
  );

  list.innerHTML = sorted.map((candidate) => {
    const active = candidate.id === uiState.review.selectedId;
    const timeSec = thumbTimeForCandidate(candidate);
    return `
      <li>
        <button
          type="button"
          class="review-candidate-item ${active ? 'is-active' : ''}"
          data-select-candidate="${escapeHtml(candidate.id)}"
        >
          <div class="review-candidate-item__top">
            <input
              type="checkbox"
              data-toggle-selected="${escapeHtml(candidate.id)}"
              ${candidate.selected ? 'checked' : ''}
              ${editable ? '' : 'disabled'}
            >
            <img
              class="review-candidate-thumb"
              alt=""
              hidden
              data-thumb
              data-job-id="${escapeHtml(job.id)}"
              data-candidate-id="${escapeHtml(candidate.id)}"
              data-source-path="${escapeHtml(job.source?.path || '')}"
              data-time-sec="${escapeHtml(timeSec)}"
            >
            <div>
              <div class="review-candidate-item__title" title="${escapeHtml(candidateTitleFull(candidate))}">${escapeHtml(candidateTitle(candidate))}</div>
              <div class="review-candidate-item__meta">
                <span class="review-candidate-item__score">${escapeHtml(candidate.score ?? '—')}</span>
                <span>${formatClock(candidate.start_sec)} – ${formatClock(candidate.end_sec)}</span>
                ${candidate.volume_peak_dbfs != null ? `<span>Peak ${Number(candidate.volume_peak_dbfs).toFixed(1)} dB</span>` : ''}
                ${candidate.manual ? '<span>手動</span>' : ''}
              </div>
            </div>
          </div>
        </button>
      </li>
    `;
  }).join('') || '<li class="notice">候補がありません</li>';

  fillThumbImages(list);
  list.querySelectorAll('[data-select-candidate]').forEach((button) => {
    button.addEventListener('click', (event) => {
      if (event.target.matches('input[data-toggle-selected]')) {
        return;
      }
      selectReviewCandidate(button.dataset.selectCandidate);
    });
  });

  list.querySelectorAll('[data-toggle-selected]').forEach((input) => {
    input.addEventListener('click', (event) => {
      event.stopPropagation();
    });
    input.addEventListener('change', () => {
      if (!editable) return;
      const candidate = uiState.review.candidates.find((item) => item.id === input.dataset.toggleSelected);
      if (!candidate) return;
      candidate.selected = input.checked;
      markReviewDirty();
      updateReviewSummary();
    });
  });

  const selected = getSelectedCandidate();
  renderReviewTranscript(selected);
  updateReviewTimeline();
  updateReviewSummary();
  exportButton.disabled = !editable || !uiState.review.candidates.some((item) => item.selected);
  updateFullTranscriptPanel(job);

  if (uiState.review.editOpen && selected && editable) {
    document.querySelector('#review-edit-start').value = Number(selected.start_sec).toFixed(1);
    document.querySelector('#review-edit-end').value = Number(selected.end_sec).toFixed(1);
  }

  document.querySelector('#review-edit-start').disabled = !editable;
  document.querySelector('#review-edit-end').disabled = !editable;
  document.querySelector('#review-unselect').disabled = !editable || !selected;
  document.querySelector('#review-edit').disabled = !editable || !selected;
}

function selectReviewCandidate(candidateId) {
  uiState.review.selectedId = candidateId;
  const selected = getSelectedCandidate();
  const job = uiState.jobs.find((item) => item.id === uiState.review.jobId);
  const video = document.querySelector('#review-video');
  const start = Number(selected?.start_sec) || 0;
  if (selected && job && video?.src) {
    if (previewWindowContains(start)) {
      safeSeekVideo(video, relativePreviewTime(start), { resume: false });
    } else {
      loadReviewPreview(job, { centerSec: start });
    }
  }
  renderReviewView();
}

function renderReviewTranscript(candidate) {
  const container = document.querySelector('#review-transcript');
  const transcripts = candidate?.transcripts || [];
  const job = uiState.jobs.find((item) => item.id === uiState.review.jobId);
  const stubReason = job?.whisper?.stub_reason;
  const trackColors = {
    ...(job?.settings_snapshot?.track_colors || {}),
    ...(uiState.review.trackColors || {}),
  };
  const palette = ['#64748b', '#0ea5e9', '#10b981', '#f59e0b', '#8b5cf6', '#ef4444', '#06b6d4', '#ec4899'];
  const colorForTrack = (track) => {
    const key = Number(track);
    const raw = trackColors[key] ?? trackColors[String(key)];
    if (typeof raw === 'string' && /^#[0-9a-fA-F]{6}$/i.test(raw.trim())) {
      return raw.trim().toLowerCase();
    }
    const index = Math.max(1, key || 1) - 1;
    return palette[index % palette.length];
  };
  if (!candidate) {
    container.innerHTML = '<p class="notice">候補を選択してください</p>';
    return;
  }
  if (transcripts.length === 0) {
    container.innerHTML = '<p class="notice">文字起こしがありません</p>';
    return;
  }
  const hasStub = Boolean(stubReason)
    || transcripts.some((item) => String(item.text || '').includes('[stub]'));
  container.innerHTML = `
    ${hasStub ? `<p class="notice">Whisper がスタブ動作です。${escapeHtml(stubReason || 'モデル導入を確認し、再解析してください。')}</p>` : ''}
    ${transcripts.map((item) => {
      const color = colorForTrack(item.track);
      return `
      <div class="review-transcript-item" style="--track-color:${escapeHtml(color)}">
        <div class="review-transcript-item__meta">
          [${escapeHtml(item.label || `T${item.track ?? '?'}`)}]
          ${formatClock(item.start_sec)}
        </div>
        <div class="review-transcript-item__text">${escapeHtml(item.text || '')}</div>
      </div>
    `;
    }).join('')}
  `;
}

function updateReviewSummary() {
  const selected = uiState.review.candidates.filter((item) => item.selected);
  const totalSec = selected.reduce(
    (sum, item) => sum + Math.max(0, Number(item.end_sec) - Number(item.start_sec)),
    0,
  );
  document.querySelector('#review-summary').textContent =
    `採用 ${selected.length} 件 · 合計 ${formatClock(totalSec)}`;
}

function updateFullTranscriptPanel(job) {
  const generateBtn = document.querySelector('#review-transcribe-full');
  const cancelBtn = document.querySelector('#review-cancel-full');
  const statusEl = document.querySelector('#review-full-transcript-status');
  if (!generateBtn || !cancelBtn || !statusEl) {
    return;
  }
  if (!job) {
    generateBtn.disabled = true;
    cancelBtn.hidden = true;
    statusEl.hidden = true;
    return;
  }
  const ft = job.full_transcript || null;
  const status = ft?.status || null;
  const running = status === 'queued' || status === 'running';
  const canGenerate = job.status === 'ready_for_review' || job.status === 'completed';
  generateBtn.disabled = !canGenerate || running;
  cancelBtn.hidden = !running;
  cancelBtn.disabled = !running;

  if (!status) {
    statusEl.hidden = true;
    statusEl.textContent = '';
    return;
  }

  statusEl.hidden = false;
  if (status === 'queued') {
    statusEl.textContent = 'フル尺文字起こし待機中…';
  } else if (status === 'running') {
    const pct = Math.round(Number(ft.pct) || 0);
    const detail = ft.detail ? ` · ${ft.detail}` : '';
    statusEl.textContent = `フル尺文字起こし ${pct}%${detail}`;
  } else if (status === 'completed') {
    const paths = ft.paths || {};
    const srtPaths = (paths.srt_tracks || [])
      .map((item) => item.path || item)
      .concat(Array.isArray(paths.srt) ? paths.srt : []);
    const pathText = [...new Set([...srtPaths, paths.csv].filter(Boolean))].join(' / ');
    statusEl.textContent = pathText
      ? `フル尺字幕を出力しました: ${pathText}`
      : 'フル尺字幕の生成が完了しました';
  } else if (status === 'failed') {
    statusEl.textContent = `フル尺生成に失敗: ${ft.error?.message || '不明なエラー'}`;
  } else if (status === 'cancelled') {
    statusEl.textContent = 'フル尺文字起こしをキャンセルしました';
  } else {
    statusEl.textContent = '';
    statusEl.hidden = true;
  }
}

function updateReviewTimeline() {
  const duration = Number(uiState.review.durationSec) || 0;
  const markers = document.querySelector('#review-timeline-markers');
  const active = document.querySelector('#review-timeline-active');
  if (!duration) {
    markers.innerHTML = '';
    active.style.width = '0';
    active.style.left = '0';
    return;
  }
  markers.innerHTML = uiState.review.candidates.map((candidate) => {
    const left = (Number(candidate.start_sec) / duration) * 100;
    const width = (Math.max(0, Number(candidate.end_sec) - Number(candidate.start_sec)) / duration) * 100;
    return `<span class="review-timeline-marker" style="left:${left}%;width:${Math.max(width, 0.4)}%"></span>`;
  }).join('');

  const selected = getSelectedCandidate();
  if (!selected) {
    active.style.width = '0';
    active.style.opacity = '0';
    return;
  }
  active.style.opacity = '1';
  const left = (Number(selected.start_sec) / duration) * 100;
  const width = (Math.max(0, Number(selected.end_sec) - Number(selected.start_sec)) / duration) * 100;
  active.style.left = `${left}%`;
  active.style.width = `${Math.max(width, 0.4)}%`;
}

function updateReviewPlayhead(currentTime) {
  const duration = Number(uiState.review.durationSec) || 0;
  const playhead = document.querySelector('#review-timeline-playhead');
  if (!duration) {
    playhead.style.left = '0';
    return;
  }
  playhead.style.left = `${(currentTime / duration) * 100}%`;
}

function seekReviewTimeline(clientX) {
  const timeline = document.querySelector('#review-timeline');
  const video = document.querySelector('#review-video');
  const duration = Number(uiState.review.durationSec) || 0;
  if (!duration || !video?.src) return;
  const rect = timeline.getBoundingClientRect();
  const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  const absolute = ratio * duration;
  updateReviewPlayhead(absolute);

  if (previewWindowContains(absolute)) {
    safeSeekVideo(video, relativePreviewTime(absolute));
    return;
  }

  const job = uiState.jobs.find((item) => item.id === uiState.review.jobId);
  if (!job) {
    return;
  }
  if (uiState.review.seekReloadTimer) {
    clearTimeout(uiState.review.seekReloadTimer);
  }
  uiState.review.seekReloadTimer = setTimeout(() => {
    uiState.review.seekReloadTimer = null;
    loadReviewPreview(job, { centerSec: absolute });
  }, 280);
}

function clientXToTimelineSec(clientX) {
  const timeline = document.querySelector('#review-timeline');
  const duration = Number(uiState.review.durationSec) || 0;
  if (!duration) return 0;
  const rect = timeline.getBoundingClientRect();
  const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  return ratio * duration;
}

/** renderer は require 不可のため timeline-range.js と同ロジックを持つ */
function normalizeTimelineDragRange(a, b, durationSec, { minLen = 0.5 } = {}) {
  const duration = Number(durationSec);
  if (!Number.isFinite(duration) || duration <= 0) {
    return null;
  }
  let start = Math.min(Number(a), Number(b));
  let end = Math.max(Number(a), Number(b));
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return null;
  }
  start = Math.max(0, Math.min(duration, start));
  end = Math.max(0, Math.min(duration, end));
  if (end < start) {
    const tmp = start;
    start = end;
    end = tmp;
  }
  if (end - start < minLen) {
    return null;
  }
  return {
    start_sec: Math.round(start * 10) / 10,
    end_sec: Math.round(end * 10) / 10,
  };
}

function isDragGesture(startClientX, clientX, { thresholdPx = 6 } = {}) {
  return Math.abs(Number(clientX) - Number(startClientX)) >= thresholdPx;
}

function setTimelineDraftRange(startSec, endSec) {
  const draft = document.querySelector('#review-timeline-draft');
  const duration = Number(uiState.review.durationSec) || 0;
  if (!draft || !duration) {
    return;
  }
  const range = normalizeTimelineDragRange(startSec, endSec, duration, { minLen: 0.01 });
  if (!range) {
    draft.hidden = true;
    return;
  }
  const left = (range.start_sec / duration) * 100;
  const width = ((range.end_sec - range.start_sec) / duration) * 100;
  draft.hidden = false;
  draft.style.left = `${left}%`;
  draft.style.width = `${Math.max(width, 0.4)}%`;
}

function clearTimelineDraft() {
  const draft = document.querySelector('#review-timeline-draft');
  if (draft) {
    draft.hidden = true;
    draft.style.width = '0';
  }
}

async function addManualCandidateFromRange(startSec, endSec) {
  if (!uiState.review.jobId) {
    return { ok: false, message: 'ジョブがありません' };
  }
  const result = await window.soHighlight.addCandidate({
    jobId: uiState.review.jobId,
    start_sec: startSec,
    end_sec: endSec,
    selected: true,
  });
  if (!result.ok) {
    return result;
  }
  applyJobs(result.jobs);
  uiState.review.candidates = cloneCandidates(
    uiState.jobs.find((item) => item.id === uiState.review.jobId)?.candidates || [],
  );
  uiState.review.baseline = cloneCandidates(uiState.review.candidates);
  uiState.review.selectedId = result.candidate?.id || uiState.review.selectedId;
  uiState.review.dirty = false;
  uiState.review.addOpen = false;
  return result;
}

function applyCandidateRange(selected, startSec, endSec) {
  const duration = Number(uiState.review.durationSec) || Math.max(endSec, startSec + 0.5);
  const minLen = 0.5;
  let start = Math.max(0, Number(startSec));
  let end = Math.min(duration, Number(endSec));
  if (end - start < minLen) {
    end = Math.min(duration, start + minLen);
    if (end - start < minLen) {
      start = Math.max(0, end - minLen);
    }
  }
  selected.start_sec = Math.round(start * 10) / 10;
  selected.end_sec = Math.round(end * 10) / 10;
}

function bindReviewTimelineInteractions() {
  const timeline = document.querySelector('#review-timeline');
  if (!timeline || timeline.dataset.bound === '1') {
    return;
  }
  timeline.dataset.bound = '1';
  let drag = null;

  timeline.addEventListener('pointerdown', (event) => {
    const handle = event.target.closest('[data-edge]');
    const job = uiState.jobs.find((item) => item.id === uiState.review.jobId);
    const editable = job?.status === 'ready_for_review';

    if (handle) {
      if (!editable) {
        return;
      }
      const selected = getSelectedCandidate();
      if (!selected) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      drag = { kind: 'resize', edge: handle.dataset.edge, pointerId: event.pointerId };
      timeline.setPointerCapture(event.pointerId);
      uiState.review.editOpen = true;
      document.querySelector('#review-edit-panel').hidden = false;
      document.querySelector('#review-edit').classList.add('is-active');
      return;
    }

    // 空欄: クリック seek / ドラッグ新規（editable 時のみ新規）
    event.preventDefault();
    drag = {
      kind: editable ? 'create-pending' : 'seek',
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startSec: clientXToTimelineSec(event.clientX),
      currentSec: clientXToTimelineSec(event.clientX),
      moved: false,
    };
    timeline.setPointerCapture(event.pointerId);
  });

  timeline.addEventListener('pointermove', (event) => {
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }

    if (drag.kind === 'resize') {
      const selected = getSelectedCandidate();
      if (!selected) {
        return;
      }
      const sec = clientXToTimelineSec(event.clientX);
      if (drag.edge === 'start') {
        applyCandidateRange(selected, sec, selected.end_sec);
      } else {
        applyCandidateRange(selected, selected.start_sec, sec);
      }
      markReviewDirty();
      updateReviewTimeline();
      document.querySelector('#review-edit-start').value = Number(selected.start_sec).toFixed(1);
      document.querySelector('#review-edit-end').value = Number(selected.end_sec).toFixed(1);
      return;
    }

    if (drag.kind === 'create-pending' || drag.kind === 'create') {
      drag.currentSec = clientXToTimelineSec(event.clientX);
      if (!drag.moved && isDragGesture(drag.startClientX, event.clientX)) {
        drag.moved = true;
        drag.kind = 'create';
      }
      if (drag.kind === 'create') {
        setTimelineDraftRange(drag.startSec, drag.currentSec);
      }
    }
  });

  const endDrag = async (event) => {
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    const finished = drag;
    drag = null;
    try {
      timeline.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }

    if (finished.kind === 'resize') {
      updateReviewSummary();
      updateReviewTimeline();
      return;
    }

    if (finished.kind === 'create') {
      clearTimelineDraft();
      const range = normalizeTimelineDragRange(
        finished.startSec,
        finished.currentSec,
        uiState.review.durationSec,
      );
      if (!range) {
        seekReviewTimeline(event.clientX);
        return;
      }
      const result = await addManualCandidateFromRange(range.start_sec, range.end_sec);
      if (!result.ok) {
        setMessage(result.message || '候補の追加に失敗しました');
        return;
      }
      setMessage(`候補 ${result.candidate?.id || ''} を追加しました`);
      renderReviewView();
      return;
    }

    // seek / create-pending（短いクリック）
    clearTimelineDraft();
    seekReviewTimeline(event.clientX);
  };
  timeline.addEventListener('pointerup', endDrag);
  timeline.addEventListener('pointercancel', (event) => {
    clearTimelineDraft();
    endDrag(event);
  });
}

function applyEditTimesFromInputs() {
  const selected = getSelectedCandidate();
  if (!selected) return;
  const start = Number(document.querySelector('#review-edit-start').value);
  const end = Number(document.querySelector('#review-edit-end').value);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    setMessage('終了時刻は開始より後にしてください');
    return;
  }
  applyCandidateRange(selected, start, end);
  markReviewDirty();
  renderReviewView();
}

async function leaveReviewToHome({ discard = false } = {}) {
  if (uiState.review.dirty && !discard) {
    const leaveConfirmed = window.confirm(
      '未保存の変更があります。ジョブ一覧へ戻りますか？\n\nOK: 戻る\nキャンセル: この画面に留まる',
    );
    const saveConfirmed = leaveConfirmed
      ? window.confirm(
        '変更を保存しますか？\n\nOK: 保存して戻る\nキャンセル: 破棄して戻る',
      )
      : false;
    const decision = window.soHighlight.decideDirtyLeave({
      dirty: true,
      leaveConfirmed,
      saveConfirmed,
    });
    let commitResult = null;
    if (decision === 'save_then_leave') {
      commitResult = await commitReviewDraft();
    }
    const final = window.soHighlight.finalizeDirtyLeave(decision, commitResult);
    if (final.commitFailed) {
      setMessage(final.message || '保存に失敗しました');
      return;
    }
    if (!final.leave) {
      return;
    }
    if (final.saved) {
      setMessage('確認内容を保存しました');
    }
  }
  resetReviewState();
  setView('home');
}


async function renderProfileSettings() {
  const trackContainer = document.querySelector('#profile-tracks');
  const paramContainer = document.querySelector('#profile-params');
  const select = document.querySelector('#profile-select');
  const defaultSelect = document.querySelector('#profile-default-select');
  const deleteButton = document.querySelector('#profile-delete');

  const [profiles, watch, whisper] = await Promise.all([
    window.soHighlight.listProfiles(),
    window.soHighlight.getWatchConfig(),
    window.soHighlight.getWhisperSettings(),
  ]);
  const selectedModel = document.querySelector('[data-whisper-field="model"]')?.value
    || whisper?.model
    || 'base';
  uiState.asrEngine = asrEngineKind(selectedModel);
  uiState.defaultProfileId = watch?.default_profile_id || 'default';
  if (!profiles.some((item) => item.id === uiState.settingsProfileId)) {
    uiState.settingsProfileId = uiState.defaultProfileId;
  }

  const optionsHtml = profiles.map((item) => `
    <option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}${item.builtin ? '（組み込み）' : ''}</option>
  `).join('');
  select.innerHTML = optionsHtml;
  select.value = uiState.settingsProfileId;
  defaultSelect.innerHTML = optionsHtml;
  defaultSelect.value = uiState.defaultProfileId;

  const profileList = document.querySelector('#profile-list');
  if (profileList) {
    profileList.innerHTML = profiles.map((item) => `
      <li>
        <button
          type="button"
          class="profile-list__item ${item.id === uiState.settingsProfileId ? 'is-active' : ''}"
          data-profile-pick="${escapeHtml(item.id)}"
        >
          <span>${escapeHtml(item.name)}</span>
          <span class="tag">${
            item.id === uiState.defaultProfileId ? '取り込み既定' : (item.builtin ? '組み込み' : '')
          }</span>
        </button>
      </li>
    `).join('');
    profileList.querySelectorAll('[data-profile-pick]').forEach((button) => {
      button.addEventListener('click', async () => {
        uiState.settingsProfileId = button.dataset.profilePick;
        await renderProfileSettings();
      });
    });
  }

  const profile = await window.soHighlight.getProfile(uiState.settingsProfileId);
  const selected = new Set((profile.analysis_audio_tracks || []).map(Number));
  const labels = profile.track_labels || {};
  const names = profile.track_names || {};
  const trackPrompts = profile.track_initial_prompts || {};
  const trackEnrollments = profile.track_haas_enrollments || {};
  const canDelete = profile.id !== 'default' && !profile.builtin
    && profile.id !== uiState.defaultProfileId;
  if (deleteButton) {
    deleteButton.disabled = !canDelete;
  }

  trackContainer.innerHTML = Array.from({ length: 6 }, (_, offset) => {
    const track = offset + 1;
    const label = labels[track] || labels[String(track)] || '';
    const name = names[track] || names[String(track)] || '';
    const prompt = trackPrompts[track] || trackPrompts[String(track)] || '';
    const enrollment = trackEnrollments[track] || trackEnrollments[String(track)] || null;
    const enrollLabel = enrollment?.source_name
      || (enrollment?.wav_path ? String(enrollment.wav_path).split(/[/\\]/).pop() : '');
    const colors = profile.track_colors || {};
    const color = colors[track] || colors[String(track)]
      || ['#64748b', '#0ea5e9', '#10b981', '#f59e0b', '#8b5cf6', '#ef4444'][track - 1]
      || '#64748b';
    return `
      <div class="profile-track-row">
        <div class="profile-track-row__main">
          <input
            type="checkbox"
            id="profile-track-${track}"
            data-track="${track}"
            ${selected.has(track) ? 'checked' : ''}
          >
          <label for="profile-track-${track}">トラック ${track}</label>
          <input
            type="color"
            class="profile-track-color"
            data-color-for="${track}"
            value="${escapeHtml(color)}"
            title="文字起こしの表示色"
            aria-label="トラック ${track} の色"
          >
          <input
            type="text"
            data-label-for="${track}"
            value="${escapeHtml(label)}"
            placeholder="表示名（例: マイク1）"
            aria-label="トラック ${track} の表示名"
          >
          <input
            type="text"
            data-name-for="${track}"
            value="${escapeHtml(name)}"
            placeholder="name（例: mic1）"
            pattern="[A-Za-z0-9_]*"
            maxlength="32"
            aria-label="トラック ${track} のファイル名用 name"
            title="半角英数とアンダースコア。SRTファイル名に使います"
          >
        </div>
        <div class="settings-field profile-track-prompt" data-asr-engines="whisper">
          <span>初期プロンプト（任意・このトラック）</span>
          <input
            type="text"
            data-prompt-for="${track}"
            value="${escapeHtml(prompt)}"
            maxlength="500"
            placeholder="空欄なら共通プロンプト"
            aria-label="トラック ${track} の初期プロンプト"
          >
        </div>
        <div class="settings-field profile-track-haas" data-asr-engines="haas">
          <span>Haas Focus（話者の声・単独 0.5〜60秒）</span>
          <div class="profile-track-haas__row">
            <span class="profile-track-haas__status">${
              enrollLabel
                ? escapeHtml(`登録済: ${enrollLabel}`)
                : '未登録'
            }</span>
            <button
              type="button"
              class="btn btn--ghost"
              data-haas-enroll="${track}"
            >声を登録</button>
            <button
              type="button"
              class="btn btn--ghost"
              data-haas-clear-enroll="${track}"
              ${enrollLabel ? '' : 'disabled'}
            >解除</button>
          </div>
        </div>
      </div>
    `;
  }).join('');

  trackContainer.querySelectorAll('[data-haas-enroll]').forEach((button) => {
    button.addEventListener('click', async () => {
      const track = Number(button.dataset.haasEnroll);
      const result = await window.soHighlight.chooseHaasEnrollment({
        track,
        profileId: uiState.settingsProfileId || 'default',
      });
      if (result?.canceled) {
        return;
      }
      if (!result?.ok) {
        document.querySelector('#profile-message').textContent =
          result?.message || '声の登録に失敗しました';
        return;
      }
      document.querySelector('#profile-message').textContent =
        `トラック ${track} の声を登録しました（Haas Focus）`;
      await renderProfileSettings();
    });
  });
  trackContainer.querySelectorAll('[data-haas-clear-enroll]').forEach((button) => {
    button.addEventListener('click', async () => {
      const track = Number(button.dataset.haasClearEnroll);
      const result = await window.soHighlight.clearHaasEnrollment({
        track,
        profileId: uiState.settingsProfileId || 'default',
      });
      if (!result?.ok) {
        document.querySelector('#profile-message').textContent =
          result?.message || '登録の解除に失敗しました';
        return;
      }
      document.querySelector('#profile-message').textContent =
        `トラック ${track} の声登録を解除しました`;
      await renderProfileSettings();
    });
  });

  const fields = [
    ['name', 'プロファイル名', profile.name, 'text'],
    ['volume_threshold_dbfs', '音量閾値 (dBFS)', profile.volume_threshold_dbfs, 'number'],
    ['silence_threshold_dbfs', '沈黙閾値 (dBFS)', profile.silence_threshold_dbfs, 'number'],
    ['silence_min_duration_sec', '沈黙除外秒数', profile.silence_min_duration_sec, 'number'],
    ['candidate_min_sec', '候補最小尺 (秒)', profile.candidate_min_sec, 'number'],
    ['candidate_max_sec', '候補最大尺 (秒)', profile.candidate_max_sec, 'number'],
    ['merge_gap_sec', 'マージ間隔 (秒)', profile.merge_gap_sec, 'number'],
    ['pad_before_sec', '開始前余白 (秒)', profile.pad_before_sec, 'number'],
    ['pad_after_sec', '終了後余白 (秒)', profile.pad_after_sec, 'number'],
    ['candidate_display_limit', '表示上限件数', profile.candidate_display_limit, 'number'],
    ['auto_select_top_n', '自動採用件数（上位N）', profile.auto_select_top_n ?? 10, 'number'],
    ['transcript_short_penalty_chars', '短文減点文字数', profile.transcript_short_penalty_chars, 'number'],
    ['score_volume_weight', '音量スコア重み', profile.score_volume_weight, 'number'],
    ['score_transcript_weight', 'テキストスコア重み', profile.score_transcript_weight, 'number'],
    ['score_lexicon_weight', '辞書スコア重み', profile.score_lexicon_weight ?? 0.30, 'number'],
    ['score_gap_weight', '緩急スコア重み', profile.score_gap_weight ?? 0.15, 'number'],
    ['score_dsp_weight', 'DSPスコア重み（悲鳴・爆笑寄り）', profile.score_dsp_weight ?? 0.15, 'number'],
    ['score_gap_lookback_sec', '緩急lookback秒', profile.score_gap_lookback_sec ?? 1.5, 'number'],
    ['expected_audio_track_count', '想定トラック本数（空=未設定）', profile.expected_audio_track_count ?? '', 'number'],
    ['crosstalk_filter_enabled', 'クロストーク除外（漏れ声カット）', profile.crosstalk_filter_enabled !== false, 'checkbox'],
    ['crosstalk_min_overlap_sec', 'クロストーク最小重なり (秒)', profile.crosstalk_min_overlap_sec ?? 0.15, 'number'],
    ['crosstalk_min_db_gap', 'クロストーク最小音量差 (dB・loose時)', profile.crosstalk_min_db_gap ?? 8.0, 'number'],
  ];
  const crosstalkMode = profile.crosstalk_mode === 'loose' ? 'loose' : 'strict';

  const reactionText = (profile.reaction_words || [])
    .map((item) => `${item.pattern}\t${item.weight}`)
    .join('\n');

  paramContainer.innerHTML = `${fields.map(([key, label, value, type]) => {
    if (type === 'checkbox') {
      return `
    <label class="settings-field">
      <span>${label}</span>
      <input type="checkbox" data-profile-field="${key}" ${value ? 'checked' : ''}>
    </label>`;
    }
    return `
    <label class="settings-field">
      <span>${label}</span>
      <input
        type="${type}"
        data-profile-field="${key}"
        value="${escapeHtml(value)}"
        ${type === 'number' ? 'step="any"' : ''}
      >
    </label>`;
  }).join('')}
    <label class="settings-field settings-field--wide">
      <span>クロストークモード</span>
      <select data-profile-field="crosstalk_mode">
        <option value="strict" ${crosstalkMode === 'strict' ? 'selected' : ''}>strict（重なりは大きい方だけ・漏れ向け）</option>
        <option value="loose" ${crosstalkMode === 'loose' ? 'selected' : ''}>loose（音量差が大きいときだけ落とす）</option>
      </select>
    </label>
    <p class="notice settings-field--wide">strict は被りも落とします。対談で残すなら loose。</p>
    <label class="settings-field settings-field--wide">
      <span>リアクション辞書（1行: パターン[TAB]重み）</span>
      <textarea data-profile-field="reaction_words" rows="8">${escapeHtml(reactionText)}</textarea>
    </label>
    <p class="notice settings-field--wide">正規表現可。例: やば|ヤバ&#9;2</p>
  `;
  applyAsrEngineVisibility(uiState.asrEngine);
}

function readProfileForm() {
  const trackContainer = document.querySelector('#profile-tracks');
  const analysis_audio_tracks = [];
  const track_labels = {};
  const track_names = {};
  const track_colors = {};
  trackContainer.querySelectorAll('input[data-track]').forEach((checkbox) => {
    const track = Number(checkbox.dataset.track);
    if (checkbox.checked) {
      analysis_audio_tracks.push(track);
    }
    const labelInput = trackContainer.querySelector(`input[data-label-for="${track}"]`);
    if (labelInput?.value.trim()) {
      track_labels[track] = labelInput.value.trim();
    }
    const nameInput = trackContainer.querySelector(`input[data-name-for="${track}"]`);
    if (nameInput?.value.trim()) {
      track_names[track] = nameInput.value.trim();
    }
    const colorInput = trackContainer.querySelector(`input[data-color-for="${track}"]`);
    if (colorInput?.value) {
      track_colors[track] = colorInput.value;
    }
  });

  const payload = {
    profileId: uiState.settingsProfileId || 'default',
    analysis_audio_tracks,
    track_labels,
    track_names,
    track_colors,
    track_initial_prompts: {},
  };
  trackContainer.querySelectorAll('input[data-prompt-for]').forEach((input) => {
    const track = Number(input.dataset.promptFor);
    const text = input.value.trim();
    if (text) {
      payload.track_initial_prompts[track] = text;
    }
  });
  document.querySelectorAll('[data-profile-field]').forEach((input) => {
    const key = input.dataset.profileField;
    if (input.type === 'checkbox') {
      payload[key] = input.checked;
      return;
    }
    if (key === 'expected_audio_track_count' && input.value.trim() === '') {
      payload[key] = null;
      return;
    }
    if (key === 'reaction_words') {
      payload[key] = String(input.value || '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'))
        .map((line) => {
          const parts = line.split(/\t+/);
          const pattern = (parts[0] || '').trim();
          const weight = Number(parts[1] ?? 1);
          return { pattern, weight: Number.isFinite(weight) ? weight : 1 };
        })
        .filter((item) => item.pattern);
      return;
    }
    payload[key] = input.type === 'number' ? Number(input.value) : input.value;
  });
  return payload;
}

async function saveProfileSettings() {
  const result = await window.soHighlight.updateProfile(readProfileForm());
  if (!result.ok) {
    document.querySelector('#profile-message').textContent = result.message;
    return false;
  }
  const defaultId = document.querySelector('#profile-default-select')?.value;
  if (defaultId && defaultId !== uiState.defaultProfileId) {
    const watchResult = await window.soHighlight.updateWatchConfig({
      default_profile_id: defaultId,
    });
    if (!watchResult.ok) {
      document.querySelector('#profile-message').textContent = watchResult.message
        || '取り込み既定の更新に失敗しました';
      return false;
    }
    uiState.defaultProfileId = defaultId;
  }
  document.querySelector('#profile-message').textContent =
    '解析設定を保存しました。表示色は確認画面にすぐ反映されます（候補条件の変更は再解析が必要）。';
  await renderProfileSettings();
  // 確認画面を開いている場合は色を即時反映
  if (uiState.review.jobId) {
    const job = uiState.jobs.find((item) => item.id === uiState.review.jobId);
    const profileId = job?.profile_id || uiState.settingsProfileId || 'default';
    if (!job || profileId === (uiState.settingsProfileId || 'default')) {
      try {
        const profile = await window.soHighlight.getProfile(uiState.settingsProfileId || 'default');
        uiState.review.trackColors = {
          ...(job?.settings_snapshot?.track_colors || {}),
          ...(profile.track_colors || {}),
        };
        renderReviewView();
      } catch {
        // ignore
      }
    }
  }
  return true;
}

async function resetProfileSettings() {
  const confirmed = window.confirm('編集中のプロファイルを初期値に戻しますか？（トラック選択も含みます）');
  if (!confirmed) {
    return;
  }
  const message = document.querySelector('#profile-message');
  const result = await window.soHighlight.resetProfileDefaults(uiState.settingsProfileId || 'default');
  if (!result.ok) {
    message.textContent = result.message;
    return;
  }
  message.textContent = '初期値に戻しました。';
  await renderProfileSettings();
}

async function renderExportSettings() {
  const container = document.querySelector('#export-settings');
  const settings = await window.soHighlight.getExportSettings();
  const available = settings.available_gpu_encoders || [];
  const availableText = available.length > 0
    ? `検出: ${available.join(', ')}`
    : 'GPUエンコーダ未検出（CPUを使用）';
  container.innerHTML = `
    <label class="settings-field settings-field--wide">
      <span>出力フォルダ</span>
      <input type="text" data-export-field="output_dir" value="${escapeHtml(settings.output_dir || '')}" readonly>
    </label>
    <label class="settings-field">
      <span>映像エンコーダ</span>
      <select data-export-field="video_encoder">
        <option value="auto" ${settings.video_encoder === 'auto' ? 'selected' : ''}>自動（GPU優先）</option>
        <option value="libx264" ${settings.video_encoder === 'libx264' ? 'selected' : ''}>CPU (libx264)</option>
        <option value="h264_nvenc" ${settings.video_encoder === 'h264_nvenc' ? 'selected' : ''}>NVIDIA NVENC</option>
        <option value="h264_qsv" ${settings.video_encoder === 'h264_qsv' ? 'selected' : ''}>Intel QSV</option>
        <option value="h264_amf" ${settings.video_encoder === 'h264_amf' ? 'selected' : ''}>AMD AMF</option>
      </select>
    </label>
    <label class="settings-field settings-field--check">
      <span>GPU失敗時にCPUへフォールバック</span>
      <input type="checkbox" data-export-field="video_encoder_fallback" ${settings.video_encoder_fallback ? 'checked' : ''}>
    </label>
    <p class="notice settings-field--wide">${escapeHtml(availableText)}</p>
    <label class="settings-field">
      <span>音声出力方式</span>
      <select data-export-field="audio_export_mode">
        <option value="copy_all" ${settings.audio_export_mode === 'copy_all' ? 'selected' : ''}>全トラック copy</option>
        <option value="copy_selected" ${settings.audio_export_mode === 'copy_selected' ? 'selected' : ''}>選択トラック copy</option>
        <option value="mix_stereo" ${settings.audio_export_mode === 'mix_stereo' ? 'selected' : ''}>ステレオにミックス</option>
      </select>
    </label>
    <label class="settings-field settings-field--wide">
      <span>音声トラック番号（カンマ区切り・1始まり。選択/ミックス時）</span>
      <input
        type="text"
        data-export-field="audio_export_tracks"
        value="${escapeHtml((settings.audio_export_tracks || []).join(', '))}"
        placeholder="例: 2, 3"
      >
    </label>
    <label class="settings-field">
      <span>アスペクト比</span>
      <select data-export-field="aspect_ratio">
        <option value="source" ${settings.aspect_ratio === 'source' ? 'selected' : ''}>元のまま</option>
        <option value="16:9" ${settings.aspect_ratio === '16:9' ? 'selected' : ''}>16:9</option>
        <option value="9:16" ${settings.aspect_ratio === '9:16' ? 'selected' : ''}>9:16</option>
      </select>
    </label>
    <label class="settings-field">
      <span>クロップ位置</span>
      <select data-export-field="crop_mode">
        <option value="center" ${settings.crop_mode === 'center' ? 'selected' : ''}>中央</option>
        <option value="top" ${settings.crop_mode === 'top' ? 'selected' : ''}>上寄り</option>
        <option value="bottom" ${settings.crop_mode === 'bottom' ? 'selected' : ''}>下寄り</option>
      </select>
    </label>
    <label class="settings-field">
      <span>CPU品質 CRF（小さいほど高画質）</span>
      <input type="number" data-export-field="video_crf" value="${escapeHtml(settings.video_crf)}" min="0" max="51" step="1">
    </label>
    <label class="settings-field">
      <span>GPU品質 CQ（小さいほど高画質）</span>
      <input type="number" data-export-field="video_cq" value="${escapeHtml(settings.video_cq)}" min="0" max="51" step="1">
    </label>
    <label class="settings-field">
      <span>速度プリセット</span>
      <select data-export-field="video_preset">
        ${['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow']
          .map((preset) => `
            <option value="${preset}" ${settings.video_preset === preset ? 'selected' : ''}>${preset}</option>
          `).join('')}
      </select>
    </label>
    <label class="settings-field">
      <span>上書き方針</span>
      <select data-export-field="export_overwrite">
        <option value="rename" ${settings.export_overwrite === 'rename' ? 'selected' : ''}>別名で保存</option>
        <option value="overwrite" ${settings.export_overwrite === 'overwrite' ? 'selected' : ''}>上書き</option>
      </select>
    </label>
    <label class="settings-field settings-field--check">
      <span>SRTも出力する</span>
      <input type="checkbox" data-export-field="save_transcript_file" ${settings.save_transcript_file ? 'checked' : ''}>
    </label>
    <label class="settings-field">
      <span>Resolve FPS</span>
      <input type="number" data-export-field="resolve_fps" value="${escapeHtml(settings.resolve_fps ?? 60)}" min="1" max="240" step="0.01">
    </label>
    <p class="notice settings-field--wide">収録 FPS に合わせてください。マーカーに使います。</p>
    <label class="settings-field settings-field--check">
      <span>Resolve マーカー（EDL + CSV）</span>
      <input type="checkbox" data-export-field="export_resolve_markers" ${settings.export_resolve_markers !== false ? 'checked' : ''}>
    </label>
    <label class="settings-field settings-field--check">
      <span>フル尺 CSV も出力</span>
      <input type="checkbox" data-export-field="export_full_csv" ${settings.export_full_csv ? 'checked' : ''}>
    </label>
    <p class="notice settings-field--wide">話者別 SRT とマーカーは、確認画面のタイトルフォルダへ出します。</p>
  `;
}

function readExportForm() {
  const payload = {};
  document.querySelectorAll('[data-export-field]').forEach((input) => {
    const key = input.dataset.exportField;
    if (input.type === 'checkbox') {
      payload[key] = input.checked;
      return;
    }
    if (input.type === 'number') {
      payload[key] = Number(input.value);
      return;
    }
    payload[key] = input.value;
  });
  return payload;
}

async function saveExportSettings() {
  const message = document.querySelector('#export-message');
  const result = await window.soHighlight.updateExportSettings(readExportForm());
  if (!result.ok) {
    message.textContent = result.message;
    return false;
  }
  message.textContent = '出力設定を保存しました。';
  await renderExportSettings();
  return true;
}

async function renderIngestSettings() {
  const container = document.querySelector('#ingest-settings');
  const watch = await window.soHighlight.getWatchConfig();
  container.innerHTML = `
    <label class="settings-field settings-field--wide">
      <span>監視フォルダ</span>
      <input type="text" value="${escapeHtml(watch.folder || '未設定')}" readonly>
    </label>
    <label class="settings-field settings-field--wide">
      <span>対象拡張子（カンマ区切り）</span>
      <input type="text" data-ingest-field="extensions" value="${escapeHtml((watch.extensions || []).join(', '))}">
    </label>
    <label class="settings-field">
      <span>安定化ポーリング (秒)</span>
      <input type="number" data-ingest-field="file_ready_poll_sec" value="${escapeHtml(watch.file_ready_poll_sec)}" min="1" step="1">
    </label>
    <label class="settings-field">
      <span>安定化チェック回数</span>
      <input type="number" data-ingest-field="file_ready_stable_checks" value="${escapeHtml(watch.file_ready_stable_checks)}" min="1" step="1">
    </label>
    <label class="settings-field">
      <span>安定化タイムアウト (秒)</span>
      <input type="number" data-ingest-field="file_ready_timeout_sec" value="${escapeHtml(watch.file_ready_timeout_sec)}" min="1" step="1">
    </label>
    <label class="settings-field settings-field--check">
      <span>起動時に既存ファイルも取り込む</span>
      <input type="checkbox" data-ingest-field="ingest_existing_on_startup" ${watch.ingest_existing_on_startup ? 'checked' : ''}>
    </label>
  `;
}

function readIngestForm() {
  const payload = {};
  document.querySelectorAll('[data-ingest-field]').forEach((input) => {
    const key = input.dataset.ingestField;
    if (input.type === 'checkbox') {
      payload[key] = input.checked;
      return;
    }
    if (input.type === 'number') {
      payload[key] = Number(input.value);
      return;
    }
    payload[key] = input.value;
  });
  return payload;
}

async function saveIngestSettings() {
  const message = document.querySelector('#ingest-message');
  const result = await window.soHighlight.updateWatchConfig(readIngestForm());
  if (!result.ok) {
    message.textContent = result.message;
    return false;
  }
  message.textContent = '取り込み設定を保存しました。';
  await renderIngestSettings();
  await renderWatchConfig();
  return true;
}

function asrEngineKind(modelId) {
  const id = String(modelId || '').trim().toLowerCase();
  if (id.startsWith('haas-ja') || id.startsWith('third-intelligence/haas-ja')) {
    return 'haas';
  }
  return 'whisper';
}

function applyAsrEngineVisibility(engine) {
  const kind = engine || uiState.asrEngine || 'whisper';
  uiState.asrEngine = kind;
  document.querySelectorAll('[data-asr-engines]').forEach((element) => {
    const allowed = String(element.dataset.asrEngines || '')
      .split(/\s+/)
      .filter(Boolean);
    element.hidden = allowed.length > 0 && !allowed.includes(kind);
  });
}

async function renderWhisperSettings() {
  const container = document.querySelector('#whisper-settings');
  const whisper = await window.soHighlight.getWhisperSettings();
  const vadOn = whisper.vad_filter !== false;
  const vadThreshold = whisper.vad_threshold == null ? 0.5 : whisper.vad_threshold;
  const wordTimestamps = whisper.word_timestamps !== false;
  const halluSilence = whisper.hallucination_silence_threshold == null
    ? 2.0
    : whisper.hallucination_silence_threshold;
  const initialPrompt = whisper.initial_prompt == null
    ? 'ゲーム実況の会話です。感嘆詞：あ、えっ、やばい、マジ、うそ。表記統一：笑、草。'
    : whisper.initial_prompt;
  const models = whisper.models || [
    { id: 'large-v3-turbo', label: 'Large v3 Turbo（推奨・GPU向け）', recommended: true },
    { id: 'large-v3', label: 'Large v3（最高精度・重い）' },
    { id: 'base', label: 'Base（軽量・CPU向け）' },
    { id: 'tiny', label: 'Tiny（動作確認）' },
    { id: 'haas-ja-v1.5', label: 'Haas-ja-v1.5（Focus/語彙）', experimental: true },
  ];
  const currentModel = whisper.model || 'base';
  const haasVocabText = whisper.haas_vocabulary_text != null
    ? whisper.haas_vocabulary_text
    : '';
  const haasMode = whisper.haas_mode || '';
  const modelOptions = models.map((model) => `
    <option
      value="${escapeHtml(model.id)}"
      ${currentModel === model.id ? 'selected' : ''}
      ${model.disabled ? 'disabled' : ''}
    >
      ${escapeHtml(model.label || model.id)}${model.disabled ? '（選択不可）' : ''}
    </option>
  `).join('');
  const legacyOption = whisper.legacy_model
    ? `<option value="${escapeHtml(whisper.legacy_model)}" selected>${escapeHtml(whisper.legacy_model)}（レガシー）</option>`
    : '';
  const installed = whisper.installed_models || [];
  const installedHtml = installed.length === 0
    ? '<p class="notice settings-field--wide">導入済みモデルはまだありません。</p>'
    : `<div class="settings-field--wide installed-models">${installed.map((item) => `
        <div class="installed-model-row">
          <span>${escapeHtml(item.id)}${item.retired ? '（削除のみ）' : ''}${item.ready ? '' : '（未完了）'}${item.id === currentModel ? ' · 選択中' : ''}</span>
          <button
            type="button"
            class="btn btn--ghost btn--icon-only"
            data-delete-model="${escapeHtml(item.id)}"
            ${item.id === currentModel ? 'disabled' : ''}
            title="削除"
            aria-label="${escapeHtml(item.id)} を削除"
          >${window.soIcons.html('trash')}</button>
        </div>
      `).join('')}</div>`;
  const cudaWarning = !whisper.cuda_ok
    ? `<br><strong>注意:</strong> Windows では CUDA 利用に <code>cublas64_12.dll</code> が PATH に必要です。無い場合は CPU になります。`
    : '';
  container.innerHTML = `
    <label class="settings-field">
      <span>モデル</span>
      <select data-whisper-field="model">
        ${legacyOption}
        ${modelOptions}
      </select>
    </label>
    <label class="settings-field">
      <span>デバイス</span>
      <select data-whisper-field="device">
        <option value="auto" ${!whisper.device || whisper.device === 'auto' ? 'selected' : ''}>自動（CUDA優先）</option>
        <option value="cuda" ${whisper.device === 'cuda' ? 'selected' : ''}>CUDA</option>
        <option value="cpu" ${whisper.device === 'cpu' ? 'selected' : ''}>CPU</option>
      </select>
    </label>
    <label class="settings-field" data-asr-engines="whisper">
      <span>compute_type</span>
      <select data-whisper-field="compute_type">
        <option value="auto" ${!whisper.compute_type || whisper.compute_type === 'auto' ? 'selected' : ''}>自動</option>
        <option value="float16" ${whisper.compute_type === 'float16' ? 'selected' : ''}>float16</option>
        <option value="int8" ${whisper.compute_type === 'int8' ? 'selected' : ''}>int8</option>
      </select>
    </label>
    <label class="settings-field" data-asr-engines="whisper">
      <span>言語</span>
      <input type="text" data-whisper-field="language" value="${escapeHtml(whisper.language || 'ja')}">
    </label>
    <label class="settings-field" data-asr-engines="whisper">
      <span>VAD（無音・ノイズ抑制）</span>
      <input type="checkbox" data-whisper-field="vad_filter" ${vadOn ? 'checked' : ''}>
    </label>
    <label class="settings-field" data-asr-engines="whisper">
      <span>VAD閾値 (0〜1)</span>
      <input type="number" data-whisper-field="vad_threshold" min="0" max="1" step="0.05" value="${escapeHtml(vadThreshold)}">
    </label>
    <label class="settings-field" data-asr-engines="whisper">
      <span>単語タイムスタンプ（字幕の時刻精度）</span>
      <input type="checkbox" data-whisper-field="word_timestamps" ${wordTimestamps ? 'checked' : ''}>
    </label>
    <label class="settings-field" data-asr-engines="whisper">
      <span>幻覚抑制・無音秒 (0で無効)</span>
      <input type="number" data-whisper-field="hallucination_silence_threshold" min="0" max="30" step="0.5" value="${escapeHtml(halluSilence)}">
    </label>
    <label class="settings-field settings-field--wide" data-asr-engines="whisper">
      <span>共通初期プロンプト（空欄で無効）</span>
      <textarea data-whisper-field="initial_prompt" rows="3" maxlength="500">${escapeHtml(initialPrompt)}</textarea>
    </label>
    <label class="settings-field" data-asr-engines="haas">
      <span>書き方モード</span>
      <select data-whisper-field="haas_mode">
        <option value="" ${!haasMode ? 'selected' : ''}>既定</option>
        <option value="verbatim" ${haasMode === 'verbatim' ? 'selected' : ''}>verbatim（忠実）</option>
        <option value="intended" ${haasMode === 'intended' ? 'selected' : ''}>intended（意図）</option>
      </select>
    </label>
    <label class="settings-field settings-field--wide" data-asr-engines="haas">
      <span>カスタム語彙（1行1語・表記=読み1,読み2）</span>
      <textarea data-whisper-field="haas_vocabulary" rows="4" maxlength="4000">${escapeHtml(haasVocabText)}</textarea>
    </label>
    <p class="notice settings-field--wide" data-asr-engines="haas">声の登録は解析タブの各トラックで行います。</p>
    <p class="notice settings-field--wide">
      導入状態: ${whisper.model_ready
    ? '導入済み'
    : `未導入${whisper.model_detail ? `（${escapeHtml(whisper.model_detail)}）` : ''}`}
      <br>
      GPU: ${whisper.cuda_ok ? escapeHtml(whisper.cuda_detail || '利用可') : escapeHtml(whisper.cuda_detail || '利用不可（CPU）')}
      <span data-asr-engines="whisper">${cudaWarning}</span>
    </p>
    <div class="settings-field settings-field--wide whisper-model-actions">
      <button type="button" class="btn btn--primary" id="install-whisper-model">選択モデルを導入</button>
      <span class="notice" ${whisper.model_ready ? 'hidden' : ''}>未導入のモデルはネット経由で取得します。</span>
    </div>
    <p class="settings-field--wide settings-list-label">導入済みモデル</p>
    ${installedHtml}
  `;
  applyAsrEngineVisibility(asrEngineKind(currentModel));
  container.querySelector('[data-whisper-field="model"]')?.addEventListener('change', (event) => {
    applyAsrEngineVisibility(asrEngineKind(event.target.value));
  });
  container.querySelector('#install-whisper-model')?.addEventListener('click', () => {
    installSelectedWhisperModel();
  });
  container.querySelectorAll('[data-delete-model]').forEach((button) => {
    button.addEventListener('click', async () => {
      const model = button.dataset.deleteModel;
      const confirmed = window.confirm(`モデル「${model}」をディスクから削除しますか？`);
      if (!confirmed) return;
      const result = await window.soHighlight.deleteWhisperModel({ model });
      if (!result.ok) {
        document.querySelector('#profile-message').textContent = result.message;
        return;
      }
      document.querySelector('#profile-message').textContent = `${model} を削除しました。`;
      await renderWhisperSettings();
      await renderSidebarStatus();
    });
  });
}

async function installSelectedWhisperModel() {
  const message = document.querySelector('#profile-message');
  const button = document.querySelector('#install-whisper-model');
  const form = readWhisperForm();
  const model = String(form.model || '').trim() || 'base';
  const selectedMeta = (await window.soHighlight.getWhisperSettings())?.models
    ?.find((item) => item.id === model);
  if (selectedMeta?.disabled) {
    message.textContent = selectedMeta.disabledReason
      || 'このモデルは現在導入できません。';
    return;
  }
  if (button) {
    button.disabled = true;
  }
  message.textContent = `「${model}」を導入しています（初回や実験モデルは時間がかかることがあります）…`;
  try {
    const saved = await window.soHighlight.updateWhisperSettings(form);
    if (!saved?.ok) {
      message.textContent = saved?.message || '設定の保存に失敗しました';
      return;
    }
    const result = await window.soHighlight.installWhisper();
    if (!result?.ok) {
      message.textContent = result?.message || 'モデル導入に失敗しました';
      await renderWhisperSettings();
      await renderSidebarStatus();
      return;
    }
    message.textContent = `「${model}」の導入が完了しました。`;
    await renderWhisperSettings();
    await renderSidebarStatus();
  } catch (error) {
    message.textContent = error.message || 'モデル導入に失敗しました';
    await renderWhisperSettings();
    await renderSidebarStatus();
  } finally {
    const nextButton = document.querySelector('#install-whisper-model');
    if (nextButton) {
      nextButton.disabled = false;
    }
  }
}

function readWhisperForm() {
  const payload = {};
  document.querySelectorAll('[data-whisper-field]').forEach((input) => {
    const key = input.dataset.whisperField;
    if (input.type === 'checkbox') {
      payload[key] = input.checked;
      return;
    }
    payload[key] = input.value;
  });
  return payload;
}

async function renderUiSettings() {
  const container = document.querySelector('#ui-settings');
  if (!container) return;
  const ui = await window.soHighlight.getUiSettings();
  uiState.showRuntimeMonitor = ui.show_runtime_monitor !== false;
  container.innerHTML = `
    <label class="settings-field">
      <span>サイドバーに処理モニタを表示</span>
      <input type="checkbox" data-ui-field="show_runtime_monitor" ${uiState.showRuntimeMonitor ? 'checked' : ''}>
    </label>
    <p class="notice settings-field--wide">解析・書き出し中のモデルとエンコーダを左下に出します。</p>
    <div class="settings-field settings-field--wide" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
      <button type="button" class="btn" id="open-diagnostics-logs">診断ログフォルダを開く</button>
      <button type="button" class="btn" id="copy-latest-diagnostics-log">最新の診断ログをコピー</button>
    </div>
    <p class="notice settings-field--wide">不具合時は最新の診断ログをコピーして共有できます。</p>
  `;
  container.querySelector('#open-diagnostics-logs')?.addEventListener('click', async () => {
    const result = await window.soHighlight.openDiagnosticsLogsFolder();
    document.querySelector('#profile-message').textContent = result.ok
      ? 'ログフォルダを開きました。'
      : (result.message || 'フォルダを開けませんでした');
  });
  container.querySelector('#copy-latest-diagnostics-log')?.addEventListener('click', async () => {
    const result = await window.soHighlight.readLatestDiagnosticsLog();
    const message = document.querySelector('#profile-message');
    if (!result.ok) {
      message.textContent = result.message || 'ログがありません';
      return;
    }
    try {
      await navigator.clipboard.writeText(result.text);
      message.textContent = `最新ログをコピーしました（${result.name}）。`;
    } catch (error) {
      message.textContent = error.message || 'クリップボードへのコピーに失敗しました';
    }
  });
  syncRuntimeMonitor(uiState.jobs);
}

function readUiForm() {
  const payload = {};
  document.querySelectorAll('[data-ui-field]').forEach((input) => {
    payload[input.dataset.uiField] = input.type === 'checkbox' ? input.checked : input.value;
  });
  return payload;
}

async function saveUiSettings() {
  const result = await window.soHighlight.updateUiSettings(readUiForm());
  if (!result.ok) {
    document.querySelector('#profile-message').textContent = result.message;
    return false;
  }
  uiState.showRuntimeMonitor = result.ui?.show_runtime_monitor !== false;
  syncRuntimeMonitor(uiState.jobs);
  return true;
}

function formatWhisperMonitor(job) {
  if (!job) return '—';
  const model = job.whisper?.model || job.settings_snapshot?.whisper?.model || '—';
  const device = job.whisper?.device;
  if (device && device !== 'auto') {
    const deviceLabel = job.whisper?.device_fallback
      ? `${String(device).toUpperCase()}←FB`
      : String(device).toUpperCase();
    const ctype = job.whisper?.compute_type ? `/${job.whisper.compute_type}` : '';
    return `${model} · ${deviceLabel}${ctype}`;
  }
  if (job.status === 'analyzing' || job.status === 'transcribing' || job.status === 'inspecting') {
    return `${model} · 読込中…`;
  }
  return String(model);
}

function whisperMonitorTitle(job) {
  if (!job?.whisper) return '';
  const parts = [];
  if (job.whisper.cuda_runtime) parts.push(job.whisper.cuda_runtime);
  if (job.whisper.device_fallback_reason) parts.push(job.whisper.device_fallback_reason);
  if (job.whisper.device_fallback) parts.push('CUDA 不完全のため CPU にフォールバックした可能性があります');
  return parts.join(' / ');
}

function formatEncodeMonitor(job) {
  if (!job) return '—';
  if (job.export_runtime?.encoder) {
    return job.export_runtime.encoder;
  }
  if (job.status === 'exporting') {
    return job.export_runtime?.preferred || '書き出し中…';
  }
  const last = (job.outputs || []).map((item) => item.encoder).filter(Boolean).at(-1);
  return last || '—';
}

function syncRuntimeMonitor(jobs = uiState.jobs) {
  const panel = document.querySelector('#runtime-monitor');
  const whisperEl = document.querySelector('#runtime-whisper');
  const encodeEl = document.querySelector('#runtime-encode');
  if (!panel || !whisperEl || !encodeEl) return;

  if (!uiState.showRuntimeMonitor) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;

  const activeAnalyze = (jobs || []).find((job) => (
    job.status === 'analyzing' || job.status === 'transcribing' || job.status === 'inspecting'
  ));
  const activeExport = (jobs || []).find((job) => job.status === 'exporting');
  const recent = (jobs || []).find((job) => job.whisper?.device || job.export_runtime?.encoder);

  const whisperJob = activeAnalyze || recent;
  whisperEl.textContent = formatWhisperMonitor(whisperJob);
  whisperEl.title = whisperMonitorTitle(whisperJob);
  encodeEl.textContent = formatEncodeMonitor(activeExport || recent);
}

async function saveWhisperSettings() {
  const message = document.querySelector('#profile-message');
  const result = await window.soHighlight.updateWhisperSettings(readWhisperForm());
  if (!result.ok) {
    message.textContent = result.message;
    return false;
  }
  await renderWhisperSettings();
  await renderProfileSettings();
  await renderSidebarStatus();
  return true;
}

async function renderHighlightDescriptionSettings() {
  const container = document.querySelector('#highlight-description-settings');
  const settings = await window.soHighlight.getHighlightDescriptionSettings();
  container.innerHTML = `
    <label class="settings-field settings-field--wide">
      <span>説明文の形式</span>
      <select data-highlight-field="format">
        <option value="synopsis" ${settings.format === 'synopsis' ? 'selected' : ''}>あらすじ（先頭＋省略）</option>
        <option value="stub_joined" ${settings.format === 'stub_joined' ? 'selected' : ''}>結合（空白区切り）</option>
        <option value="first_utterance" ${settings.format === 'first_utterance' ? 'selected' : ''}>先頭発話のみ</option>
        <option value="labeled_lines" ${settings.format === 'labeled_lines' ? 'selected' : ''}>ラベル付き行</option>
      </select>
    </label>
    <label class="settings-field">
      <span>最大文字数（省略）</span>
      <input type="number" data-highlight-field="max_chars" value="${escapeHtml(settings.max_chars)}" min="12" max="200" step="1">
    </label>
    <label class="settings-field settings-field--check">
      <span>先頭に候補IDを付ける（例: c01: …）</span>
      <input type="checkbox" data-highlight-field="id_prefix" ${settings.id_prefix ? 'checked' : ''}>
    </label>
  `;
}

function readHighlightDescriptionForm() {
  const payload = {};
  document.querySelectorAll('[data-highlight-field]').forEach((input) => {
    const key = input.dataset.highlightField;
    payload[key] = input.type === 'checkbox' ? input.checked : input.value;
  });
  return payload;
}

async function saveHighlightDescriptionSettings() {
  const message = document.querySelector('#profile-message');
  const result = await window.soHighlight.updateHighlightDescriptionSettings(
    readHighlightDescriptionForm(),
  );
  if (!result.ok) {
    message.textContent = result.message;
    return false;
  }
  await renderHighlightDescriptionSettings();
  return true;
}

async function saveAllSettings() {
  const okProfile = await saveProfileSettings();
  const okExport = await saveExportSettings();
  const okIngest = await saveIngestSettings();
  const okWhisper = await saveWhisperSettings();
  const okHighlight = await saveHighlightDescriptionSettings();
  const okUi = await saveUiSettings();
  if (okProfile && okExport && okIngest && okWhisper && okHighlight && okUi) {
    document.querySelector('#profile-message').textContent = '設定を保存しました。';
  }
}

async function renderSidebarStatus() {
  try {
    const status = await window.soHighlight.getSystemStatus();
    const versionEl = document.querySelector('#sidebar-version');
    if (versionEl && status.appVersion) {
      versionEl.textContent = `v${status.appVersion}`;
    }
    const ffmpegDot = document.querySelector('.dot[data-key="ffmpeg"]');
    const whisperDot = document.querySelector('.dot[data-key="whisper"]');
    const sidecarDot = document.querySelector('.dot[data-key="sidecar"]');
    const pythonLabel = document.querySelector('#sidebar-python-label');

    ffmpegDot.dataset.state = status.ffmpeg.exists ? 'ok' : 'warn';
    whisperDot.dataset.state = status.runtime?.whisper_model_ok ? 'ok' : 'warn';
    sidecarDot.dataset.state = status.sidecar.ok ? 'ok' : 'warn';
    pythonLabel.textContent = status.sidecar.ok
      ? (status.sidecar.version || 'OK')
      : 'NG';
  } catch (error) {
    document.querySelector('#sidebar-python-label').textContent = '取得失敗';
  }
}

async function renderWatchConfig() {
  const watch = await window.soHighlight.getWatchConfig();
  const enabled = document.querySelector('#watch-enabled');
  const summary = document.querySelector('#watch-summary');
  enabled.checked = Boolean(watch.enabled);
  summary.textContent = watch.folder
    ? `監視: ${watch.enabled ? 'オン' : 'オフ'} / ${watch.folder}（直下・${watch.ingest_existing_on_startup ? '既存も含む' : '新規のみ'}）`
    : '監視: フォルダ未設定';
}

function setMessage(text, { tone = 'muted' } = {}) {
  // 確認画面ではホーム側の案内が隠れるので、両方へ同じ文言を出す
  for (const selector of ['#action-message', '#review-action-message']) {
    const el = document.querySelector(selector);
    if (!el) {
      continue;
    }
    el.textContent = text || '';
    el.hidden = !text;
    el.dataset.tone = text ? tone : '';
  }
}

function setWizardMessage(text) {
  document.querySelector('#wizard-message').textContent = text || '';
}

const wizardState = {
  step: 0,
  setup: null,
  runtime: null,
  watch: null,
  exportDir: null,
  selectedModel: 'base',
  busy: false,
};

const WIZARD_TITLES = [
  'ようこそ',
  'ランタイム確認',
  'モデル導入',
  'フォルダ設定',
  '解析トラック（任意）',
  '完了',
];

const WIZARD_MODELS = [
  { id: 'base', title: 'Base', desc: '軽量。初回導入向け。', recommended: true },
  { id: 'large-v3-turbo', title: 'Large v3 Turbo', desc: '高精度・GPU向け。容量大。' },
  { id: 'tiny', title: 'Tiny', desc: '動作確認向け。' },
  {
    id: 'haas-ja-v1.5',
    title: 'Haas-ja-v1.5 ONNX',
    desc: '専用 venv（要 Python 3.11/3.12 推奨）。Focus/語彙。初回重い。',
  },
];

function renderWizardDots() {
  const dots = document.querySelector('#wizard-dots');
  dots.innerHTML = WIZARD_TITLES.map((_, index) => (
    `<span class="${index === wizardState.step ? 'is-active' : ''}"></span>`
  )).join('');
}

function renderWizardBody() {
  const body = document.querySelector('#wizard-body');
  body.className = 'wizard__body';
  document.querySelector('#wizard-step-label').textContent =
    `ステップ ${wizardState.step + 1} / ${WIZARD_TITLES.length}: ${WIZARD_TITLES[wizardState.step]}`;
  document.querySelector('#wizard-title').textContent =
    wizardState.step === 0 ? 'SO Highlight' : WIZARD_TITLES[wizardState.step];
  renderWizardDots();

  const runtime = wizardState.runtime || {};
  if (wizardState.step === 0) {
    body.innerHTML = `
      <p>配信録画からハイライト候補を自動抽出するデスクトップアプリです。</p>
      <p><strong>元の録画ファイルは変更・削除しません。</strong>成果物だけを別フォルダへ書き出します。</p>
    `;
    return;
  }

  if (wizardState.step === 1) {
    body.innerHTML = `
      <p>同梱（または PATH）の FFmpeg / Python サイドカーを確認します。</p>
      <ul class="wizard__checklist">
        <li><span>FFmpeg</span><span data-ok="${runtime.ffmpeg_ok}">${runtime.ffmpeg_ok ? 'OK' : 'NG'}</span></li>
        <li><span>FFprobe</span><span data-ok="${runtime.ffprobe_ok}">${runtime.ffprobe_ok ? 'OK' : 'NG'}</span></li>
        <li><span>Python</span><span data-ok="${runtime.python_ok}">${runtime.python_ok ? 'OK' : 'NG'}</span></li>
        <li><span>faster-whisper</span><span data-ok="${runtime.faster_whisper_ok}">${runtime.faster_whisper_ok ? 'OK' : 'NG'}</span></li>
        <li><span>Python サイドカー</span><span data-ok="${runtime.sidecar_ok}">${runtime.sidecar_ok ? 'OK' : 'NG'}</span></li>
      </ul>
      <p class="notice">${escapeHtml(runtime.python_detail || 'Python の状態を確認できませんでした')}</p>
      ${runtime.python_path ? `<p class="notice">使用中: <code>${escapeHtml(runtime.python_path)}</code></p>` : ''}
      ${runtime.faster_whisper_ok
        ? ''
        : `<p class="notice">文字起こしには <code>faster-whisper</code> が必要です。次を実行してください。<br>
          <code>python -m pip install faster-whisper</code><br>
          別の Python を使う場合は環境変数 <code>SO_HIGHLIGHT_PYTHON</code> に exe のフルパスを設定し、アプリを再起動してください。</p>`}
      ${runtime.ffmpeg_ok && runtime.sidecar_ok
        ? ''
        : '<p class="notice">FFmpeg / サイドカーが NG のときはアプリ再インストールを試してください。</p>'}
    `;
    return;
  }

  if (wizardState.step === 2) {
    const selectedIsHaas = String(wizardState.selectedModel || '').startsWith('haas-ja');
    body.innerHTML = `
      <p>文字起こしモデルを選び、導入します（日本語 <code>ja</code>）。あとから設定でも変更・追加導入できます。</p>
      <div class="wizard__model-cards">
        ${WIZARD_MODELS.map((model) => `
          <button
            type="button"
            class="wizard__model-card ${wizardState.selectedModel === model.id ? 'is-selected' : ''}"
            data-wizard-model="${model.id}"
          >
            <strong>
              ${escapeHtml(model.title)}
              ${model.recommended ? '<span class="status-badge">推奨</span>' : ''}
            </strong>
            <span class="notice">${escapeHtml(model.desc)}</span>
          </button>
        `).join('')}
      </div>
      <p>状態: ${runtime.whisper_model_ok ? '導入済み' : '未導入'}</p>
      <p class="notice">${selectedIsHaas
    ? 'Haas は専用 venv に入れます。Python 3.11/3.12 があると確実です。無い場合は検出できた 3.11+ で試します。要ネット・初回は重いです。'
    : 'Whisper 導入時、必要なら依存を自動で pip 取得します（要ネット）。失敗時は手動で <code>python -m pip install faster-whisper</code> 等を実行してください。'}</p>
      <button id="wizard-install-model" type="button" class="btn btn--primary">選択モデルを導入</button>
    `;
    body.querySelectorAll('[data-wizard-model]').forEach((button) => {
      button.addEventListener('click', async () => {
        wizardState.selectedModel = button.dataset.wizardModel;
        await window.soHighlight.updateWhisperSettings({ model: wizardState.selectedModel });
        await refreshWizardState();
        renderWizardBody();
        updateWizardButtons();
      });
    });
    document.querySelector('#wizard-install-model').addEventListener('click', async () => {
      const modelId = wizardState.selectedModel;
      const haas = String(modelId || '').startsWith('haas-ja');
      setWizardMessage(
        haas
          ? 'Haas ONNX を導入しています（専用 venv・リポジトリ・重み取得。数分かかることがあります）…'
          : 'モデルを導入しています（初回は依存取得に時間がかかることがあります）…',
      );
      wizardState.busy = true;
      updateWizardButtons();
      try {
        await window.soHighlight.updateWhisperSettings({ model: modelId });
        const result = await window.soHighlight.installWhisper();
        await refreshWizardState();
        if (!result?.ok) {
          setWizardMessage(result?.message || 'モデル導入に失敗しました');
          return;
        }
        setWizardMessage('モデルの導入が完了しました');
      } catch (error) {
        setWizardMessage(error.message || 'モデル導入に失敗しました');
      } finally {
        wizardState.busy = false;
        renderWizardBody();
        updateWizardButtons();
      }
    });
    return;
  }

  if (wizardState.step === 3) {
    body.innerHTML = `
      <p>監視フォルダは任意です（未設定なら手動取り込みのみ）。出力フォルダは必須です。</p>
      <p>監視: ${escapeHtml(wizardState.watch?.folder || '未設定')}</p>
      <p>出力: ${escapeHtml(wizardState.exportDir || '未設定')}</p>
      <div class="actions">
        <button id="wizard-watch-folder" type="button" class="btn btn--ghost">監視フォルダを選択</button>
        <button id="wizard-output-folder" type="button" class="btn btn--primary">出力フォルダを選択</button>
      </div>
    `;
    document.querySelector('#wizard-watch-folder').addEventListener('click', async () => {
      const result = await window.soHighlight.chooseWatchFolder();
      if (!result.canceled) {
        wizardState.watch = result.watch;
        renderWizardBody();
        setWizardMessage('監視フォルダを更新しました');
      }
    });
    document.querySelector('#wizard-output-folder').addEventListener('click', async () => {
      const result = await window.soHighlight.chooseOutputFolder();
      if (!result.canceled) {
        wizardState.exportDir = result.output_dir;
        renderWizardBody();
        setWizardMessage('出力フォルダを更新しました');
      }
    });
    return;
  }

  if (wizardState.step === 4) {
    body.innerHTML = `
      <p>既定プロファイルはマイク1・マイク2（トラック 2 と 3）です。</p>
      <p>サンプル MKV からのトラック確認は後からジョブ詳細で行えます。ここではスキップして構いません。</p>
    `;
    return;
  }

  body.innerHTML = `
    <p>セットアップを完了するとホーム画面へ進みます。</p>
    <p>元録画は変更せず、採用した候補だけを出力フォルダへ書き出します。</p>
  `;
}

function updateWizardButtons() {
  const back = document.querySelector('#wizard-back');
  const next = document.querySelector('#wizard-next');
  back.disabled = wizardState.step === 0 || wizardState.busy;
  next.disabled = wizardState.busy;

  if (wizardState.step === WIZARD_TITLES.length - 1) {
    next.textContent = '完了してホームへ';
  } else {
    next.textContent = '次へ';
  }
}

async function refreshWizardState() {
  const state = await window.soHighlight.getSetupState();
  wizardState.setup = state.setup;
  wizardState.runtime = state.runtime;
  wizardState.watch = state.watch;
  wizardState.exportDir = state.export?.output_dir || null;
  const whisper = await window.soHighlight.getWhisperSettings();
  wizardState.selectedModel = whisper.model || 'base';
  return state;
}

function canAdvanceWizard() {
  const runtime = wizardState.runtime || {};
  if (wizardState.step === 1) {
    return Boolean(runtime.ffmpeg_ok && runtime.sidecar_ok);
  }
  if (wizardState.step === 2) {
    return Boolean(runtime.whisper_model_ok);
  }
  if (wizardState.step === 3) {
    return Boolean(wizardState.exportDir);
  }
  return true;
}

async function showWizard() {
  document.querySelector('#setup-wizard').hidden = false;
  document.querySelector('#app-shell').hidden = true;
  wizardState.step = 0;
  await refreshWizardState();
  renderWizardBody();
  updateWizardButtons();
  setWizardMessage('');
}

async function hideWizardAndShowHome() {
  document.querySelector('#setup-wizard').hidden = true;
  document.querySelector('#app-shell').hidden = false;
  setView('home');
  await renderSidebarStatus();
  await renderWatchConfig();
  await renderIngestSettings();
  await renderProfileSettings();
  await renderUiSettings();
  await renderWhisperSettings();
  await renderHighlightDescriptionSettings();
  await renderExportSettings();
  applyJobs(await window.soHighlight.listJobs());
}

function bindWizard() {
  document.querySelector('#wizard-back').addEventListener('click', () => {
    if (wizardState.step > 0) {
      wizardState.step -= 1;
      setWizardMessage('');
      renderWizardBody();
      updateWizardButtons();
    }
  });

  document.querySelector('#wizard-next').addEventListener('click', async () => {
    if (!canAdvanceWizard()) {
      if (wizardState.step === 1) {
        setWizardMessage('FFmpeg とサイドカーが利用可能になるまで進めません');
      } else if (wizardState.step === 2) {
        setWizardMessage('先にモデルを導入してください');
      } else if (wizardState.step === 3) {
        setWizardMessage('出力フォルダを設定してください');
      }
      return;
    }

    if (wizardState.step < WIZARD_TITLES.length - 1) {
      wizardState.step += 1;
      setWizardMessage('');
      renderWizardBody();
      updateWizardButtons();
      return;
    }

    wizardState.busy = true;
    updateWizardButtons();
    const result = await window.soHighlight.completeSetup();
    wizardState.busy = false;
    if (!result.ok) {
      setWizardMessage(result.message || 'セットアップを完了できません');
      wizardState.runtime = result.runtime || wizardState.runtime;
      updateWizardButtons();
      return;
    }
    await hideWizardAndShowHome();
    setMessage('初回セットアップが完了しました');
  });
}

async function addFilesFlow() {
  const result = await window.soHighlight.addFiles();
  if (result.blocked) {
    setMessage(result.message, { tone: 'warn' });
    return;
  }
  if (result.canceled) {
    return;
  }
  applyJobs(result.jobs);
  if (result.errors?.length) {
    setMessage(result.errors.map((item) => item.message).join(' / '), { tone: 'error' });
    return;
  }
  const summary = window.soHighlight.summarizeAddFilesResult(result.created || []);
  setMessage(summary.text, { tone: summary.tone });
}

async function bootstrapUi() {
  bindWizard();

  document.querySelectorAll('.nav-item[data-view]').forEach((button) => {
    button.addEventListener('click', async () => {
      const ok = await leaveReviewIfNeeded();
      if (!ok) return;
      setView(button.dataset.view);
    });
  });

  document.querySelectorAll('[data-settings-nav]').forEach((button) => {
    button.addEventListener('click', async () => {
      const ok = await leaveReviewIfNeeded();
      if (!ok) return;
      setView('settings');
      setSettingsTab(button.dataset.settingsNav);
    });
  });

  document.querySelectorAll('.settings-tab[data-settings-tab]').forEach((button) => {
    button.addEventListener('click', () => {
      setSettingsTab(button.dataset.settingsTab);
    });
  });

  document.querySelector('#nav-new-job').addEventListener('click', async () => {
    if (uiState.currentView === 'review') {
      await leaveReviewToHome();
    } else {
      setView('home');
    }
    addFilesFlow();
  });

  document.querySelector('#review-back').addEventListener('click', async () => {
    await leaveReviewToHome();
  });

  document.querySelectorAll('[data-candidate-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      uiState.review.candidateFilter = button.dataset.candidateFilter || 'all';
      renderReviewView();
    });
  });

  document.querySelector('#review-save-draft')?.addEventListener('click', async () => {
    if (!uiState.review.jobId) return;
    if (!uiState.review.dirty) {
      setMessage('保存する変更はありません');
      return;
    }
    const result = await commitReviewDraft();
    if (!result.ok) {
      setMessage(result.message || '保存に失敗しました');
      return;
    }
    setMessage('下書きを保存しました');
    renderReviewView();
  });

  window.addEventListener('beforeunload', (event) => {
    if (window.soHighlight.shouldWarnBeforeUnload({
      currentView: uiState.currentView,
      dirty: uiState.review.dirty,
    })) {
      event.preventDefault();
      event.returnValue = '';
    }
  });

  document.querySelector('#review-reanalyze').addEventListener('click', async () => {
    if (!uiState.review.jobId) return;
    if (uiState.review.dirty) {
      const ok = window.confirm('未保存の変更があります。破棄して再解析しますか？');
      if (!ok) return;
      uiState.review.dirty = false;
    }
    const result = await window.soHighlight.reanalyzeJob(uiState.review.jobId);
    applyJobs(result.jobs);
    setMessage(`再解析を開始: ${uiState.review.jobId}`);
  });

  document.querySelector('#review-export').addEventListener('click', async () => {
    if (!uiState.review.jobId) return;
    const title = await ensureReviewExportTitle();
    if (!title) return;
    const saved = await commitReviewDraft();
    if (!saved.ok) {
      setMessage(saved.message || '保存に失敗しました');
      return;
    }
    const result = await window.soHighlight.exportJob(uiState.review.jobId);
    applyJobs(result.jobs);
    setMessage(result.ok ? `書き出しを開始しました（${title}/）` : result.message);
  });

  document.querySelector('#review-transcribe-full').addEventListener('click', async () => {
    if (!uiState.review.jobId) return;
    const title = await ensureReviewExportTitle();
    if (!title) return;
    const result = await window.soHighlight.transcribeFull(uiState.review.jobId);
    applyJobs(result.jobs || []);
    if (!result.ok) {
      setMessage(result.message || 'フル尺字幕の開始に失敗しました');
      return;
    }
    setMessage(result.already
      ? 'フル尺文字起こしはすでに実行中です'
      : `フル尺文字起こしを開始しました（${title}/）`);
  });

  document.querySelector('#review-export-title')?.addEventListener('change', async () => {
    if (!uiState.review.jobId) return;
    await ensureReviewExportTitle();
  });

  document.querySelector('#review-cancel-full').addEventListener('click', async () => {
    if (!uiState.review.jobId) return;
    const result = await window.soHighlight.cancelJob(uiState.review.jobId);
    applyJobs(result.jobs || []);
    setMessage(result.ok ? 'フル尺文字起こしをキャンセルしました' : 'キャンセルに失敗しました');
  });

  document.querySelector('#review-play').addEventListener('click', () => {
    const video = document.querySelector('#review-video');
    if (!video?.src) return;
    if (video.paused) {
      video.play();
    } else {
      video.pause();
    }
  });

  document.querySelector('#review-volume').addEventListener('input', (event) => {
    const video = document.querySelector('#review-video');
    if (video) {
      video.volume = Number(event.target.value);
    }
  });

  document.querySelector('#review-crop').addEventListener('click', async () => {
    const index = CROP_ASPECTS.indexOf(uiState.review.cropAspect);
    uiState.review.cropAspect = CROP_ASPECTS[(index + 1) % CROP_ASPECTS.length];
    document.querySelector('#review-video-frame').dataset.aspect = uiState.review.cropAspect;
    document.querySelector('#review-crop').textContent =
      uiState.review.cropAspect === 'source' ? '比率' : `比率 (${uiState.review.cropAspect})`;
    const result = await window.soHighlight.updateExportSettings({
      aspect_ratio: uiState.review.cropAspect,
    });
    if (!result.ok) {
      setMessage(result.message || 'アスペクト比の保存に失敗しました');
    }
  });

  document.querySelector('#review-edit').addEventListener('click', () => {
    uiState.review.editOpen = !uiState.review.editOpen;
    renderReviewView();
  });

  document.querySelector('#review-add-candidate')?.addEventListener('click', () => {
    uiState.review.addOpen = !uiState.review.addOpen;
    const video = document.querySelector('#review-video');
    const current = Number(video?.currentTime) || 0;
    document.querySelector('#review-add-start').value = current.toFixed(1);
    document.querySelector('#review-add-end').value = (current + 10).toFixed(1);
    renderReviewView();
  });

  document.querySelector('#review-add-confirm')?.addEventListener('click', async () => {
    if (!uiState.review.jobId) return;
    const start = Number(document.querySelector('#review-add-start').value);
    const end = Number(document.querySelector('#review-add-end').value);
    const result = await addManualCandidateFromRange(start, end);
    if (!result.ok) {
      setMessage(result.message || '候補の追加に失敗しました');
      return;
    }
    setMessage(`候補 ${result.candidate?.id || ''} を追加しました`);
    renderReviewView();
  });

  document.querySelector('#review-edit-start').addEventListener('change', applyEditTimesFromInputs);
  document.querySelector('#review-edit-end').addEventListener('change', applyEditTimesFromInputs);

  bindReviewTimelineInteractions();
  bindReviewVideoEvents(document.querySelector('#review-video'));

  document.querySelectorAll('[data-job-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      uiState.jobFilter = button.dataset.jobFilter || 'active';
      renderHomeJobs();
    });
  });

  document.querySelector('#review-unselect').addEventListener('click', () => {
    const selected = getSelectedCandidate();
    if (!selected) return;
    selected.selected = false;
    markReviewDirty();
    renderReviewView();
  });

  const status = await window.soHighlight.getSystemStatus();
  if (!status.setupCompleted) {
    await showWizard();
  } else {
    await hideWizardAndShowHome();
  }

  window.soHighlight.onJobsChanged((jobs) => {
    if (!document.querySelector('#app-shell').hidden) {
      applyJobs(jobs);
    }
  });

  document.querySelector('#add-files').addEventListener('click', () => {
    addFilesFlow();
  });

  document.querySelector('#choose-watch-folder').addEventListener('click', async () => {
    const result = await window.soHighlight.chooseWatchFolder();
    if (!result.canceled) {
      await renderWatchConfig();
      await renderIngestSettings();
      setMessage('監視フォルダを更新しました');
    }
  });

  document.querySelector('#watch-enabled').addEventListener('change', async (event) => {
    await window.soHighlight.setWatchEnabled(event.target.checked);
    await renderWatchConfig();
    setMessage(event.target.checked ? '監視を開始しました' : '監視を停止しました');
  });

  document.querySelector('#reopen-setup').addEventListener('click', async () => {
    await window.soHighlight.reopenSetup();
    await showWizard();
  });

  document.querySelector('#profile-select')?.addEventListener('change', async (event) => {
    uiState.settingsProfileId = event.target.value || 'default';
    document.querySelector('#profile-message').textContent = '';
    await renderProfileSettings();
  });

  document.querySelector('#profile-default-select')?.addEventListener('change', async (event) => {
    const profileId = event.target.value || 'default';
    const result = await window.soHighlight.updateWatchConfig({
      default_profile_id: profileId,
    });
    const message = document.querySelector('#profile-message');
    if (!result.ok) {
      message.textContent = result.message || '取り込み既定の更新に失敗しました';
      await renderProfileSettings();
      return;
    }
    uiState.defaultProfileId = profileId;
    message.textContent = '取り込み既定プロファイルを更新しました。';
    await renderProfileSettings();
  });

  document.querySelector('#profile-duplicate')?.addEventListener('click', async () => {
    const result = await window.soHighlight.createProfile({
      fromId: uiState.settingsProfileId || 'default',
    });
    const message = document.querySelector('#profile-message');
    if (!result.ok) {
      message.textContent = result.message || '複製に失敗しました';
      return;
    }
    uiState.settingsProfileId = result.profile.id;
    message.textContent = `「${result.profile.name}」を作成しました。`;
    await renderProfileSettings();
  });

  document.querySelector('#profile-create')?.addEventListener('click', async () => {
    const name = window.prompt('新しいプロファイル名', '新しいプロファイル');
    if (name == null) {
      return;
    }
    const result = await window.soHighlight.createProfile({
      name: name.trim() || '新しいプロファイル',
      fromId: 'default',
    });
    const message = document.querySelector('#profile-message');
    if (!result.ok) {
      message.textContent = result.message || '作成に失敗しました';
      return;
    }
    uiState.settingsProfileId = result.profile.id;
    message.textContent = `「${result.profile.name}」を作成しました。`;
    await renderProfileSettings();
  });

  document.querySelector('#profile-delete')?.addEventListener('click', async () => {
    const profileId = uiState.settingsProfileId;
    if (!profileId || profileId === 'default') {
      return;
    }
    const confirmed = window.confirm(`プロファイル「${profileId}」を削除しますか？`);
    if (!confirmed) {
      return;
    }
    const result = await window.soHighlight.deleteProfile({ profileId });
    const message = document.querySelector('#profile-message');
    if (!result.ok) {
      message.textContent = result.message || '削除に失敗しました';
      return;
    }
    uiState.settingsProfileId = 'default';
    message.textContent = 'プロファイルを削除しました。';
    await renderProfileSettings();
  });

  document.querySelector('#reset-profile-settings').addEventListener('click', async () => {
    await resetProfileSettings();
  });

  document.querySelector('#save-all-settings').addEventListener('click', async () => {
    await saveAllSettings();
  });

  document.querySelector('#choose-output-folder-settings').addEventListener('click', async () => {
    const result = await window.soHighlight.chooseOutputFolder();
    if (!result.canceled) {
      await window.soHighlight.updateExportSettings({ output_dir: result.output_dir });
      await renderExportSettings();
      document.querySelector('#export-message').textContent = '出力フォルダを更新しました';
    }
  });
}

bootstrapUi().catch((error) => {
  console.error('UI bootstrap failed:', error);
  const shell = document.querySelector('#app-shell');
  const wizard = document.querySelector('#setup-wizard');
  if (wizard) wizard.hidden = true;
  if (shell) shell.hidden = false;
  const body = document.querySelector('#job-table-body');
  if (body) {
    body.innerHTML = `<tr><td colspan="5" class="notice">起動に失敗しました: ${
      String(error?.message || error)
    }</td></tr>`;
  }
  if (!window.soHighlight) {
    document.body.insertAdjacentHTML(
      'afterbegin',
      '<p class="notice" style="padding:24px">API の初期化に失敗しました。アプリを再インストールするか、ターミナルのエラーを確認してください。</p>',
    );
  }
});
