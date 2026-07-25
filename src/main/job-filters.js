/**
 * ジョブ一覧の表示フィルタ。
 */

const ACTIVE_STATUSES = new Set([
  'waiting_file',
  'inspecting',
  'queued',
  'analyzing',
  'transcribing',
  'ready_for_review',
  'exporting',
]);

const HISTORY_STATUSES = new Set(['completed', 'failed', 'cancelled']);

const FILTER_IDS = ['active', 'ready_for_review', 'completed', 'failed', 'cancelled', 'all'];

function normalizeJobFilter(filterId) {
  if (FILTER_IDS.includes(filterId)) {
    return filterId;
  }
  return 'active';
}

function jobMatchesFilter(job, filterId) {
  const status = job?.status || '';
  const filter = normalizeJobFilter(filterId);
  if (filter === 'all') {
    return true;
  }
  if (filter === 'active') {
    return ACTIVE_STATUSES.has(status);
  }
  return status === filter;
}

function filterJobs(jobs, filterId) {
  return (jobs || []).filter((job) => jobMatchesFilter(job, filterId));
}

function historyJobs(jobs) {
  return (jobs || []).filter((job) => HISTORY_STATUSES.has(job?.status));
}

function thumbTimeSecForCandidate(candidate) {
  const start = Number(candidate?.start_sec) || 0;
  const end = Number(candidate?.end_sec) || start;
  if (!(end > start)) {
    return Math.max(0, start);
  }
  return start + ((end - start) / 2);
}

function thumbTimeSecForJob(job) {
  const candidates = job?.candidates || [];
  const selected = candidates.find((item) => item.selected) || candidates[0];
  if (selected) {
    return thumbTimeSecForCandidate(selected);
  }
  const duration = Number(job?.media?.duration_sec) || 0;
  if (duration > 0) {
    return duration / 2;
  }
  return 0;
}

module.exports = {
  ACTIVE_STATUSES,
  HISTORY_STATUSES,
  FILTER_IDS,
  normalizeJobFilter,
  jobMatchesFilter,
  filterJobs,
  historyJobs,
  thumbTimeSecForCandidate,
  thumbTimeSecForJob,
};
