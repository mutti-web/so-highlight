const path = require('node:path');

const MVP_EXTENSIONS = Object.freeze(['mkv', 'mp4', 'mov']);

function normalizeExtension(value) {
  return String(value || '')
    .trim()
    .replace(/^\./, '')
    .toLowerCase();
}

function getFileExtension(filePath) {
  return normalizeExtension(path.extname(filePath));
}

function isSupportedExtension(filePath, allowed = MVP_EXTENSIONS) {
  const extension = getFileExtension(filePath);
  const allowedSet = new Set([...allowed].map(normalizeExtension));
  return allowedSet.has(extension);
}

module.exports = {
  MVP_EXTENSIONS,
  normalizeExtension,
  getFileExtension,
  isSupportedExtension,
};
