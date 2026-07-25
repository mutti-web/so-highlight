const { spawn } = require('node:child_process');

const GPU_ENCODERS = ['h264_nvenc', 'h264_qsv', 'h264_amf'];
const VIDEO_ENCODERS = new Set(['libx264', 'auto', ...GPU_ENCODERS]);

const encoderCache = new Map();

function mapNvencPreset(x264Preset) {
  const preset = String(x264Preset || 'medium');
  if (['ultrafast', 'superfast', 'veryfast'].includes(preset)) {
    return 'p1';
  }
  if (['faster', 'fast'].includes(preset)) {
    return 'p3';
  }
  if (preset === 'medium') {
    return 'p4';
  }
  if (preset === 'slow') {
    return 'p5';
  }
  if (['slower', 'veryslow'].includes(preset)) {
    return 'p7';
  }
  return 'p4';
}

function listHardwareEncoders(ffmpegPath, {
  spawnFn = spawn,
  cache = encoderCache,
} = {}) {
  if (!ffmpegPath) {
    return Promise.resolve([]);
  }
  if (cache.has(ffmpegPath)) {
    return Promise.resolve(cache.get(ffmpegPath));
  }

  return new Promise((resolve) => {
    const child = spawnFn(ffmpegPath, ['-hide_banner', '-encoders'], {
      windowsHide: true,
    });
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.on('error', () => resolve([]));
    child.on('close', () => {
      const found = GPU_ENCODERS.filter((name) => (
        new RegExp(`\\b${name}\\b`).test(stdout)
      ));
      cache.set(ffmpegPath, found);
      resolve(found);
    });
  });
}

function resolveVideoEncoder(exportConfig = {}, availableGpuEncoders = []) {
  const preferred = exportConfig.video_encoder || 'auto';
  if (preferred === 'libx264') {
    return 'libx264';
  }
  if (preferred === 'auto') {
    for (const candidate of GPU_ENCODERS) {
      if (availableGpuEncoders.includes(candidate)) {
        return candidate;
      }
    }
    return 'libx264';
  }
  if (VIDEO_ENCODERS.has(preferred)) {
    return preferred;
  }
  return 'libx264';
}

function isGpuEncoder(encoder) {
  return GPU_ENCODERS.includes(encoder);
}

function buildVideoEncodeArgs(encoder, exportConfig = {}) {
  const codec = encoder || 'libx264';
  if (codec === 'libx264') {
    return [
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      String(exportConfig.video_crf ?? 18),
      '-preset',
      exportConfig.video_preset || 'medium',
    ];
  }

  const cq = String(exportConfig.video_cq ?? exportConfig.video_crf ?? 19);
  if (codec === 'h264_nvenc') {
    return [
      '-c:v',
      'h264_nvenc',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      mapNvencPreset(exportConfig.video_preset),
      '-rc',
      'vbr',
      '-cq',
      cq,
      '-b:v',
      '0',
    ];
  }
  if (codec === 'h264_qsv') {
    return [
      '-c:v',
      'h264_qsv',
      '-pix_fmt',
      'yuv420p',
      '-global_quality',
      cq,
    ];
  }
  if (codec === 'h264_amf') {
    return [
      '-c:v',
      'h264_amf',
      '-pix_fmt',
      'yuv420p',
      '-rc',
      'cqp',
      '-qp_i',
      cq,
      '-qp_p',
      cq,
    ];
  }
  return [
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-crf',
    String(exportConfig.video_crf ?? 18),
    '-preset',
    exportConfig.video_preset || 'medium',
  ];
}

module.exports = {
  GPU_ENCODERS,
  VIDEO_ENCODERS,
  mapNvencPreset,
  listHardwareEncoders,
  resolveVideoEncoder,
  isGpuEncoder,
  buildVideoEncodeArgs,
};
