const assert = require('node:assert/strict');
const test = require('node:test');
const {
  formatTimestamp,
  renderFilename,
} = require('../src/main/export-naming');

test('renders export filenames from template', () => {
  assert.equal(formatTimestamp(5025), '01-23-45');
  const name = renderFilename({
    template: '{source_stem}_{start}_{end}_{index}.{source_ext}',
    sourcePath: 'D:/rec/stream_20260718.mkv',
    startSec: 5025,
    endSec: 5060,
    index: 1,
    jobId: 'abcd1234',
  });
  assert.equal(name, 'stream_20260718_01-23-45_01-24-20_01.mkv');
});
