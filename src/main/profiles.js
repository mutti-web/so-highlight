const fs = require('node:fs');
const path = require('node:path');

function createDefaultProfile() {
  return {
    schema_version: 1,
    id: 'default',
    name: '通常配信',
    builtin: true,
    analysis_audio_tracks: [2, 3],
    track_labels: {
      2: 'マイク1',
      3: 'マイク2',
    },
    track_names: {
      2: 'mic1',
      3: 'mic2',
    },
    track_colors: {
      2: '#0ea5e9',
      3: '#10b981',
    },
    expected_audio_track_count: null,
    volume_threshold_dbfs: -20,
    silence_threshold_dbfs: -40,
    silence_min_duration_sec: 2.0,
    candidate_min_sec: 15,
    candidate_max_sec: 60,
    merge_gap_sec: 3.0,
    pad_before_sec: 2.0,
    pad_after_sec: 2.0,
    candidate_display_limit: 20,
    auto_select_top_n: 10,
    transcript_short_penalty_chars: 8,
    score_volume_weight: 0.30,
    score_transcript_weight: 0.10,
    score_lexicon_weight: 0.30,
    score_gap_weight: 0.15,
    score_dsp_weight: 0.15,
    score_gap_lookback_sec: 1.5,
    reaction_words: defaultReactionWords(),
    crosstalk_filter_enabled: true,
    // strict: 重なりは常に大きい方だけ / loose: min_db_gap 以上の差があるときだけ
    crosstalk_mode: 'strict',
    crosstalk_min_overlap_sec: 0.15,
    crosstalk_min_db_gap: 8.0,
    track_initial_prompts: {},
    track_haas_enrollments: {},
  };
}

function normalizeTrackHaasEnrollments(raw) {
  if (raw == null || typeof raw !== 'object') {
    return {};
  }
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    const track = Number(key);
    if (!Number.isInteger(track) || track < 1 || track > 16) {
      continue;
    }
    if (value == null || value === '') {
      continue;
    }
    if (typeof value === 'string') {
      const wavPath = value.trim();
      if (wavPath) {
        out[track] = { wav_path: wavPath, source_name: path.basename(wavPath) };
      }
      continue;
    }
    if (typeof value !== 'object') {
      continue;
    }
    const entry = {};
    const wavPath = value.wav_path || value.path;
    if (wavPath && String(wavPath).trim()) {
      entry.wav_path = String(wavPath).trim();
    }
    if (value.source_name) {
      entry.source_name = String(value.source_name).trim().slice(0, 200);
    } else if (entry.wav_path) {
      entry.source_name = path.basename(entry.wav_path);
    }
    if (Array.isArray(value.voiceprint) && value.voiceprint.length > 0) {
      const voiceprint = value.voiceprint
        .map((n) => Number(n))
        .filter((n) => Number.isFinite(n));
      if (voiceprint.length > 0) {
        entry.voiceprint = voiceprint;
      }
    }
    if (entry.wav_path || entry.voiceprint) {
      out[track] = entry;
    }
  }
  return out;
}

function defaultReactionWords() {
  return [
    { pattern: 'やば|ヤバ', weight: 2.0 },
    { pattern: 'マジ|まじ', weight: 1.5 },
    { pattern: 'うそ|嘘', weight: 2.0 },
    { pattern: 'えっ+|ええ+', weight: 1.2 },
    { pattern: '草|笑|ｗ{2,}|w{2,}', weight: 1.5 },
    { pattern: 'きち|キツ|きつい', weight: 1.5 },
    { pattern: 'つよ|強[いっ]?', weight: 1.2 },
    { pattern: 'ナイス|ないす', weight: 1.2 },
    { pattern: 'きた|キタ', weight: 1.3 },
    { pattern: 'うまっ|美味', weight: 1.0 },
    { pattern: '！{2,}|\\?{2,}|？{2,}', weight: 0.8 },
  ];
}

