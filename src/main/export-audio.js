/**
 * 書き出し音声の map / filter 計画。
 * トラック番号は 1 始まり（FFprobe / 設定と同じ）。
 */

function normalizeExportTracks(tracks) {
  return [...new Set((tracks || []).map(Number))]
    .filter((track) => Number.isInteger(track) && track >= 1 && track <= 16)
    .sort((left, right) => left - right);
}

/**
 * @returns {{
 *   kind: string,
 *   tracks: number[],
 *   mapArgs: string[],
 *   filterComplex: string|null,
 *   preferCopy: boolean,
 * }}
 */
function buildExportAudioPlan(exportConfig = {}) {
  const mode = exportConfig.audio_export_mode || 'copy_all';
  const tracks = normalizeExportTracks(exportConfig.audio_export_tracks);

  if (mode === 'copy_all') {
    return {
      kind: 'copy_all',
      tracks: [],
      mapArgs: ['-map', '0:a?'],
      filterComplex: null,
      preferCopy: true,
    };
  }

  if (mode === 'copy_selected') {
    if (tracks.length === 0) {
      // 未指定は安全側で全トラック
      return {
        kind: 'copy_all',
        tracks: [],
        mapArgs: ['-map', '0:a?'],
        filterComplex: null,
        preferCopy: true,
      };
    }
    return {
      kind: 'copy_selected',
      tracks,
      mapArgs: tracks.flatMap((track) => ['-map', `0:a:${track - 1}?`]),
      filterComplex: null,
      preferCopy: true,
    };
  }

  // mix_stereo
  const mixTracks = tracks.length > 0 ? tracks : [1];
  if (mixTracks.length === 1) {
    return {
      kind: 'mix_stereo',
      tracks: mixTracks,
      mapArgs: ['-map', `0:a:${mixTracks[0] - 1}?`],
      filterComplex: null,
      preferCopy: false,
    };
  }
  const inputs = mixTracks.map((track) => `[0:a:${track - 1}]`).join('');
  return {
    kind: 'mix_stereo',
    tracks: mixTracks,
    mapArgs: ['-map', '[aout]'],
    filterComplex:
      `${inputs}amix=inputs=${mixTracks.length}:duration=longest:dropout_transition=0,`
      + 'aformat=sample_fmts=fltp:channel_layouts=stereo[aout]',
    preferCopy: false,
  };
}

module.exports = {
  normalizeExportTracks,
  buildExportAudioPlan,
};
