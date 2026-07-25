const assert = require('node:assert/strict');
const test = require('node:test');
const {
  getFileExtension,
  isSupportedExtension,
  normalizeExtension,
} = require('../src/main/extensions');

test('normalizes extensions case-insensitively', () => {
  assert.equal(normalizeExtension('.MKV'), 'mkv');
  assert.equal(getFileExtension('D:/rec/Stream.MP4'), 'mp4');
  assert.equal(isSupportedExtension('clip.MOV'), true);
  assert.equal(isSupportedExtension('clip.webm'), false);
});
