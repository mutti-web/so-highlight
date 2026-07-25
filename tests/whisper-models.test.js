const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const {
  listSelectableModels,
  isSelectableModel,
  isAllowedModel,
  resolveModelPath,
  wizardDefaultModel,
} = require('../src/main/whisper-models');

test('selectable models prefer turbo then large then base then tiny', () => {
  const ids = listSelectableModels().map((item) => item.id);
  assert.deepEqual(ids, ['large-v3-turbo', 'large-v3', 'base', 'tiny']);
  assert.equal(isSelectableModel('small'), false);
  assert.equal(isAllowedModel('small'), true);
  assert.equal(wizardDefaultModel(), 'base');
  assert.equal(
    resolveModelPath(path.join('models'), 'large-v3-turbo'),
    path.join('models', 'large-v3-turbo'),
  );
});
