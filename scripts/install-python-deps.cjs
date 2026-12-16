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
  // Cohere Transcribe 2（実験オプション）。失敗しても Whisper は使える。
  console.log(`> ${python} -m pip install transformers>=5.27.0 torch torchaudio huggingface_hub`);
  const coherePip = spawnSync(
    python,
    ['-m', 'pip', 'install', 'transformers>=5.27.0', 'torch', 'torchaudio', 'huggingface_hub'],
    { stdio: 'inherit', windowsHide: true },
  );
  if (coherePip.status === 0) {
    run(['-c', 'import transformers, torch; print("cohere deps OK")']);
  } else {
    console.warn('\nCohere 用依存の導入に失敗（Whisper は利用可）。後でモデル導入時に再試行されます。');
  }
  console.log('\n完了。アプリを起動し直してください。');
  console.log(`必要なら: setx SO_HIGHLIGHT_PYTHON "${python}"`);
} catch (error) {
  console.error('\n失敗:', error.message || error);
  console.error('Python が PATH にあるか、SO_HIGHLIGHT_PYTHON を確認してください。');
  process.exit(1);
}
