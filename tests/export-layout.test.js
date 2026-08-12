const assert = require('node:assert/strict');
const test = require('node:test');
const {
  slugifyTrackName,
  sanitizeExportTitle,
  resolveTrackName,
  resolveUniqueTrackNames,
  highlightClipBaseName,
  resolveJobExportRoot,
} = require('../src/main/export-layout');

test('slugifyTrackName keeps ascii and drops japanese', () => {
  assert.equal(slugifyTrackName('mic1'), 'mic1');
  assert.equal(slugifyTrackName('Mic_2'), 'mic_2');
  assert.equal(slugifyTrackName('マイク1'), null);
  assert.equal(slugifyTrackName('  '), null);
});

test('resolveTrackName prefers explicit name then fallback tN', () => {
  assert.equal(resolveTrackName(2, {
    trackNames: { 2: 'mic1' },
    trackLabels: { 2: 'マイク1' },
  }), 'mic1');
  assert.equal(resolveTrackName(2, {
    trackLabels: { 2: 'マイク1' },
  }), 't2');
});

test('resolveUniqueTrackNames disambiguates collisions', () => {
  const map = resolveUniqueTrackNames([2, 3], {
    trackNames: { 2: 'mic', 3: 'mic' },
  });
  assert.equal(map.get(2), 'mic');
  assert.equal(map.get(3), 'mic_2');
});

test('sanitizeExportTitle strips invalid path chars', () => {
  assert.equal(sanitizeExportTitle('  a/b:c*  '), 'a_b_c_');
  assert.equal(sanitizeExportTitle(''), 'untitled');
});

test('highlightClipBaseName includes index and start clock', () => {
  assert.equal(highlightClipBaseName(1, 75), '01_00-01-15');
});

test('resolveJobExportRoot nests title folder', () => {
  const result = resolveJobExportRoot('/out', {
    export_title: 'My Stream',
    source: { path: '/rec/foo.mkv' },
  });
  assert.equal(result.title, 'My Stream');
  assert.match(result.rootDir, /My Stream$/);
  assert.match(result.highlightDir, /My Stream[/\\]highlight$/);
});
