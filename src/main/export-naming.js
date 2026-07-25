const path = require('node:path');
const fs = require('node:fs');

function pad2(value) {
  return String(value).padStart(2, '0');
}

function formatTimestamp(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return `${pad2(hours)}-${pad2(minutes)}-${pad2(secs)}`;
}

function renderFilename({
  template,
  sourcePath,
  startSec,
  endSec,
  index,
  jobId,
}) {
  const parsed = path.parse(sourcePath);
  const values = {
    source_stem: parsed.name,
    start: formatTimestamp(startSec),
    end: formatTimestamp(endSec),
    index: pad2(index),
    job_id: jobId,
    source_ext: parsed.ext.replace(/^\./, '') || 'mkv',
  };

  return template.replace(/\{([a-z0-9_]+)\}/gi, (_match, key) => (
    Object.prototype.hasOwnProperty.call(values, key) ? values[key] : ''
  ));
}

function uniqueOutputPath(outputDir, fileName, sourcePath) {
  const parsed = path.parse(fileName);
  let suffix = 0;
  while (true) {
    const name = suffix === 0
      ? fileName
      : `${parsed.name}_${suffix}${parsed.ext}`;
    const candidate = path.join(outputDir, name);
    if (path.resolve(candidate) === path.resolve(sourcePath)) {
      suffix = Math.max(suffix + 1, 2);
      continue;
    }
    if (!fs.existsSync(candidate)) {
      return candidate;
    }
    suffix += 1;
  }
}

module.exports = {
  formatTimestamp,
  renderFilename,
  uniqueOutputPath,
};
