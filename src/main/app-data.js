const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_HAAS_VOCABULARY } = require('./whisper-models');

const APP_DIRECTORIES = [
  'profiles',
  'jobs',
  'models',
  'cache',
  'logs',
  'enrollments',
  'venvs',
  'vendor',
];

function createDefaultConfig({ outputDir }) {
  return {
    schema_version: 1,
    setup: {
      completed: false,
      completed_at: null,
      ffmpeg_ok: false,
      sidecar_ok: false,
      whisper_model: null,
      whisper_model_path: null,
    },
    watch: {
      enabled: false,
      folder: null,
      extensions: ['mkv', 'mp4', 'mov'],
      recursive: false,
      ingest_existing_on_startup: false,
      file_ready_poll_sec: 5,
      file_ready_stable_checks: 2,
      file_ready_timeout_sec: 1800,
      default_profile_id: 'default',
    },
    performance: {
      max_concurrent_analyze: 1,
      max_concurrent_transcribe: 1,
      max_concurrent_export: 1,
      process_priority: 'low',
      cache_max_bytes: 10 * 1024 * 1024 * 1024,
    },
    export: {
      output_dir: outputDir,
      filename_template: '{source_stem}_{start}_{end}_{index}.{source_ext}',
      audio_export_mode: 'copy_all',
      audio_export_tracks: [],
      video_encode_mode: 'reencode',
      video_codec: 'libx264',
      video_encoder: 'auto',
      video_crf: 18,
      video_cq: 19,
      video_preset: 'medium',
      video_encoder_fallback: true,
      aspect_ratio: 'source',
      target_size_16x9: '1920x1080',
      target_size_9x16: '1080x1920',
      crop_mode: 'center',
      export_overwrite: 'rename',
      save_transcript_file: false,
      transcript_file_ext: 'srt',
      resolve_fps: 60,
      export_resolve_markers: true,
      export_ass_clip: true,
      export_ass_source: true,
      export_full_srt: true,
      export_full_csv: false,
    },
    whisper: {
      backend: 'local',
      model: 'base',
      language: 'ja',
      device: 'auto',
      compute_type: 'auto',
      vad_filter: true,
      vad_threshold: 0.5,
      word_timestamps: true,
      hallucination_silence_threshold: 2.0,
      initial_prompt:
        'ゲーム実況の会話です。感嘆詞：あ、えっ、やばい、マジ、うそ。表記統一：笑、草。',
      haas_vocabulary: DEFAULT_HAAS_VOCABULARY.map((item) => ({
        text: item.text,
        readings: [...(item.readings || [])],
      })),
      haas_mode: null,
      api_enabled: false,
      api_key_ref: null,
    },
    ui: {
      show_runtime_monitor: true,
    },
    highlight_description: {
      format: 'synopsis',
      enabled: true,
      id_prefix: true,
      max_chars: 40,
    },
    privacy: {
      store_transcript_in_job: true,
      log_full_paths: false,
    },
  };
}

function initializeAppData({ appDataDir, outputDir }) {
  fs.mkdirSync(appDataDir, { recursive: true });
  for (const directory of APP_DIRECTORIES) {
    fs.mkdirSync(path.join(appDataDir, directory), { recursive: true });
  }

  const { ensureDefaultProfile } = require('./profiles');
  ensureDefaultProfile(path.join(appDataDir, 'profiles'));

  const configPath = path.join(appDataDir, 'config.json');
  if (!fs.existsSync(configPath)) {
    const config = createDefaultConfig({ outputDir });
    fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
    });
  }

  return {
    appDataDir,
    configPath,
    directories: Object.fromEntries(
      APP_DIRECTORIES.map((directory) => [
        directory,
        path.join(appDataDir, directory),
      ]),
    ),
  };
}

module.exports = {
  APP_DIRECTORIES,
  createDefaultConfig,
  initializeAppData,
};
