/**
 * Whisper モデル許可リスト（UI・IPC 共通）
 * small はレガシーのみ（新規選択不可・既存設定は読み込み可）
 */
const WHISPER_MODELS = [
  {
    id: 'large-v3-turbo',
    label: 'Large v3 Turbo（推奨・GPU向け）',
    recommended: true,
  },
  {
    id: 'large-v3',
    label: 'Large v3（最高精度・重い）',
  },
  {
    id: 'base',
    label: 'Base（軽量・CPU向け）',
    wizardDefault: true,
  },
  {
    id: 'tiny',
    label: 'Tiny（動作確認）',
  },
];

const LEGACY_MODEL_IDS = new Set(['small']);

const SELECTABLE_IDS = new Set(WHISPER_MODELS.map((item) => item.id));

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
  listSelectableModels,
  isSelectableModel,
  isAllowedModel,
  wizardDefaultModel,
  resolveModelPath,
};
