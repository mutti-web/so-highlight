const assert = require('node:assert/strict');
const test = require('node:test');
const {
  mediaUrlForPath,
  pathFromMediaUrl,
  cacheKeyForSource,
} = require('../src/main/preview-media');

test('mediaUrlForPath round-trips absolute paths', () => {
  const sample = process.platform === 'win32'
    ? 'C:\\Videos\\stream.mkv'
    : '/Users/example/Videos/stream.mkv';
  const url = mediaUrlForPath(sample);
  assert.match(url, /^so-media:\/\/preview\//);
  assert.equal(pathFromMediaUrl(url), require('node:path').resolve(sample));
});

test('cacheKeyForSource is stable for same inputs', () => {
  const a = cacheKeyForSource('/tmp/a.mkv', 100, 200);
  const b = cacheKeyForSource('/tmp/a.mkv', 100, 200);
  const c = cacheKeyForSource('/tmp/a.mkv', 101, 200);
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('buildPreviewAudioPlan mixes analysis tracks', () => {
  const { buildPreviewAudioPlan, buildPreviewRemuxArgs, buildPreviewTranscodeArgs } = require('../src/main/preview-media');
  const def = buildPreviewAudioPlan([1]);
  assert.equal(def.kind, 'default');
  assert.deepEqual(def.mapArgs, ['-map', '0:a:0?']);

  const single = buildPreviewAudioPlan([2]);
  assert.equal(single.kind, 'single');
  assert.deepEqual(single.mapArgs, ['-map', '0:a:1?']);

  const mix = buildPreviewAudioPlan([2, 3]);
  assert.equal(mix.kind, 'mix');
  assert.match(mix.filterComplex, /amix=inputs=2/);
  assert.deepEqual(mix.mapArgs, ['-map', '[aout]']);

  const remux = buildPreviewRemuxArgs('/tmp/in.mkv', '/tmp/out.partial.mp4', { audioPlan: mix });
  assert.ok(remux.includes('-filter_complex'));
  assert.ok(remux.includes('aac'));
  assert.ok(!remux.includes('0:a:0?'));

  const transcode = buildPreviewTranscodeArgs('/tmp/in.mkv', '/tmp/out.partial.mp4', { audioPlan: mix });
  assert.ok(transcode.includes('-filter_complex'));
  assert.ok(transcode.includes('[aout]'));
});

test('buildPreviewRemuxArgs can window long media with -ss/-t', () => {
  const { buildPreviewRemuxArgs } = require('../src/main/preview-media');
  const args = buildPreviewRemuxArgs('/tmp/in.mkv', '/tmp/out.partial.mp4', {
    startSec: 120,
    clipDurationSec: 90,
  });
  assert.equal(args[args.indexOf('-ss') + 1], '120');
  assert.ok(args.indexOf('-ss') < args.indexOf('-i'));
  assert.equal(args[args.indexOf('-t') + 1], '90');
});

test('buildPreviewTranscodeArgs uses h264 aac', () => {
  const { buildPreviewTranscodeArgs } = require('../src/main/preview-media');
  const args = buildPreviewTranscodeArgs('/tmp/in.mkv', '/tmp/out.partial.mp4');
  assert.ok(args.includes('libx264'));
  assert.ok(args.includes('aac'));
  assert.ok(args.includes('ultrafast'));
  assert.equal(args[args.indexOf('-f') + 1], 'mp4');
});

test('buildPreviewTranscodeArgs windowed uses lighter filters', () => {
  const { buildPreviewTranscodeArgs } = require('../src/main/preview-media');
  const args = buildPreviewTranscodeArgs('/tmp/in.mkv', '/tmp/out.partial.mp4', {
    startSec: 60,
    clipDurationSec: 120,
    windowed: true,
  });
  const vf = args[args.indexOf('-vf') + 1];
  assert.match(vf, /fps=12/);
  assert.match(vf, /640/);
});

test('clampPreviewWindow keeps a short span for long sources', () => {
  const {
    clampPreviewWindow,
    shouldUsePreviewWindow,
    LONG_PREVIEW_THRESHOLD_SEC,
  } = require('../src/main/preview-media');
  assert.equal(shouldUsePreviewWindow(LONG_PREVIEW_THRESHOLD_SEC), true);
  assert.equal(shouldUsePreviewWindow(60), false);
  const window = clampPreviewWindow(1800, 3600);
  assert.ok(window.endSec - window.startSec <= 180);
  assert.ok(window.startSec <= 1800);
  assert.ok(window.endSec >= 1800);
});

test('isChromiumFriendlyVideo rejects av1', () => {
  const {
    isChromiumFriendlyVideo,
    isChromiumFriendlyAudio,
  } = require('../src/main/preview-media');
  assert.equal(isChromiumFriendlyVideo('h264'), true);
  assert.equal(isChromiumFriendlyVideo('av1'), false);
  assert.equal(isChromiumFriendlyAudio('aac'), true);
  assert.equal(isChromiumFriendlyAudio('pcm_s16le'), false);
});

test('summarizeFfmpegError keeps useful lines only', () => {
  const { summarizeFfmpegError } = require('../src/main/preview-media');
  const summary = summarizeFfmpegError(`
ffmpeg version N-125705
configuration: --enable-gpl
Input #0, matroska,webm
[AVFormatContext] Unable to choose an output format for 'x.mp4.partial'
Error opening output files: Invalid argument
`);
  assert.match(summary, /Unable to choose|Invalid argument/);
  assert.doesNotMatch(summary, /configuration:/);
});
