const assert = require('node:assert/strict');
const test = require('node:test');
const {
  buildVideoEncodeArgs,
  mapNvencPreset,
  resolveVideoEncoder,
} = require('../src/main/video-encoder');

test('resolveVideoEncoder prefers GPU on auto', () => {
  assert.equal(resolveVideoEncoder({ video_encoder: 'auto' }, ['h264_nvenc']), 'h264_nvenc');
  assert.equal(resolveVideoEncoder({ video_encoder: 'auto' }, []), 'libx264');
  assert.equal(resolveVideoEncoder({ video_encoder: 'libx264' }, ['h264_nvenc']), 'libx264');
  assert.equal(resolveVideoEncoder({ video_encoder: 'h264_qsv' }, []), 'h264_qsv');
});

test('buildVideoEncodeArgs switches CPU and NVENC params', () => {
  assert.deepEqual(
    buildVideoEncodeArgs('libx264', { video_crf: 18, video_preset: 'medium' }),
    ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'medium'],
  );
  assert.deepEqual(
    buildVideoEncodeArgs('h264_nvenc', { video_cq: 19, video_preset: 'medium' }),
    ['-c:v', 'h264_nvenc', '-pix_fmt', 'yuv420p', '-preset', 'p4', '-rc', 'vbr', '-cq', '19', '-b:v', '0'],
  );
  assert.equal(mapNvencPreset('slow'), 'p5');
});
