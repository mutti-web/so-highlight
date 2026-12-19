const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  evaluateRuntime,
  installWhisperModel,
  isWhisperModelReady,
  markWhisperModelReady,
  formatWhisperInstallError,
  listInstalledWhisperModels,
  deleteWhisperModel,
} = require('../src/main/setup');

test('markWhisperModelReady creates marker file', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-setup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  assert.equal(isWhisperModelReady(root, 'base'), false);
  const marked = markWhisperModelReady(root, 'base');
  assert.equal(isWhisperModelReady(root, 'base'), true);
  assert.ok(fs.existsSync(marked.marker));
  assert.equal(fs.readFileSync(marked.marker, 'utf8').trim(), 'ok');
});

test('error marker is not treated as ready', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-setup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'base');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.ready'), 'error: No module named faster_whisper\n');
  assert.equal(isWhisperModelReady(root, 'base'), false);
});

test('installWhisperModel stub marks model ready', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-setup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const installed = await installWhisperModel({
    modelsDir: root,
    modelName: 'base',
    stub: true,
  });
  assert.equal(installed.model, 'base');
  assert.equal(isWhisperModelReady(root, 'base'), true);
});

test('evaluateRuntime reports readiness flags', () => {
  const runtime = evaluateRuntime({
    ffmpeg: { exists: true },
    ffprobe: { exists: true },
    sidecar: { ok: true },
    modelsDir: path.join(os.tmpdir(), 'missing-models'),
    whisperModel: 'base',
  });
  assert.equal(runtime.ffmpeg_ok, true);
  assert.equal(runtime.sidecar_ok, true);
  assert.equal(runtime.whisper_model_ok, false);
  assert.equal(runtime.can_analyze, true);
});

test('evaluateRuntime reuses previous python/cuda without re-probe', () => {
  const previous = {
    python_ok: true,
    python_detail: 'cached',
    python_path: 'C:\\Python314\\python.exe',
    faster_whisper_ok: true,
    cuda_ok: true,
    cuda_detail: 'CUDA cached',
    cuda_device_count: 1,
    whisper_model_ok: false,
    whisper_model_detail: 'old',
  };
  const runtime = evaluateRuntime({
    ffmpeg: { exists: true },
    ffprobe: { exists: true },
    sidecar: { ok: true },
    modelsDir: path.join(os.tmpdir(), 'missing-models'),
    whisperModel: 'base',
    previous,
  });
  assert.equal(runtime.python_detail, 'cached');
  assert.equal(runtime.cuda_detail, 'CUDA cached');
  assert.equal(runtime.whisper_model_ok, false);
  assert.equal(runtime.can_analyze, true);
});

test('formatWhisperInstallError explains missing faster_whisper', () => {
  const message = formatWhisperInstallError("error: No module named 'faster_whisper'");
  assert.match(message, /faster-whisper/);
  assert.match(message, /pip install/);
});

test('retired Cohere models stay listed and deletable', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-highlight-setup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  markWhisperModelReady(root, 'cohere-transcribe-2.0-nano');
  markWhisperModelReady(root, 'haas-ja-v1.5');

  const listed = listInstalledWhisperModels(root);
  const cohere = listed.find((item) => item.id === 'cohere-transcribe-2.0-nano');
  assert.equal(cohere?.retired, true);
  assert.equal(listed.find((item) => item.id === 'haas-ja-v1.5')?.retired, false);

  await assert.rejects(
    () => installWhisperModel({
      modelsDir: root,
      modelName: 'cohere-transcribe-2.0-nano',
      stub: true,
    }),
    /Cohere は利用できません/,
  );

  deleteWhisperModel(root, 'cohere-transcribe-2.0-nano', { currentModel: 'haas-ja-v1.5' });
  assert.equal(
    listInstalledWhisperModels(root).some((item) => item.id === 'cohere-transcribe-2.0-nano'),
    false,
  );
});
