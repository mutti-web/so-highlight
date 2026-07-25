const assert = require('node:assert/strict');
const test = require('node:test');
const { inspectMediaProbe } = require('../src/main/media-probe');

test('accepts multi-audio mkv probe payloads', () => {
  const result = inspectMediaProbe({
    format: { duration: '120.5' },
    streams: [
      { codec_type: 'video', codec_name: 'h264' },
      { codec_type: 'audio', codec_name: 'aac', channels: 2, sample_rate: '48000', tags: { title: 'desk' } },
      { codec_type: 'audio', codec_name: 'aac', channels: 2, sample_rate: '48000', tags: { title: 'mic1' } },
      { codec_type: 'audio', codec_name: 'aac', channels: 2, sample_rate: '48000' },
    ],
  });

  assert.equal(result.ok, true);
  assert.equal(result.media.video_streams, 1);
  assert.equal(result.media.audio_streams.length, 3);
  assert.equal(result.media.audio_streams[0].index, 1);
  assert.equal(result.media.audio_streams[1].title, 'mic1');
});

test('rejects media without audio', () => {
  const result = inspectMediaProbe({
    streams: [{ codec_type: 'video', codec_name: 'h264' }],
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'no_audio_stream');
});
