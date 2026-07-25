const assert = require('node:assert/strict');
const test = require('node:test');
const { buildExportAudioPlan, normalizeExportTracks } = require('../src/main/export-audio');

test('normalizeExportTracks keeps unique sorted 1-based tracks', () => {
  assert.deepEqual(normalizeExportTracks(['3', 2, 2, 9]), [2, 3, 9]);
  assert.deepEqual(normalizeExportTracks([0, -1, 99]), []);
});

test('buildExportAudioPlan copy_all maps all audio', () => {
  const plan = buildExportAudioPlan({ audio_export_mode: 'copy_all' });
  assert.equal(plan.kind, 'copy_all');
  assert.deepEqual(plan.mapArgs, ['-map', '0:a?']);
  assert.equal(plan.preferCopy, true);
});

test('buildExportAudioPlan copy_selected maps chosen tracks', () => {
  const plan = buildExportAudioPlan({
    audio_export_mode: 'copy_selected',
    audio_export_tracks: [2, 4],
  });
  assert.equal(plan.kind, 'copy_selected');
  assert.deepEqual(plan.mapArgs, ['-map', '0:a:1?', '-map', '0:a:3?']);
  assert.equal(plan.preferCopy, true);
});

test('buildExportAudioPlan mix_stereo builds amix for multiple tracks', () => {
  const plan = buildExportAudioPlan({
    audio_export_mode: 'mix_stereo',
    audio_export_tracks: [2, 3],
  });
  assert.equal(plan.kind, 'mix_stereo');
  assert.equal(plan.preferCopy, false);
  assert.ok(plan.filterComplex.includes('amix=inputs=2'));
  assert.deepEqual(plan.mapArgs, ['-map', '[aout]']);
});
