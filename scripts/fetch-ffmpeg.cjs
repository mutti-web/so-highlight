#!/usr/bin/env node
/**
 * FFmpeg / FFprobe を resources/ffmpeg に取得する（F3: FFmpeg 同梱のみ）。
 *
 * 使い方:
 *   node scripts/fetch-ffmpeg.cjs              # 実行中 OS 向け
 *   node scripts/fetch-ffmpeg.cjs --platform=win32
 *   node scripts/fetch-ffmpeg.cjs --platform=darwin
 *   node scripts/fetch-ffmpeg.cjs --platform=all
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const https = require('node:https');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'resources', 'ffmpeg');

// サイズと再現性のため essentials / 公式系の固定 URL を使う
const SOURCES = {
  win32: {
    url: 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip',
    kind: 'zip',
    pick: [
      { match: /\/bin\/ffmpeg\.exe$/i, dest: 'ffmpeg.exe' },
      { match: /\/bin\/ffprobe\.exe$/i, dest: 'ffprobe.exe' },
    ],
  },
  darwin: {
    // evermeet は単体バイナリ zip
    ffmpegUrl: 'https://evermeet.cx/ffmpeg/getrelease/ffmpeg/zip',
    ffprobeUrl: 'https://evermeet.cx/ffmpeg/getrelease/ffprobe/zip',
    kind: 'evermeet',
  },
};

function parsePlatforms(argv) {
  const flag = argv.find((arg) => arg.startsWith('--platform='));
  const value = flag ? flag.slice('--platform='.length) : process.platform;
  if (value === 'all') {
    return ['win32', 'darwin'];
  }
  if (value === 'win' || value === 'windows') {
    return ['win32'];
  }
  if (value === 'mac' || value === 'macos') {
    return ['darwin'];
  }
  if (!SOURCES[value]) {
    throw new Error(`未対応の platform: ${value}（win32 / darwin / all）`);
  }
  return [value];
}

function download(url, destPath) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    const request = client.get(url, {
      headers: { 'User-Agent': 'so-highlight-fetch-ffmpeg' },
    }, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        response.resume();
        download(response.headers.location, destPath).then(resolve, reject);
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`HTTP ${response.statusCode} for ${url}`));
        return;
      }
      const file = fs.createWriteStream(destPath);
      pipeline(response, file).then(resolve, reject);
    });
    request.on('error', reject);
  });
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    ...options,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command} failed with code ${result.status}`);
  }
}

/** zip を destDir に展開（Windows は PowerShell、他は unzip） */
function extractArchive(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  if (process.platform === 'win32') {
    // Info-ZIP の unzip は Windows に無いことが多い
    const ps = [
      '$ErrorActionPreference = "Stop"',
      `Expand-Archive -LiteralPath ${JSON.stringify(zipPath)} -DestinationPath ${JSON.stringify(destDir)} -Force`,
    ].join('; ');
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
    return;
  }
  const result = spawnSync('unzip', ['-o', zipPath, '-d', destDir], { encoding: 'utf8' });
  if (result.error) {
    throw new Error(`unzip が使えません: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`unzip failed: ${result.stderr || result.stdout || `code ${result.status}`}`);
  }
}

function walkFiles(dir, acc = []) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      walkFiles(full, acc);
    } else {
      acc.push(full);
    }
  }
  return acc;
}

function extractZipMembers(zipPath, picks, outDir) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'so-ffmpeg-extract-'));
  try {
    extractArchive(zipPath, tmp);
    const files = walkFiles(tmp);
    for (const pick of picks) {
      const found = files.find((full) => pick.match.test(full.replace(/\\/g, '/')));
      if (!found) {
        throw new Error(`zip 内に見つかりません: ${pick.match}`);
      }
      const dest = path.join(outDir, pick.dest);
      fs.copyFileSync(found, dest);
      try {
        fs.chmodSync(dest, 0o755);
      } catch {
        // Windows では chmod が効かないことがある
      }
      console.log(`ok: ${pick.dest} (${(fs.statSync(dest).size / (1024 * 1024)).toFixed(1)} MB)`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function fetchWin32() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'so-ffmpeg-win-'));
  const zipPath = path.join(tmp, 'ffmpeg-essentials.zip');
  console.log('Downloading Windows essentials…');
  console.log(SOURCES.win32.url);
  await download(SOURCES.win32.url, zipPath);
  extractZipMembers(zipPath, SOURCES.win32.pick, OUT_DIR);
  fs.rmSync(tmp, { recursive: true, force: true });
}

async function fetchDarwinOne(url, destName, tmpDir) {
  const zipPath = path.join(tmpDir, `${destName}.zip`);
  console.log(`Downloading ${destName}…`);
  console.log(url);
  await download(url, zipPath);
  const extractDir = path.join(tmpDir, `${destName}-out`);
  extractArchive(zipPath, extractDir);
  const candidate = walkFiles(extractDir)
    .find((full) => {
      const base = path.basename(full);
      return base === destName || base.startsWith(destName);
    });
  if (!candidate || !fs.existsSync(candidate)) {
    throw new Error(`${destName} の展開に失敗しました`);
  }
  const dest = path.join(OUT_DIR, destName);
  fs.copyFileSync(candidate, dest);
  fs.chmodSync(dest, 0o755);
  console.log(`ok: ${destName} (${(fs.statSync(dest).size / (1024 * 1024)).toFixed(1)} MB)`);
}

async function fetchDarwin() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'so-ffmpeg-mac-'));
  try {
    await fetchDarwinOne(SOURCES.darwin.ffmpegUrl, 'ffmpeg', tmp);
    await fetchDarwinOne(SOURCES.darwin.ffprobeUrl, 'ffprobe', tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function main() {
  const platforms = parsePlatforms(process.argv.slice(2));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const platform of platforms) {
    console.log(`\n=== ${platform} ===`);
    if (platform === 'win32') {
      await fetchWin32();
    } else if (platform === 'darwin') {
      await fetchDarwin();
    }
  }
  console.log(`\n完了: ${OUT_DIR}`);
  console.log('Windows 向けには ffmpeg.exe / ffprobe.exe が必要です。');
}

main().catch((error) => {
  console.error('\n失敗:', error.message || error);
  process.exit(1);
});
