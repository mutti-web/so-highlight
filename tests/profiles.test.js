const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  buildSettingsSnapshot,
  createDefaultProfile,
  ensureDefaultProfile,
  readProfile,
} = require('../src/main/profiles');

test('creates builtin default profile once', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-profiles-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  ensureDefaultProfile(root);
  const profile = readProfile(root, 'default');
  assert.equal(profile.id, 'default');
  assert.deepEqual(profile.analysis_audio_tracks, [2, 3]);
  assert.equal(profile.builtin, true);

  fs.writeFileSync(path.join(root, 'default.json'), '{"id":"default","custom":true}\n');
  ensureDefaultProfile(root);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'default.json'), 'utf8')), {
    id: 'default',
    custom: true,
  });
});

test('builds settings snapshot from profile and app config', () => {
  const snapshot = buildSettingsSnapshot(
    {
      ...createDefaultProfile(),
      track_initial_prompts: { 2: '配信者' },
    },
    { audio_export_mode: 'copy_all', video_encode_mode: 'reencode', aspect_ratio: 'source', crop_mode: 'center' },
    {
      backend: 'local',
      model: 'large-v3-turbo',
      language: 'ja',
      device: 'auto',
      compute_type: 'auto',
      vad_filter: true,
      vad_threshold: 0.5,
      initial_prompt: '共通',
    },
  );
  assert.deepEqual(snapshot.analysis_audio_tracks, [2, 3]);
  assert.equal(snapshot.whisper.language, 'ja');
  assert.equal(snapshot.whisper.model, 'large-v3-turbo');
  assert.equal(snapshot.whisper.device, 'auto');
  assert.equal(snapshot.track_initial_prompts[2] || snapshot.track_initial_prompts['2'], '配信者');
  assert.equal(snapshot.crosstalk_filter_enabled, true);
  assert.equal(snapshot.crosstalk_mode, 'strict');
  assert.equal(snapshot.crosstalk_min_db_gap, 8.0);
  assert.equal(snapshot.whisper.word_timestamps, true);
  assert.equal(snapshot.whisper.hallucination_silence_threshold, 2.0);
  assert.equal(snapshot.export.audio_export_mode, 'copy_all');
  assert.equal(snapshot.auto_select_top_n, 10);
  assert.equal(snapshot.score_lexicon_weight, 0.30);
  assert.equal(snapshot.score_gap_weight, 0.15);
  assert.equal(snapshot.score_dsp_weight, 0.15);
  assert.equal(snapshot.score_gap_lookback_sec, 1.5);
  assert.ok(Array.isArray(snapshot.reaction_words));
  assert.ok(snapshot.reaction_words.length > 0);
  assert.equal(snapshot.reaction_words[0].pattern, 'やば|ヤバ');
});

test('updateAnalysisTracks saves selected tracks and labels', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-profile-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { updateAnalysisTracks } = require('../src/main/profiles');
  ensureDefaultProfile(root);
  const updated = updateAnalysisTracks(root, {
    analysis_audio_tracks: ['2', 4],
    track_labels: { 2: 'マイク1', 4: 'Discord' },
    track_colors: { 2: '#0EA5E9', 4: '#EF4444' },
  });
  assert.deepEqual(updated.analysis_audio_tracks, [2, 4]);
  assert.equal(updated.track_labels[2] || updated.track_labels['2'], 'マイク1');
  assert.equal(readProfile(root).track_labels['4'], 'Discord');
  assert.equal(updated.track_colors[2] || updated.track_colors['2'], '#0ea5e9');
  assert.equal(updated.track_colors[4] || updated.track_colors['4'], '#ef4444');
});

