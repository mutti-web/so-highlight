const { spawn } = require('node:child_process');

function runFfprobeJson(ffprobePath, filePath, { spawnFn = spawn } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnFn(
      ffprobePath,
      [
        '-v',
        'quiet',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        filePath,
      ],
      {
        windowsHide: true,
      },
    );

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || `ffprobe exited with code ${code}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (error) {
        reject(error);
      }
    });
  });
}

function toAudioStream(stream, index) {
  return {
    index,
    title: stream.tags?.title || stream.tags?.TITLE || null,
    codec: stream.codec_name || null,
    channels: Number(stream.channels) || null,
    sample_rate: Number(stream.sample_rate) || null,
  };
}

function inspectMediaProbe(probe) {
  const videoStreams = (probe.streams || []).filter(
    (stream) => stream.codec_type === 'video',
  );
  const audioRaw = (probe.streams || []).filter(
    (stream) => stream.codec_type === 'audio',
  );

  if (videoStreams.length < 1) {
    return {
      ok: false,
      code: 'no_video_stream',
      message: '映像ストリームがありません',
    };
  }
  if (audioRaw.length < 1) {
    return {
      ok: false,
      code: 'no_audio_stream',
      message: '音声ストリームがありません',
    };
  }

  return {
    ok: true,
    media: {
      duration_sec: Number(probe.format?.duration) || null,
      video_streams: videoStreams.length,
      audio_streams: audioRaw.map((stream, offset) => (
        toAudioStream(stream, offset + 1)
      )),
    },
  };
}

async function probeMediaFile(ffprobePath, filePath, options = {}) {
  try {
    const probe = await runFfprobeJson(ffprobePath, filePath, options);
    return inspectMediaProbe(probe);
  } catch (error) {
    return {
      ok: false,
      code: 'probe_failed',
      message: error.message || 'メディア検査に失敗しました',
    };
  }
}

module.exports = {
  runFfprobeJson,
  inspectMediaProbe,
  probeMediaFile,
};
