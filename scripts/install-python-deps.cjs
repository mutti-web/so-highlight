#!/usr/bin/env node
/**
 * Windows / 開発機向け: 解析に必要な Python 依存を入れる。
 * SO_HIGHLIGHT_PYTHON が設定されていればその exe を使う。
 */
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const python = process.env.SO_HIGHLIGHT_PYTHON
  || (process.platform === 'win32' ? 'python' : 'python3');

function run(args) {
  console.log(`> ${python} ${args.join(' ')}`);
  const result = spawnSync(python, args, {
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status || 1);
  }
}

try {
  run(['-c', 'import sys; print(sys.executable); print(sys.version)']);
  run(['-m', 'pip', 'install', '-U', 'pip']);
  run(['-m', 'pip', 'install', 'faster-whisper>=1.0.0']);
  run(['-c', 'import faster_whisper; print("faster-whisper OK")']);
  console.log('\n完了。アプリを起動し直してください。');
  console.log(`必要なら: setx SO_HIGHLIGHT_PYTHON "${python}"`);
} catch (error) {
  console.error('\n失敗:', error.message || error);
  console.error('Python が PATH にあるか、SO_HIGHLIGHT_PYTHON を確認してください。');
  process.exit(1);
}
