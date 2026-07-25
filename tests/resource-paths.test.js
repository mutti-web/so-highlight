const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const {
  binaryName,
  resolveBundledBinary,
} = require('../src/main/resource-paths');

test('uses Windows executable names', () => {
  assert.equal(binaryName('ffmpeg', 'win32'), 'ffmpeg.exe');
  assert.equal(binaryName('ffprobe', 'linux'), 'ffprobe');
});

test('resolves development binaries below resources/ffmpeg', () => {
  const result = resolveBundledBinary({
    name: 'ffmpeg',
    isPackaged: false,
    resourcesPath: '/packaged',
    projectRoot: '/project',
    platform: 'win32',
  });

  assert.equal(
    result.path,
    path.join('/project', 'resources', 'ffmpeg', 'ffmpeg.exe'),
  );
  assert.equal(result.exists, false);
  assert.equal(result.source, 'bundled');
});

test('resolves packaged binaries from resourcesPath', () => {
  const result = resolveBundledBinary({
    name: 'ffprobe',
    isPackaged: true,
    resourcesPath: '/packaged',
    projectRoot: '/project',
    platform: 'win32',
  });

  assert.equal(
    result.path,
    path.join('/packaged', 'ffmpeg', 'ffprobe.exe'),
  );
});
