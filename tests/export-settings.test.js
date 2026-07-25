const assert = require('node:assert/strict');
const test = require('node:test');
const {
  pickExportSettings,
  validateAndNormalizeExportPatch,
} = require('../src/main/export-settings');

test('pickExportSettings fills defaults', () => {
  const picked = pickExportSettings({ output_dir: 'D:/out' });
  assert.equal(picked.output_dir, 'D:/out');
  assert.equal(picked.audio_export_mode, 'copy_all');
  assert.deepEqual(picked.audio_export_tracks, []);
  assert.equal(picked.video_crf, 18);
  assert.equal(picked.aspect_ratio, 'source');
  assert.equal(picked.video_encoder, 'auto');
});

test('validateAndNormalizeExportPatch accepts audio_export_tracks string', () => {
  const current = pickExportSettings({ output_dir: 'D:/out' });
  const next = validateAndNormalizeExportPatch(current, {
    audio_export_mode: 'copy_selected',
    audio_export_tracks: '2, 3',
  });
  assert.equal(next.audio_export_mode, 'copy_selected');
  assert.deepEqual(next.audio_export_tracks, [2, 3]);
});

test('validateAndNormalizeExportPatch rejects invalid values', () => {
  const current = pickExportSettings({ output_dir: 'D:/out' });
  assert.throws(
    () => validateAndNormalizeExportPatch(current, { video_crf: 99 }),
    /CRF/,
  );
  assert.throws(
    () => validateAndNormalizeExportPatch(current, { aspect_ratio: '4:3' }),
    /アスペクト比/,
  );

  const next = validateAndNormalizeExportPatch(current, {
    filename_template: '{source_stem}_{index}.{source_ext}',
    video_crf: 20,
    video_preset: 'fast',
    aspect_ratio: '9:16',
    export_overwrite: 'overwrite',
    save_transcript_file: true,
  });
  assert.equal(next.video_crf, 20);
  assert.equal(next.aspect_ratio, '9:16');
  assert.equal(next.save_transcript_file, true);
});