function normalizeReactionWords(raw) {
  if (raw == null) {
    return defaultReactionWords();
  }
  let items = raw;
  if (typeof raw === 'string') {
    items = raw.split(/\r?\n/).map((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) {
        return null;
      }
      let pattern;
      let weight = 1;
      if (trimmed.includes('\t')) {
        const parts = trimmed.split('\t');
        pattern = parts[0];
        weight = Number(parts[1]);
      } else if (trimmed.includes(',')) {
        const idx = trimmed.indexOf(',');
        pattern = trimmed.slice(0, idx);
        weight = Number(trimmed.slice(idx + 1));
      } else {
        pattern = trimmed;
      }
      return { pattern: String(pattern || '').trim(), weight };
    }).filter(Boolean);
  }
  if (!Array.isArray(items)) {
    return defaultReactionWords();
  }
  const normalized = [];
  for (const item of items) {
    const pattern = String(item?.pattern || '').trim();
    if (!pattern) continue;
    let weight = Number(item?.weight);
    if (!Number.isFinite(weight) || weight < 0) {
      weight = 1;
    }
    try {
      // eslint-disable-next-line no-new
      new RegExp(pattern);
    } catch {
      continue;
    }
    normalized.push({ pattern, weight });
  }
  return normalized;
}

function reactionWordsToText(words) {
  return normalizeReactionWords(words)
    .map((item) => `${item.pattern}\t${item.weight}`)
    .join('\n');
}

/** トラック番号に対する既定色（1始まり） */
const DEFAULT_TRACK_PALETTE = [
  '#64748b',
  '#0ea5e9',
  '#10b981',
  '#f59e0b',
  '#8b5cf6',
  '#ef4444',
  '#06b6d4',
  '#ec4899',
];

function normalizeTrackLabels(trackLabels) {
  const labels = {};
  for (const [key, value] of Object.entries(trackLabels || {})) {
    const trackNo = Number(key);
    if (!Number.isInteger(trackNo) || trackNo < 1) {
      continue;
    }
    const text = String(value || '').trim();
    if (text) {
      labels[trackNo] = text;
    }
  }
  return labels;
}

function normalizeTrackNames(trackNames) {
  const { normalizeTrackNames: normalize } = require('./export-layout');
  return normalize(trackNames);
}

function normalizeHexColor(value) {
  const text = String(value || '').trim();
  const match = /^#([0-9a-fA-F]{6})$/.exec(text);
  if (!match) {
    return null;
  }
  return `#${match[1].toLowerCase()}`;
}

function normalizeTrackColors(trackColors) {
  const colors = {};
  for (const [key, value] of Object.entries(trackColors || {})) {
    const trackNo = Number(key);
    if (!Number.isInteger(trackNo) || trackNo < 1 || trackNo > 8) {
      continue;
    }
    const hex = normalizeHexColor(value);
    if (hex) {
      colors[trackNo] = hex;
    }
  }
  return colors;
}

function normalizeTrackInitialPrompts(trackPrompts) {
  const prompts = {};
  for (const [key, value] of Object.entries(trackPrompts || {})) {
    const trackNo = Number(key);
    if (!Number.isInteger(trackNo) || trackNo < 1 || trackNo > 8) {
      continue;
    }
    const text = String(value ?? '').trim();
    if (!text) {
      continue;
    }
    if (text.length > 500) {
      throw new Error(`トラック${trackNo}のプロンプトは500文字以内にしてください`);
    }
    prompts[trackNo] = text;
  }
  return prompts;
}

function defaultColorForTrack(trackNo) {
  const index = Math.max(1, Number(trackNo) || 1) - 1;
  return DEFAULT_TRACK_PALETTE[index % DEFAULT_TRACK_PALETTE.length];
}

function resolveTrackColor(trackColors, trackNo) {
  const key = Number(trackNo);
  const map = trackColors || {};
  return normalizeHexColor(map[key] ?? map[String(key)]) || defaultColorForTrack(key);
}

