const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const distDir = path.join(root, 'dist');
const bundlePath = path.join(distDir, 'so-highlight.bundle');

// 配布先（クラウド同期フォルダ等）は環境依存なので設定で渡す
const destArg = process.argv.slice(2).find((arg) => arg.startsWith('--dest='));
const dest = destArg ? destArg.slice('--dest='.length) : process.env.SO_HIGHLIGHT_BUNDLE_DEST;

function git(args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) {
    console.error(result.stderr || `git ${args.join(' ')} に失敗しました`);
    process.exit(result.status ?? 1);
  }
  return result.stdout.trim();
}

const dirty = git(['status', '--porcelain']);
if (dirty) {
  console.error('未コミットの変更があります。コミットしてから実行してください:');
  console.error(dirty);
  process.exit(1);
}

fs.mkdirSync(distDir, { recursive: true });
git(['bundle', 'create', bundlePath, 'main']);

const sizeMb = (fs.statSync(bundlePath).size / 1024 / 1024).toFixed(1);
console.log(`bundle: ${bundlePath} (${sizeMb} MB, ${git(['rev-parse', '--short', 'main'])})`);

if (dest) {
  const target = fs.existsSync(dest) && fs.statSync(dest).isDirectory()
    ? path.join(dest, path.basename(bundlePath))
    : dest;
  fs.copyFileSync(bundlePath, target);
  console.log(`copied: ${target}`);
} else {
  console.log('コピー先を指定する場合: npm run pack:bundle -- --dest="/path/to/cloud"');
}
