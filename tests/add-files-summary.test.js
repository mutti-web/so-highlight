const assert = require('node:assert/strict');
const test = require('node:test');
const { summarizeAddFilesResult } = require('../src/main/add-files-summary');

test('summarizeAddFilesResult: duplicate only', () => {
  const result = summarizeAddFilesResult([
    { created: false, duplicate: true },
    { created: false, duplicate: true },
  ]);
  assert.equal(result.tone, 'warn');
  assert.match(result.text, /スキップしました（2 件）/);
  assert.doesNotMatch(result.text, /解析を開始/);
});

test('summarizeAddFilesResult: mixed new and duplicate', () => {
  const result = summarizeAddFilesResult([
    { created: true, duplicate: false },
    { created: false, duplicate: true },
  ]);
  assert.equal(result.tone, 'warn');
  assert.match(result.text, /新規 1 件/);
  assert.match(result.text, /重複 1 件/);
});

test('summarizeAddFilesResult: new only', () => {
  const result = summarizeAddFilesResult([
    { created: true, duplicate: false },
  ]);
  assert.equal(result.tone, 'ok');
  assert.match(result.text, /追加完了（1 件）/);
});
