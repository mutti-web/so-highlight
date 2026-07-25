const { attachHighlightDescriptions, pickHighlightDescriptionSettings } = require('./highlight-description');

/**
 * 文字起こしがある候補の説明文を、現在の設定であらすじ化し直す（再解析不要）。
 */
function refreshJobDescriptions(job, config = {}) {
  if (!job || !Array.isArray(job.candidates) || job.candidates.length === 0) {
    return job;
  }
  const settings = pickHighlightDescriptionSettings(config);
  if (settings.enabled === false) {
    return job;
  }
  const hasTranscripts = job.candidates.some(
    (candidate) => Array.isArray(candidate.transcripts) && candidate.transcripts.length > 0,
  );
  if (!hasTranscripts) {
    return job;
  }
  return {
    ...job,
    candidates: attachHighlightDescriptions(job.candidates, {
      format: settings.format,
      idPrefix: settings.id_prefix,
      maxChars: settings.max_chars,
    }),
  };
}

function refreshJobsWithDescriptions(jobs, config = {}) {
  return (jobs || []).map((job) => refreshJobDescriptions(job, config));
}

module.exports = {
  refreshJobDescriptions,
  refreshJobsWithDescriptions,
};
