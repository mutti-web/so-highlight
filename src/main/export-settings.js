const AUDIO_EXPORT_MODES = new Set(['copy_all', 'copy_selected', 'mix_stereo']);
const ASPECT_RATIOS = new Set(['source', '16:9', '9:16']);
const CROP_MODES = new Set(['center', 'top', 'bottom']);
const EXPORT_OVERWRITE = new Set(['rename', 'overwrite']);
const VIDEO_PRESETS = new Set([
  'ultrafast',
  'superfast',
  'veryfast',
  'faster',
  'fast',
  'medium',
  'slow',
  'slower',
  'veryslow',
]);
const { VIDEO_ENCODERS } = require('./video-encoder');

function pickExportSettings(exportConfig = {}) {
  return {
    output_dir: exportConfig.output_dir || null,
    filename_template: exportConfig.filename_template
      || '{source_stem}_{start}_{end}_{index}.{source_ext}',
    audio_export_mode: exportConfig.audio_export_mode || 'copy_all',
    audio_export_tracks: normalizeExportTracks(exportConfig.audio_export_tracks),
    video_encode_mode: exportConfig.video_encode_mode || 'reencode',
    video_encoder: exportConfig.video_encoder || 'auto',
    video_codec: exportConfig.video_codec || 'libx264',
    video_crf: exportConfig.video_crf ?? 18,
    video_cq: exportConfig.video_cq ?? 19,
    video_preset: exportConfig.video_preset || 'medium',
    video_encoder_fallback: exportConfig.video_encoder_fallback !== false,
    aspect_ratio: exportConfig.aspect_ratio || 'source',
    target_size_16x9: exportConfig.target_size_16x9 || '1920x1080',
    target_size_9x16: exportConfig.target_size_9x16 || '1080x1920',
    crop_mode: CROP_MODES.has(exportConfig.crop_mode) ? exportConfig.crop_mode : 'center',
    export_overwrite: exportConfig.export_overwrite || 'rename',
    save_transcript_file: Boolean(exportConfig.save_transcript_file),
    transcript_file_ext: exportConfig.transcript_file_ext || 'srt',
    resolve_fps: Number(exportConfig.resolve_fps) > 0 ? Number(exportConfig.resolve_fps) : 60,
    export_resolve_markers: exportConfig.export_resolve_markers !== false,
    export_ass_clip: exportConfig.export_ass_clip !== false,
    export_ass_source: exportConfig.export_ass_source !== false,
    export_full_srt: exportConfig.export_full_srt !== false,
    export_full_csv: Boolean(exportConfig.export_full_csv),
  };
}

function normalizeExportTracks(tracks) {
  return [...new Set((tracks || []).map(Number))]
    .filter((track) => Number.isInteger(track) && track >= 1 && track <= 16)
    .sort((left, right) => left - right);
}