test('resolveTrackColor falls back to palette', () => {
  const { resolveTrackColor, createDefaultProfile, buildSettingsSnapshot } = require('../src/main/profiles');
  assert.equal(resolveTrackColor({ 2: '#ABCDEF' }, 2), '#abcdef');
  assert.equal(resolveTrackColor({}, 2), '#0ea5e9');
  const snapshot = buildSettingsSnapshot(
    createDefaultProfile(),
    { audio_export_mode: 'copy_all', video_encode_mode: 'reencode', aspect_ratio: 'source', crop_mode: 'center' },
    { backend: 'local', model: 'base', language: 'ja' },
  );
  assert.equal(snapshot.track_colors[2] || snapshot.track_colors['2'], '#0ea5e9');
});

test('updateProfile validates thresholds and normalizes score weights', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-profile-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { updateProfile, resetProfileToDefaults } = require('../src/main/profiles');
  ensureDefaultProfile(root);

  assert.throws(
    () => updateProfile(root, {
      volume_threshold_dbfs: -20,
      silence_threshold_dbfs: -10,
    }),
    /沈黙閾値は音量閾値以下/,
  );

  const updated = updateProfile(root, {
    volume_threshold_dbfs: -18,
    silence_threshold_dbfs: -35,
    candidate_min_sec: 10,
    candidate_max_sec: 45,
    score_volume_weight: 2,
    score_transcript_weight: 2,
    score_lexicon_weight: 0,
    score_gap_weight: 0,
    score_dsp_weight: 0,
  });
  assert.equal(updated.volume_threshold_dbfs, -18);
  assert.equal(updated.candidate_min_sec, 10);
  assert.equal(updated.score_volume_weight, 0.5);
  assert.equal(updated.score_transcript_weight, 0.5);
  assert.equal(updated.score_lexicon_weight, 0);
  assert.equal(updated.score_gap_weight, 0);
  assert.equal(updated.score_dsp_weight, 0);

  const five = updateProfile(root, {
    score_volume_weight: 30,
    score_transcript_weight: 10,
    score_lexicon_weight: 30,
    score_gap_weight: 15,
    score_dsp_weight: 15,
    auto_select_top_n: 10,
    reaction_words: 'やば\t2\n# comment\n草\t1.5',
  });
  assert.equal(five.score_volume_weight, 0.3);
  assert.equal(five.score_transcript_weight, 0.1);
  assert.equal(five.score_lexicon_weight, 0.3);
  assert.equal(five.score_gap_weight, 0.15);
  assert.equal(five.score_dsp_weight, 0.15);
  assert.equal(five.auto_select_top_n, 10);
  assert.deepEqual(five.reaction_words, [
    { pattern: 'やば', weight: 2 },
    { pattern: '草', weight: 1.5 },
  ]);

  const reset = resetProfileToDefaults(root);
  assert.equal(reset.volume_threshold_dbfs, -20);
  assert.deepEqual(reset.analysis_audio_tracks, [2, 3]);
  assert.equal(reset.auto_select_top_n, 10);
  assert.equal(reset.score_dsp_weight, 0.15);
  assert.ok(reset.reaction_words.length > 0);
});

test('list/create/delete profiles', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-profile-crud-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const {
    listProfiles,
    createProfile,
    deleteProfile,
    readProfile,
    ensureDefaultProfile,
  } = require('../src/main/profiles');

  ensureDefaultProfile(root);
  assert.equal(listProfiles(root).length, 1);

  const created = createProfile(root, { name: 'ゲーム配信', fromId: 'default' });
  assert.equal(created.builtin, false);
  assert.equal(created.name, 'ゲーム配信');
  assert.match(created.id, /^p-/);
  assert.equal(listProfiles(root).length, 2);

  const dup = createProfile(root, { fromId: created.id });
  assert.match(dup.name, /のコピー/);

  assert.throws(
    () => deleteProfile(root, 'default'),
    /既定プロファイル/,
  );
  assert.throws(
    () => deleteProfile(root, created.id, { defaultProfileId: created.id }),
    /取り込み既定/,
  );

  deleteProfile(root, created.id, { defaultProfileId: 'default' });
  assert.equal(listProfiles(root).some((item) => item.id === created.id), false);
  assert.equal(readProfile(root, 'default').id, 'default');
  deleteProfile(root, dup.id, { defaultProfileId: 'default' });
});
