#!/usr/bin/env node
/**
 * データ順路の健全性チェック（結合テスト）
 * 取り込み → メディア検査 → 解析 → 書き出し の順序・ガードを検証する。
 */
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const target = path.join(__dirname, '..', 'tests', 'data-flow.test.js');
console.log('SO Highlight data-flow verification');
console.log(`running: ${target}`);

const result = spawnSync(process.execPath, ['--test', target], {
  stdio: 'inherit',
});

if ((result.status ?? 1) === 0) {
  console.log('\nOK: データ順路（ingest → probe → analyze → export）は期待どおりです');
} else {
  console.error('\nNG: データ順路テストに失敗しました');
}
process.exit(result.status ?? 1);
