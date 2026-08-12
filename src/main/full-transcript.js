const fs = require('node:fs');
const path = require('node:path');
const { buildSrtDocumentsBySpeakerTrack, withUtf8Bom } = require('./srt');
const { formatTimecodeFromSeconds, resolveExportFps } = require('./timecode');
const { pickExportSettings } = require('./export-settings');
const {
  mapSpeakerDocsToPaths,
  resolveJobExportRoot,
} = require('./export-layout');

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

function writeAtomic(filePath, content, { bom = false } = {}) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const body = bom ? withUtf8Bom(content) : content;
  fs.writeFileSync(tmpPath, body, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Write full-length companion files for a job.
 * @returns {{ paths: Record<string, unknown>, fps: number, title: string, rootDir: string }}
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

  const { title, rootDir } = resolveJobExportRoot(outputDir, job);
  fs.mkdirSync(rootDir, { recursive: true });

  const fps = resolveExportFps(settings, media || job.media);
  const trackNames = job.settings_snapshot?.track_names || {};
  const trackLabels = job.settings_snapshot?.track_labels || {};
  const paths = {};

  const docs = buildSrtDocumentsBySpeakerTrack(transcripts);
  if (docs.length === 0) {
    throw new Error('フル尺字幕に出力できる文字起こしがありません');
  }
  const mapped = mapSpeakerDocsToPaths(docs, {
    dir: rootDir,
    prefix: 'source_full_',
    trackNames,
    trackLabels,
  });
  const srtTracks = [];
  for (const item of mapped) {
    writeAtomic(item.path, item.content, { bom: true });
    srtTracks.push({
      track: item.track,
      label: item.label,
      name: item.name,
      path: item.path,
    });
  }
  paths.srt_tracks = srtTracks;
  paths.srt = srtTracks.map((item) => item.path);
  paths.root_dir = rootDir;
  paths.title = title;

  if (settings.export_full_csv) {
    const csvContent = buildFullTranscriptCsv(transcripts, { fps });
    const csvPath = path.join(rootDir, 'source_full.csv');
    writeAtomic(csvPath, csvContent);
    paths.csv = csvPath;
  }

  return { paths, fps, title, rootDir };
}

module.exports = {
  buildFullTranscriptCsv,
  writeAtomic,
  writeFullTranscriptOutputs,
};
