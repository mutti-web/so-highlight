const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const {
  listSelectableModels,
  isSelectableModel,
  isAllowedModel,
  resolveModelPath,
  wizardDefaultModel,
  isCohereModel,
  migrateRetiredAsrModel,
  isHaasModel,
  isHaasInstallEnabled,
  resolveHaasHfId,
  normalizeHaasVocabulary,
  haasVocabularyToText,
} = require('../src/main/whisper-models');

test('selectable models include whisper and haas', () => {
  const ids = listSelectableModels().map((item) => item.id);
  assert.deepEqual(ids, [
    'large-v3-turbo',
    'large-v3',
    'base',
    'tiny',
    'haas-ja-v1.5',
  ]);
  assert.equal(isSelectableModel('small'), false);
  assert.equal(isSelectableModel('cohere-transcribe-2.0'), false);
  assert.equal(isAllowedModel('small'), true);
  assert.equal(wizardDefaultModel(), 'base');
  assert.equal(
    resolveModelPath(path.join('models'), 'large-v3-turbo'),
    path.join('models', 'large-v3-turbo'),
  );
  assert.equal(isCohereModel('cohere-transcribe-2.0'), true);
  assert.equal(migrateRetiredAsrModel('cohere-transcribe-2.0-nano'), 'haas-ja-v1.5');
  assert.equal(migrateRetiredAsrModel('base'), 'base');
  assert.equal(isHaasModel('haas-ja-v1.5'), true);
  assert.equal(isHaasInstallEnabled(), true);
  assert.equal(resolveHaasHfId('haas-ja-v1.5'), 'third-intelligence/Haas-ja-v1.5-ONNX');
  const haas = listSelectableModels().find((item) => item.id === 'haas-ja-v1.5');
  assert.notEqual(haas?.disabled, true);
});

test('haas vocabulary normalizes text lines and defaults', () => {
  const fromText = normalizeHaasVocabulary('話者甲=話者甲\n話者乙=話者乙,rom\nApex=エイペックス');
  assert.equal(fromText.length, 3);
  assert.equal(fromText[0].text, '話者甲');
  assert.deepEqual(fromText[1].readings, ['rom']); // 表記と同じ読みは落とす
  assert.equal(fromText[2].text, 'Apex');
  assert.deepEqual(fromText[2].readings, ['エイペックス']);
  const defaults = normalizeHaasVocabulary(null);
  assert.ok(defaults.some((item) => item.text === '話者甲'));
  assert.ok(defaults.some((item) => item.text === '話者乙'));
  const text = haasVocabularyToText(defaults);
  assert.match(text, /話者甲/);
  assert.match(text, /話者乙/);
});
