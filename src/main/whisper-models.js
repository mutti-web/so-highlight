/**
 * ASR モデル許可リスト（UI・IPC 共通）
 * small はレガシーのみ（新規選択不可・既存設定は読み込み可）
 */
const WHISPER_MODELS = [
  {
    id: 'large-v3-turbo',
    label: 'Large v3 Turbo（推奨・GPU向け）',
    recommended: true,
    engine: 'whisper',
  },
  {
    id: 'large-v3',
    label: 'Large v3（最高精度・重い）',
    engine: 'whisper',
  },
  {
    id: 'base',
    label: 'Base（軽量・CPU向け）',
    wizardDefault: true,
    engine: 'whisper',
  },
  {
    id: 'tiny',
    label: 'Tiny（動作確認）',
    engine: 'whisper',
  },
  {
    id: 'cohere-transcribe-2.0-nano',
    label: 'Cohere Transcribe 2 Nano（実験・軽量）',
    engine: 'cohere',
    experimental: true,
  },
  {
    id: 'cohere-transcribe-2.0',
    label: 'Cohere Transcribe 2（実験・高精度）',
    engine: 'cohere',
    experimental: true,
  },
];

const LEGACY_MODEL_IDS = new Set(['small']);

const SELECTABLE_IDS = new Set(WHISPER_MODELS.map((item) => item.id));

const COHERE_HF_IDS = {
  'cohere-transcribe-2.0-nano': 'CohereLabs/cohere-transcribe-2.0-nano',
  'cohere-transcribe-2.0': 'CohereLabs/cohere-transcribe-2.0',
};

function listSelectableModels() {
  return WHISPER_MODELS.map((item) => ({ ...item }));
}

function isSelectableModel(modelId) {
  return SELECTABLE_IDS.has(String(modelId || '').trim());
}

function isAllowedModel(modelId) {
  const id = String(modelId || '').trim();
  return isSelectableModel(id) || LEGACY_MODEL_IDS.has(id);
}

function isCohereModel(modelId) {
  const id = String(modelId || '').trim();
  return Boolean(COHERE_HF_IDS[id]) || id.startsWith('cohere-transcribe');
}

function resolveCohereHfId(modelId) {
  const id = String(modelId || '').trim();
  if (COHERE_HF_IDS[id]) {
    return COHERE_HF_IDS[id];
  }
  throw new Error(`未知の Cohere モデル: ${modelId}`);
}

function wizardDefaultModel() {
  return WHISPER_MODELS.find((item) => item.wizardDefault)?.id || 'base';
}

function resolveModelPath(modelsDir, modelName) {
  if (!modelsDir || !modelName) {
    return null;
  }
  return require('node:path').join(modelsDir, String(modelName));
}

module.exports = {
  WHISPER_MODELS,
  LEGACY_MODEL_IDS,
  COHERE_HF_IDS,
  listSelectableModels,
  isSelectableModel,
  isAllowedModel,
  isCohereModel,
  resolveCohereHfId,
  wizardDefaultModel,
  resolveModelPath,
};
