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
  {
    id: 'haas-ja-v1.5',
    label: 'Haas-ja-v1.5（準備中・ONNX予定）',
    engine: 'haas',
    experimental: true,
    // NeMo 直 pip はシステム Python を壊しうるため無効。ONNX+専用venv で再有効化する
    disabled: true,
    disabledReason: 'ONNX 経路の実装・スモーク比較が終わるまで導入を停止しています',
  },
];

/** Haas 導入・推論を有効にするまで false（システム Python への誤 pip 防止） */
const HAAS_INSTALL_ENABLED = false;

const LEGACY_MODEL_IDS = new Set(['small']);

const SELECTABLE_IDS = new Set(WHISPER_MODELS.map((item) => item.id));

const COHERE_HF_IDS = {
  'cohere-transcribe-2.0-nano': 'CohereLabs/cohere-transcribe-2.0-nano',
  'cohere-transcribe-2.0': 'CohereLabs/cohere-transcribe-2.0',
};

const HAAS_HF_IDS = {
  'haas-ja-v1.5': 'third-intelligence/Haas-ja-v1.5',
};

const DEFAULT_HAAS_VOCABULARY = [
  { text: '話者甲', readings: ['話者甲'] },
  { text: '話者乙', readings: ['話者乙', 'rom'] },
];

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

function isHaasModel(modelId) {
  const id = String(modelId || '').trim();
  return Boolean(HAAS_HF_IDS[id])
    || id.startsWith('haas-ja')
    || id.startsWith('third-intelligence/Haas-ja');
}

function isHaasInstallEnabled() {
  return HAAS_INSTALL_ENABLED === true;
}

function getModelMeta(modelId) {
  const id = String(modelId || '').trim();
  return WHISPER_MODELS.find((item) => item.id === id) || null;
}

function resolveHaasHfId(modelId) {
  const id = String(modelId || '').trim();
  if (HAAS_HF_IDS[id]) {
    return HAAS_HF_IDS[id];
  }
  if (id.startsWith('third-intelligence/')) {
    return id;
  }
  throw new Error(`未知の Haas モデル: ${modelId}`);
}

function normalizeHaasVocabulary(raw) {
  if (raw == null) {
    return DEFAULT_HAAS_VOCABULARY.map((item) => ({
      text: item.text,
      readings: [...(item.readings || [])],
    }));
  }
  let items = raw;
  if (typeof raw === 'string') {
    items = raw.split(/\r?\n/).map((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) {
        return null;
      }
      if (trimmed.includes('=') || trimmed.includes('＝')) {
        const sep = trimmed.includes('＝') ? '＝' : '=';
        const [text, readings = ''] = trimmed.split(sep);
        return {
          text: String(text || '').trim(),
          readings: readings
            .replace(/[、，]/g, ',')
            .split(',')
            .map((part) => part.trim())
            .filter(Boolean),
        };
      }
      return { text: trimmed, readings: [] };
    }).filter(Boolean);
  }
  if (!Array.isArray(items)) {
    return [];
  }
  const words = [];
  for (const item of items) {
    if (typeof item === 'string') {
      const text = item.trim();
      if (text) {
        words.push({ text, readings: [] });
      }
      continue;
    }
    if (!item || typeof item !== 'object') {
      continue;
    }
    const text = String(item.text || '').trim();
    if (!text) {
      continue;
    }
    let readings = item.readings || [];
    if (typeof readings === 'string') {
      readings = [readings];
    }
    words.push({
      text,
      readings: (Array.isArray(readings) ? readings : [])
        .map((part) => String(part || '').trim())
        .filter((part) => part && part !== text)
        .slice(0, 5),
    });
    if (words.length >= 100) {
      break;
    }
  }
  return words;
}

function haasVocabularyToText(raw) {
  return normalizeHaasVocabulary(raw).map((item) => {
    if (!item.readings || item.readings.length === 0) {
      return item.text;
    }
    return `${item.text}=${item.readings.join(',')}`;
  }).join('\n');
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
  HAAS_HF_IDS,
  DEFAULT_HAAS_VOCABULARY,
  listSelectableModels,
  isSelectableModel,
  isAllowedModel,
  isCohereModel,
  resolveCohereHfId,
  isHaasModel,
  isHaasInstallEnabled,
  getModelMeta,
  HAAS_INSTALL_ENABLED,
  resolveHaasHfId,
  normalizeHaasVocabulary,
  haasVocabularyToText,
  wizardDefaultModel,
  resolveModelPath,
};
