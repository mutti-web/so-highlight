const fs = require('node:fs');
const path = require('node:path');
const { buildAssForTranscriptsAbsolute } = require('./ass');
const { buildSrtForTranscriptsAbsolute } = require('./srt');
const { formatTimecodeFromSeconds, resolveExportFps } = require('./timecode');
const { pickExportSettings } = require('./export-settings');

function buildFullTranscriptCsv(transcripts, { fps = 60 } = {}) {
  const rows = ['Timecode In,Timecode Out,Track,Label,Text'];
  for (const item of transcripts || []) {
    const text = String(item.text || '').trim();
    if (!text) continue;
    const start = Number(item.start_sec) || 0;
    const end = Math.max(start + 0.2, Number(item.end_sec) || start + 0.2);
    const track = Number(item.track) || 1;
    const label = String(item.label || `トラック${track}`).replace(/"/g, '""');
    const safeText = text.replace(/"/g, '""');
    rows.push([
      formatTimecodeFromSeconds(start, fps),
      formatTimecodeFromSeconds(end, fps),
      String(track),
      `"${label}"`,
      `"${safeText}"`,
    ].join(','));
  }
  return `${rows.join('\n')}\n`;
}

function writeAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Write full-length companion files for a job.
 * @returns {{ paths: Record<string, string>, fps: number }}
 */
function writeFullTranscriptOutputs({
  job,
  transcripts,
  exportConfig,
  media = null,
}) {
  const settings = pickExportSettings(exportConfig || {});
  const outputDir = settings.output_dir;
  if (!outputDir) {
    throw new Error('出力フォルダが未設定です');
  }
  fs.mkdirSync(outputDir, { recursive: true });

  const fps = resolveExportFps(settings, media || job.media);
  const sourceStem = path.parse(job.source?.path || 'source').name;
  const base = path.join(outputDir, `${sourceStem}_${job.id}_source_full`);
  const trackColors = job.settings_snapshot?.track_colors || {};
  const paths = {};

  const assContent = buildAssForTranscriptsAbsolute(transcripts, {
    trackColors,
    title: `SO Highlight full ${job.id}`,
  });
  if (!assContent) {
    throw new Error('フル尺字幕に出力できる文字起こしがありません');
  }
  const assPath = `${base}.ass`;
  writeAtomic(assPath, assContent);
  paths.ass = assPath;

  if (settings.export_full_srt) {
    const srtContent = buildSrtForTranscriptsAbsolute(transcripts);
    if (srtContent) {
      const srtPath = `${base}.srt`;
      writeAtomic(srtPath, srtContent);
      paths.srt = srtPath;
    }
  }

  if (settings.export_full_csv) {
    const csvContent = buildFullTranscriptCsv(transcripts, { fps });
    const csvPath = `${base}.csv`;
    writeAtomic(csvPath, csvContent);
    paths.csv = csvPath;
  }

  return { paths, fps };
}

module.exports = {
  buildFullTranscriptCsv,
  writeAtomic,
  writeFullTranscriptOutputs,
};