function validateAndNormalizeExportPatch(current, patch = {}) {
  const next = { ...pickExportSettings(current) };

  if (patch.output_dir != null) {
    const dir = String(patch.output_dir).trim();
    if (!dir) {
      throw new Error('出力フォルダを指定してください');
    }
    next.output_dir = dir;
  }

  if (patch.filename_template != null) {
    const template = String(patch.filename_template).trim();
    if (!template) {
      throw new Error('ファイル名テンプレートを入力してください');
    }
    if (!template.includes('{') || !template.includes('}')) {
      throw new Error('ファイル名テンプレートにはプレースホルダを含めてください');
    }
    next.filename_template = template;
  }

  if (patch.audio_export_mode != null) {
    const mode = String(patch.audio_export_mode);
    if (!AUDIO_EXPORT_MODES.has(mode)) {
      throw new Error('音声出力方式が不正です');
    }
    next.audio_export_mode = mode;
  }

  if (patch.audio_export_tracks != null) {
    if (Array.isArray(patch.audio_export_tracks)) {
      next.audio_export_tracks = normalizeExportTracks(patch.audio_export_tracks);
    } else {
      const parsed = String(patch.audio_export_tracks)
        .split(/[,，\s]+/)
        .map((part) => part.trim())
        .filter(Boolean)
        .map(Number);
      next.audio_export_tracks = normalizeExportTracks(parsed);
    }
  }

  if (patch.aspect_ratio != null) {
    const ratio = String(patch.aspect_ratio);
    if (!ASPECT_RATIOS.has(ratio)) {
      throw new Error('アスペクト比が不正です');
    }
    next.aspect_ratio = ratio;
  }

  if (patch.crop_mode != null) {
    const cropMode = String(patch.crop_mode);
    if (!CROP_MODES.has(cropMode)) {
      throw new Error('クロップ位置が不正です');
    }
    next.crop_mode = cropMode;
  }

  if (patch.export_overwrite != null) {
    const overwrite = String(patch.export_overwrite);
    if (!EXPORT_OVERWRITE.has(overwrite)) {
      throw new Error('上書き方針が不正です');
    }
    next.export_overwrite = overwrite;
  }

  if (patch.video_encoder != null) {
    const encoder = String(patch.video_encoder);
    if (!VIDEO_ENCODERS.has(encoder)) {
      throw new Error('映像エンコーダが不正です');
    }
    next.video_encoder = encoder;
  }

  if (patch.video_preset != null) {
    const preset = String(patch.video_preset);
    if (!VIDEO_PRESETS.has(preset)) {
      throw new Error('映像プリセットが不正です');
    }
    next.video_preset = preset;
  }

  if (patch.video_crf != null) {
    const crf = Number(patch.video_crf);
    if (!Number.isFinite(crf) || crf < 0 || crf > 51) {
      throw new Error('CRF は 0〜51 で指定してください');
    }
    next.video_crf = Math.round(crf);
  }

  if (patch.video_cq != null) {
    const cq = Number(patch.video_cq);
    if (!Number.isFinite(cq) || cq < 0 || cq > 51) {
      throw new Error('GPU品質 (CQ) は 0〜51 で指定してください');
    }
    next.video_cq = Math.round(cq);
  }

  if (patch.video_encoder_fallback != null) {
    next.video_encoder_fallback = Boolean(patch.video_encoder_fallback);
  }

  if (patch.save_transcript_file != null) {
    next.save_transcript_file = Boolean(patch.save_transcript_file);
  }

  if (patch.resolve_fps != null) {
    const fps = Number(patch.resolve_fps);
    if (!Number.isFinite(fps) || fps <= 0 || fps > 240) {
      throw new Error('Resolve FPS は 1〜240 で指定してください');
    }
    next.resolve_fps = fps;
  }

  if (patch.export_resolve_markers != null) {
    next.export_resolve_markers = Boolean(patch.export_resolve_markers);
  }
  if (patch.export_ass_clip != null) {
    next.export_ass_clip = Boolean(patch.export_ass_clip);
  }
  if (patch.export_ass_source != null) {
    next.export_ass_source = Boolean(patch.export_ass_source);
  }
  if (patch.export_full_srt != null) {
    next.export_full_srt = Boolean(patch.export_full_srt);
  }
  if (patch.export_full_csv != null) {
    next.export_full_csv = Boolean(patch.export_full_csv);
  }

  next.video_encode_mode = 'reencode';
  next.video_codec = next.video_encoder === 'libx264' || next.video_encoder === 'auto'
    ? 'libx264'
    : next.video_encoder;
  if (!CROP_MODES.has(next.crop_mode)) {
    next.crop_mode = 'center';
  }
  next.transcript_file_ext = 'srt';
  if (!(Number(next.resolve_fps) > 0)) {
    next.resolve_fps = 60;
  }
  if (next.export_resolve_markers == null) {
    next.export_resolve_markers = true;
  }
  if (next.export_ass_clip == null) {
    next.export_ass_clip = true;
  }
  if (next.export_ass_source == null) {
    next.export_ass_source = true;
  }
  if (next.export_full_srt == null) {
    next.export_full_srt = true;
  }
  if (next.export_full_csv == null) {
    next.export_full_csv = false;
  }

  return next;
}

module.exports = {
  AUDIO_EXPORT_MODES,
  ASPECT_RATIOS,
  CROP_MODES,
  EXPORT_OVERWRITE,
  VIDEO_PRESETS,
  pickExportSettings,
  validateAndNormalizeExportPatch,
  normalizeExportTracks,
};