function ensureDefaultProfile(profilesDir) {
  fs.mkdirSync(profilesDir, { recursive: true });
  const profilePath = path.join(profilesDir, 'default.json');
  if (!fs.existsSync(profilePath)) {
    const profile = createDefaultProfile();
    fs.writeFileSync(profilePath, `${JSON.stringify(profile, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
    });
  }
  return profilePath;
}

function readProfile(profilesDir, profileId = 'default') {
  ensureDefaultProfile(profilesDir);
  const profilePath = path.join(profilesDir, `${profileId}.json`);
  const stored = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
  const defaults = createDefaultProfile();
  return {
    ...defaults,
    ...stored,
    reaction_words: normalizeReactionWords(
      stored.reaction_words != null ? stored.reaction_words : defaults.reaction_words,
    ),
    score_volume_weight: stored.score_volume_weight ?? defaults.score_volume_weight,
    score_transcript_weight: stored.score_transcript_weight ?? defaults.score_transcript_weight,
    score_lexicon_weight: stored.score_lexicon_weight ?? defaults.score_lexicon_weight,
    score_gap_weight: stored.score_gap_weight ?? defaults.score_gap_weight,
    score_dsp_weight: stored.score_dsp_weight ?? defaults.score_dsp_weight,
    auto_select_top_n: stored.auto_select_top_n ?? defaults.auto_select_top_n,
    score_gap_lookback_sec: stored.score_gap_lookback_sec ?? defaults.score_gap_lookback_sec,
  };
}

function normalizeAnalysisTracks(tracks) {
  return [...(tracks || [])]
    .map((track) => Number(track))
    .filter((track) => Number.isInteger(track) && track >= 1 && track <= 8)
    .sort((left, right) => left - right);
}

function requireNumber(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    throw new Error(`${label} は数値で指定してください`);
  }
  return number;
}

function validateAndNormalizeProfilePatch(current, patch = {}) {
  const next = { ...current };

  if (patch.name != null) {
    const name = String(patch.name).trim();
    if (!name) {
      throw new Error('プロファイル名を入力してください');
    }
    next.name = name;
  }

  if (patch.analysis_audio_tracks != null) {
    const tracks = normalizeAnalysisTracks(patch.analysis_audio_tracks);
    if (tracks.length === 0) {
      throw new Error('解析対象トラックを1つ以上選んでください');
    }
    next.analysis_audio_tracks = tracks;
  }

  if (patch.track_labels != null) {
    next.track_labels = normalizeTrackLabels(patch.track_labels);
  }

  if (patch.track_names != null) {
    next.track_names = normalizeTrackNames(patch.track_names);
  }

  if (patch.track_colors != null) {
    next.track_colors = normalizeTrackColors(patch.track_colors);
  }

  if (patch.track_initial_prompts != null) {
    next.track_initial_prompts = normalizeTrackInitialPrompts(patch.track_initial_prompts);
  }

  if (patch.track_haas_enrollments != null) {
    next.track_haas_enrollments = normalizeTrackHaasEnrollments(patch.track_haas_enrollments);
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'expected_audio_track_count')) {
    if (patch.expected_audio_track_count === null || patch.expected_audio_track_count === '') {
      next.expected_audio_track_count = null;
    } else {
      const expected = requireNumber(patch.expected_audio_track_count, '想定トラック本数');
      if (!Number.isInteger(expected) || expected < 1 || expected > 16) {
        throw new Error('想定トラック本数は1〜16の整数、または未設定にしてください');
      }
      next.expected_audio_track_count = expected;
    }
  }

  const volume = patch.volume_threshold_dbfs != null
    ? requireNumber(patch.volume_threshold_dbfs, '音量閾値')
    : Number(next.volume_threshold_dbfs);
  const silence = patch.silence_threshold_dbfs != null
    ? requireNumber(patch.silence_threshold_dbfs, '沈黙閾値')
    : Number(next.silence_threshold_dbfs);
  if (volume < -100 || volume > 0) {
    throw new Error('音量閾値は -100〜0 dBFS で指定してください');
  }
  if (silence < -100 || silence > 0) {
    throw new Error('沈黙閾値は -100〜0 dBFS で指定してください');
  }
  if (silence > volume) {
    throw new Error('沈黙閾値は音量閾値以下にしてください');
  }
  next.volume_threshold_dbfs = volume;
  next.silence_threshold_dbfs = silence;

  const numericFields = [
    ['silence_min_duration_sec', '沈黙除外秒数', 0],
    ['candidate_min_sec', '候補最小尺', 1],
    ['candidate_max_sec', '候補最大尺', 1],
    ['merge_gap_sec', 'マージ間隔', 0],
    ['pad_before_sec', '開始前余白', 0],
    ['pad_after_sec', '終了後余白', 0],
    ['transcript_short_penalty_chars', '短文減点文字数', 0],
    ['crosstalk_min_overlap_sec', 'クロストーク最小重なり', 0],
    ['crosstalk_min_db_gap', 'クロストーク最小音量差', 0],
  ];
  for (const [key, label, min] of numericFields) {
    if (patch[key] != null) {
      const value = requireNumber(patch[key], label);
      if (value < min) {
        throw new Error(`${label} は ${min} 以上にしてください`);
      }
      next[key] = value;
    }
  }

  if (patch.crosstalk_filter_enabled != null) {
    next.crosstalk_filter_enabled = patch.crosstalk_filter_enabled === true
      || patch.crosstalk_filter_enabled === 'true'
      || patch.crosstalk_filter_enabled === 1
      || patch.crosstalk_filter_enabled === '1';
  }

  if (patch.crosstalk_mode != null) {
    const mode = String(patch.crosstalk_mode).trim().toLowerCase();
    if (mode !== 'strict' && mode !== 'loose') {
      throw new Error('クロストークモードは strict / loose のいずれかにしてください');
    }
    next.crosstalk_mode = mode;
  }

  if (patch.candidate_display_limit != null) {
    const limit = requireNumber(patch.candidate_display_limit, '表示上限');
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error('表示上限は1件以上の整数にしてください');
    }
    next.candidate_display_limit = limit;
  }

  if (patch.auto_select_top_n != null) {
    const limit = requireNumber(patch.auto_select_top_n, '自動採用件数');
    if (!Number.isInteger(limit) || limit < 0) {
      throw new Error('自動採用件数は0以上の整数にしてください');
    }
    next.auto_select_top_n = limit;
  }

  if (patch.score_gap_lookback_sec != null) {
    const lookback = requireNumber(patch.score_gap_lookback_sec, '緩急lookback秒');
    if (lookback < 0) {
      throw new Error('緩急lookback秒は0以上にしてください');
    }
    next.score_gap_lookback_sec = lookback;
  }

  if (patch.reaction_words != null) {
    next.reaction_words = normalizeReactionWords(patch.reaction_words);
  }

  let volumeWeight = patch.score_volume_weight != null
    ? requireNumber(patch.score_volume_weight, '音量スコア重み')
    : Number(next.score_volume_weight ?? 0.30);
  let transcriptWeight = patch.score_transcript_weight != null
    ? requireNumber(patch.score_transcript_weight, 'テキストスコア重み')
    : Number(next.score_transcript_weight ?? 0.10);
  let lexiconWeight = patch.score_lexicon_weight != null
    ? requireNumber(patch.score_lexicon_weight, '辞書スコア重み')
    : Number(next.score_lexicon_weight ?? 0.30);
  let gapWeight = patch.score_gap_weight != null
    ? requireNumber(patch.score_gap_weight, '緩急スコア重み')
    : Number(next.score_gap_weight ?? 0.15);
  let dspWeight = patch.score_dsp_weight != null
    ? requireNumber(patch.score_dsp_weight, 'DSPスコア重み')
    : Number(next.score_dsp_weight ?? 0.15);
  if (
    volumeWeight < 0
    || transcriptWeight < 0
    || lexiconWeight < 0
    || gapWeight < 0
    || dspWeight < 0
  ) {
    throw new Error('スコア重みは0以上にしてください');
  }
  const weightSum = volumeWeight + transcriptWeight + lexiconWeight + gapWeight + dspWeight;
  if (weightSum <= 0) {
    throw new Error('スコア重みの合計が0です');
  }
  // 仕様 §7.2: 保存時に合計1へ正規化
  next.score_volume_weight = volumeWeight / weightSum;
  next.score_transcript_weight = transcriptWeight / weightSum;
  next.score_lexicon_weight = lexiconWeight / weightSum;
  next.score_gap_weight = gapWeight / weightSum;
  next.score_dsp_weight = dspWeight / weightSum;

  if (Number(next.candidate_min_sec) > Number(next.candidate_max_sec)) {
    throw new Error('候補最小尺は最大尺以下にしてください');
  }

  return next;
}

function writeProfile(profilesDir, profile) {
  ensureDefaultProfile(profilesDir);
  if (!profile?.id) {
    throw new Error('profile.id が必要です');
  }
  const profilePath = path.join(profilesDir, `${profile.id}.json`);
  const next = {
    ...profile,
    analysis_audio_tracks: normalizeAnalysisTracks(profile.analysis_audio_tracks),
    track_labels: normalizeTrackLabels(profile.track_labels),
    track_names: normalizeTrackNames(profile.track_names),
    track_colors: normalizeTrackColors(profile.track_colors),
    track_initial_prompts: normalizeTrackInitialPrompts(profile.track_initial_prompts),
    track_haas_enrollments: normalizeTrackHaasEnrollments(profile.track_haas_enrollments),
  };
  fs.writeFileSync(profilePath, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

function updateAnalysisTracks(profilesDir, {
  profileId = 'default',
  analysis_audio_tracks,
  track_labels,
  track_names,
  track_colors,
} = {}) {
  return updateProfile(profilesDir, {
    profileId,
    analysis_audio_tracks,
    track_labels,
    track_names,
    track_colors,
  });
}

function updateProfile(profilesDir, patch = {}) {
  const profileId = patch.profileId || 'default';
  const current = readProfile(profilesDir, profileId);
  const next = validateAndNormalizeProfilePatch(current, patch);
  return writeProfile(profilesDir, next);
}

function resetProfileToDefaults(profilesDir, profileId = 'default') {
  const current = readProfile(profilesDir, profileId);
  const defaults = createDefaultProfile();
  return writeProfile(profilesDir, {
    ...defaults,
    id: current.id || profileId,
    name: current.name || defaults.name,
    builtin: Boolean(current.builtin),
  });
}

function listProfiles(profilesDir) {
  ensureDefaultProfile(profilesDir);
  return fs.readdirSync(profilesDir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => {
      const id = path.basename(name, '.json');
      try {
        const profile = JSON.parse(
          fs.readFileSync(path.join(profilesDir, name), 'utf8'),
        );
        return {
          id: profile.id || id,
          name: profile.name || id,
          builtin: Boolean(profile.builtin),
        };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((left, right) => {
      if (left.id === 'default') return -1;
      if (right.id === 'default') return 1;
      return String(left.name).localeCompare(String(right.name), 'ja');
    });
}

function createProfileId() {
  return `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function createProfile(profilesDir, { name = null, fromId = 'default' } = {}) {
  ensureDefaultProfile(profilesDir);
  const sourceId = fromId || 'default';
  const source = readProfile(profilesDir, sourceId);
  const id = createProfileId();
  const displayName = String(name || `${source.name || sourceId} のコピー`).trim()
    || '新しいプロファイル';
  return writeProfile(profilesDir, {
    ...source,
    id,
    name: displayName,
    builtin: false,
  });
}

function deleteProfile(profilesDir, profileId, { defaultProfileId = 'default' } = {}) {
  if (!profileId || profileId === 'default') {
    throw new Error('既定プロファイル（default）は削除できません');
  }
  const profilePath = path.join(profilesDir, `${profileId}.json`);
  if (!fs.existsSync(profilePath)) {
    throw new Error('プロファイルが見つかりません');
  }
  const profile = readProfile(profilesDir, profileId);
  if (profile.builtin) {
    throw new Error('組み込みプロファイルは削除できません');
  }
  if (profileId === defaultProfileId) {
    throw new Error(
      '取り込み既定に設定中のプロファイルは削除できません。先に別プロファイルを既定にしてください',
    );
  }
  fs.unlinkSync(profilePath);
  return { ok: true, deleted: profileId };
}

function buildSettingsSnapshot(profile, exportConfig, whisperConfig) {
  return {
    analysis_audio_tracks: [...(profile.analysis_audio_tracks || [])],
    track_labels: { ...(profile.track_labels || {}) },
    track_names: normalizeTrackNames(profile.track_names),
    track_colors: normalizeTrackColors(profile.track_colors),
    expected_audio_track_count: profile.expected_audio_track_count ?? null,
    volume_threshold_dbfs: profile.volume_threshold_dbfs,
    silence_threshold_dbfs: profile.silence_threshold_dbfs,
    silence_min_duration_sec: profile.silence_min_duration_sec,
    candidate_min_sec: profile.candidate_min_sec,
    candidate_max_sec: profile.candidate_max_sec,
    merge_gap_sec: profile.merge_gap_sec,
    pad_before_sec: profile.pad_before_sec,
    pad_after_sec: profile.pad_after_sec,
    candidate_display_limit: profile.candidate_display_limit,
    auto_select_top_n: profile.auto_select_top_n ?? 10,
    transcript_short_penalty_chars: profile.transcript_short_penalty_chars,
    score_volume_weight: profile.score_volume_weight,
    score_transcript_weight: profile.score_transcript_weight,
    score_lexicon_weight: profile.score_lexicon_weight ?? 0.30,
    score_gap_weight: profile.score_gap_weight ?? 0.15,
    score_dsp_weight: profile.score_dsp_weight ?? 0.15,
    score_gap_lookback_sec: profile.score_gap_lookback_sec ?? 1.5,
    reaction_words: normalizeReactionWords(profile.reaction_words),
    crosstalk_filter_enabled: profile.crosstalk_filter_enabled !== false,
    crosstalk_mode: profile.crosstalk_mode === 'loose' ? 'loose' : 'strict',
    crosstalk_min_overlap_sec: profile.crosstalk_min_overlap_sec ?? 0.15,
    crosstalk_min_db_gap: profile.crosstalk_min_db_gap ?? 8.0,
    track_initial_prompts: normalizeTrackInitialPrompts(profile.track_initial_prompts),
    track_haas_enrollments: normalizeTrackHaasEnrollments(profile.track_haas_enrollments),
    export: {
      audio_export_mode: exportConfig.audio_export_mode,
      video_encode_mode: exportConfig.video_encode_mode,
      aspect_ratio: exportConfig.aspect_ratio,
      crop_mode: exportConfig.crop_mode,
    },
    whisper: {
      backend: whisperConfig.backend,
      model: whisperConfig.model,
      language: whisperConfig.language,
      model_path: whisperConfig.model_path || null,
      device: whisperConfig.device || 'auto',
      compute_type: whisperConfig.compute_type || 'auto',
      vad_filter: whisperConfig.vad_filter !== false,
      vad_threshold: Number(whisperConfig.vad_threshold ?? 0.5),
      word_timestamps: whisperConfig.word_timestamps !== false,
      hallucination_silence_threshold: Number(
        whisperConfig.hallucination_silence_threshold ?? 2.0,
      ),
      initial_prompt: whisperConfig.initial_prompt == null
        ? ''
        : String(whisperConfig.initial_prompt),
      haas_vocabulary: (() => {
        const { normalizeHaasVocabulary } = require('./whisper-models');
        return normalizeHaasVocabulary(whisperConfig.haas_vocabulary);
      })(),
      haas_mode: whisperConfig.haas_mode == null || whisperConfig.haas_mode === ''
        ? null
        : String(whisperConfig.haas_mode),
      haas_python: whisperConfig.haas_python || null,
      haas_repo: whisperConfig.haas_repo || null,
    },
  };
}

module.exports = {
  createDefaultProfile,
  ensureDefaultProfile,
  readProfile,
  writeProfile,
  updateAnalysisTracks,
  updateProfile,
  resetProfileToDefaults,
  listProfiles,
  createProfile,
  deleteProfile,
  createProfileId,
  validateAndNormalizeProfilePatch,
  buildSettingsSnapshot,
  normalizeTrackColors,
  normalizeTrackNames,
  normalizeTrackLabels,
  normalizeTrackInitialPrompts,
  normalizeTrackHaasEnrollments,
  normalizeReactionWords,
  reactionWordsToText,
  defaultReactionWords,
  resolveTrackColor,
  defaultColorForTrack,
  DEFAULT_TRACK_PALETTE,
};
