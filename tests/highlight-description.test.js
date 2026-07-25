const assert = require('node:assert/strict');
const test = require('node:test');
const {
  attachHighlightDescriptions,
  buildHighlightDescription,
  truncateSynopsis,
  validateHighlightDescriptionPatch,
} = require('../src/main/highlight-description');

const sampleCandidate = {
  id: 'c01',
  transcripts: [
    { track: 2, label: 'マイク1', text: 'きたきた' },
    { track: 3, label: 'マイク2', text: ' ナイス ' },
  ],
};

test('buildHighlightDescription uses synopsis by default with id prefix', () => {
  const description = buildHighlightDescription(sampleCandidate);
  assert.equal(description.format, 'synopsis');
  assert.equal(description.source, 'whisper_transcripts');
  assert.equal(description.text, 'c01: きたきた');
});

test('buildHighlightDescription supports first_utterance and labeled_lines', () => {
  assert.equal(
    buildHighlightDescription(sampleCandidate, { format: 'first_utterance' }).text,
    'c01: きたきた',
  );
  assert.equal(
    buildHighlightDescription(sampleCandidate, { format: 'labeled_lines' }).text,
    'c01: [マイク1] きたきた / [マイク2] ナイス',
  );
});

test('buildHighlightDescription can omit id prefix', () => {
  const description = buildHighlightDescription(sampleCandidate, {
    format: 'stub_joined',
    idPrefix: false,
  });
  assert.equal(description.text, 'きたきた ナイス');
});

test('truncateSynopsis shortens long japanese text', () => {
  const long = 'あ'.repeat(80);
  const truncated = truncateSynopsis(long, 20);
  assert.ok(truncated.endsWith('…'));
  assert.ok(truncated.length <= 21);
});

test('attachHighlightDescriptions adds description to each candidate', () => {
  const candidates = attachHighlightDescriptions([
    {
      id: 'c01',
      transcripts: [{ text: 'hello' }],
    },
    {
      id: 'c02',
      transcripts: [],
    },
  ]);
  assert.equal(candidates[0].description.text, 'c01: hello');
  assert.equal(candidates[1].description.text, 'c02:');
});

test('validateHighlightDescriptionPatch rejects unknown format', () => {
  assert.throws(
    () => validateHighlightDescriptionPatch({}, { format: 'unknown' }),
    /未対応/,
  );
});
