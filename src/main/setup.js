const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const {
  isCohereModel,
  resolveCohereHfId,
  isHaasModel,
  isHaasInstallEnabled,
  resolveHaasHfId,
} = require('./whisper-models');

function modelMarkerPath(modelsDir, modelName = 'base') {
  return path.join(modelsDir, modelName, '.ready');
}

function readMarkerStatus(modelsDir, modelName = 'base') {
  const marker = modelMarkerPath(modelsDir, modelName);
  if (!fs.existsSync(marker)) {
    return { ready: false, detail: '未導入' };
  }
  const text = fs.readFileSync(marker, 'utf8').trim();
  const firstLine = text.split(/\r?\n/)[0] || '';
  if (firstLine === 'ok') {
    return { ready: true, detail: '導入済み' };
  }
  // 旧 markWhisperModelReady（ISO時刻のみ）
  if (/^\d{4}-\d{2}-\d{2}T/.test(firstLine)) {
    return { ready: true, detail: '導入済み（レガシー）' };
  }
  // 旧実装: 失敗時も .ready に例外文を書いていた
  return {
    ready: false,
    detail: firstLine || '導入マーカーが無効です',
  };
}

function isWhisperModelReady(modelsDir, modelName = 'base') {
  return readMarkerStatus(modelsDir, modelName).ready;
}

function markWhisperModelReady(modelsDir, modelName = 'base') {
  const dir = path.join(modelsDir, modelName);
  fs.mkdirSync(dir, { recursive: true });
  const marker = modelMarkerPath(modelsDir, modelName);
  fs.writeFileSync(marker, 'ok\n');
  return {
    model: modelName,
    path: dir,
    marker,
  };
}

function runPython(pythonExecutable, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonExecutable, args, { windowsHide: true });
    let stderr = '';
    let stdout = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function formatWhisperInstallError(raw) {
  const text = String(raw || '').trim();
  if (/No module named ['"]?faster_whisper['"]?/i.test(text) || /faster_whisper/i.test(text) && /No module/i.test(text)) {
    return [
      'Python に faster-whisper が入っていません。',
      'PowerShell またはコマンドプロンプトで次を実行してから、もう一度「モデルを導入」してください。',
      '',
      '  python -m pip install faster-whisper',
      '',
      `詳細: ${text}`,
    ].join('\n');
  }
  return text || 'モデル導入に失敗しました';
}

async function ensureFasterWhisper(pythonExecutable) {
  const check = await runPython(pythonExecutable, [
    '-c',
    'import faster_whisper; print("ok")',
  ]);
  if (check.code === 0) {
    return { installed: false };
  }

  const pip = await runPython(pythonExecutable, [
    '-m',
    'pip',
    'install',
    '--user',
    'faster-whisper',
  ]);
  if (pip.code !== 0) {
    const detail = (pip.stderr || pip.stdout || '').trim();
    throw new Error(formatWhisperInstallError(
      detail || "No module named 'faster_whisper'",
    ));
  }

  const recheck = await runPython(pythonExecutable, [
    '-c',
    'import faster_whisper; print("ok")',
  ]);
  if (recheck.code !== 0) {
    throw new Error(formatWhisperInstallError(
      (recheck.stderr || recheck.stdout || "No module named 'faster_whisper'").trim(),
    ));
  }
  return { installed: true };
}

async function downloadWhisperModel(pythonExecutable, modelName, modelDir) {
  const script = `
from pathlib import Path
import sys
model = sys.argv[1]
out = Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
marker = out / ".ready"
try:
    from faster_whisper import WhisperModel
    WhisperModel(model, device="cpu", compute_type="int8", download_root=str(out))
except Exception as error:
    marker.write_text("error: " + str(error) + "\\n", encoding="utf-8")
    print("install-failed", flush=True)
    raise SystemExit(1)
marker.write_text("ok\\n", encoding="utf-8")
print("ready", flush=True)
`;
  const result = await runPython(pythonExecutable, [
    '-c',
    script,
    modelName,
    modelDir,
  ]);
  if (result.code !== 0) {
    const status = readMarkerStatus(path.dirname(modelDir), path.basename(modelDir));
    // modelDir is models/base — readMarkerStatus expects modelsDir + modelName
    throw new Error(formatWhisperInstallError(
      status.detail
      || result.stderr.trim()
      || result.stdout.trim()
      || 'モデル導入に失敗しました',
    ));
  }
}

async function ensureCohereDeps(pythonExecutable) {
  const check = await runPython(pythonExecutable, [
    '-c',
    'import transformers, torch; print("ok")',
  ]);
  if (check.code === 0) {
    return { installed: false };
  }
  const pip = await runPython(pythonExecutable, [
    '-m',
    'pip',
    'install',
    '--user',
    'transformers>=5.27.0',
    'torch',
    'torchaudio',
    'huggingface_hub',
  ]);
  if (pip.code !== 0) {
    const detail = (pip.stderr || pip.stdout || '').trim();
    throw new Error(
      [
        'Cohere Transcribe 用の Python 依存の導入に失敗しました。',
        "python -m pip install 'transformers>=5.27.0' torch torchaudio huggingface_hub",
        '',
        detail || 'pip install failed',
      ].join('\n'),
    );
  }
  const recheck = await runPython(pythonExecutable, [
    '-c',
    'import transformers, torch; print("ok")',
  ]);
  if (recheck.code !== 0) {
    throw new Error((recheck.stderr || recheck.stdout || 'transformers / torch が使えません').trim());
  }
  return { installed: true };
}

async function downloadCohereModel(pythonExecutable, modelName, modelDir) {
  const hfId = resolveCohereHfId(modelName);
  const script = `
from pathlib import Path
import sys
hf_id = sys.argv[1]
out = Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
marker = out / ".ready"
try:
    from huggingface_hub import snapshot_download
    snapshot_download(repo_id=hf_id, local_dir=str(out), local_dir_use_symlinks=False)
except Exception as error:
    marker.write_text("error: " + str(error) + "\\n", encoding="utf-8")
    print("install-failed", flush=True)
    raise SystemExit(1)
marker.write_text("ok\\n", encoding="utf-8")
print("ready", flush=True)
`;
  const result = await runPython(pythonExecutable, [
    '-c',
    script,
    hfId,
    modelDir,
  ]);
  if (result.code !== 0) {
    const status = readMarkerStatus(path.dirname(modelDir), path.basename(modelDir));
    throw new Error(
      status.detail
      || result.stderr.trim()
      || result.stdout.trim()
      || 'Cohere モデル導入に失敗しました',
    );
  }
}

function haasVenvPythonPath(venvDir) {
  if (process.platform === 'win32') {
    return path.join(venvDir, 'Scripts', 'python.exe');
  }
  return path.join(venvDir, 'bin', 'python');
}

async function probePythonExecutable(cmd, args) {
  try {
    const result = await runPython(cmd, args);
    if (result.code !== 0) {
      return null;
    }
    const exe = String(result.stdout || '').trim().split(/\r?\n/)[0];
    return exe || null;
  } catch {
    return null;
  }
}

async function listWindowsPyInstalls() {
  try {
    const listed = await runPython('py', ['-0p']);
    if (listed.code === 0) {
      return String(listed.stdout || listed.stderr || '').trim();
    }
  } catch {
    // ignore
  }
  try {
    const listed = await runPython('py', ['-0']);
    if (listed.code === 0) {
      return String(listed.stdout || listed.stderr || '').trim();
    }
  } catch {
    // ignore
  }
  return '';
}

async function findHaasBootstrapPython() {
  // 推奨: 3.12 / 3.11。無ければ 3.11+（3.14 含む）を専用 venv 用に使う（システム site-packages は汚さない）
  const preferred = process.platform === 'win32'
    ? [
      { cmd: 'py', args: ['-3.12', '-c', 'import sys; print(sys.executable)'] },
      { cmd: 'py', args: ['-3.11', '-c', 'import sys; print(sys.executable)'] },
      { cmd: 'python3.12', args: ['-c', 'import sys; print(sys.executable)'] },
      { cmd: 'python3.11', args: ['-c', 'import sys; print(sys.executable)'] },
    ]
    : [
      { cmd: 'python3.12', args: ['-c', 'import sys; print(sys.executable)'] },
      { cmd: 'python3.11', args: ['-c', 'import sys; print(sys.executable)'] },
    ];
  for (const item of preferred) {
    const exe = await probePythonExecutable(item.cmd, item.args);
    if (exe) {
      return exe;
    }
  }

  const fallbacks = [];
  if (process.env.SO_HIGHLIGHT_HAAS_BOOTSTRAP_PYTHON) {
    fallbacks.push(process.env.SO_HIGHLIGHT_HAAS_BOOTSTRAP_PYTHON);
  }
  if (process.env.SO_HIGHLIGHT_PYTHON) {
    fallbacks.push(process.env.SO_HIGHLIGHT_PYTHON);
  }
  if (process.platform === 'win32') {
    fallbacks.push('python', 'py');
  } else {
    fallbacks.push('python3', 'python');
  }

  const versionScript = [
    'import sys',
    'print(sys.executable)',
    'print("%d.%d" % sys.version_info[:2])',
    'raise SystemExit(0 if sys.version_info >= (3, 11) else 2)',
  ].join('; ');

  for (const candidate of fallbacks) {
    const args = candidate === 'py'
      ? ['-c', versionScript]
      : ['-c', versionScript];
    try {
      const result = await runPython(candidate, args);
      if (result.code === 0) {
        const lines = String(result.stdout || '').trim().split(/\r?\n/);
        const exe = lines[0];
        if (exe) {
          return exe;
        }
      }
    } catch {
      // next
    }
  }

  const detected = process.platform === 'win32' ? await listWindowsPyInstalls() : '';
  throw new Error(
    [
      'Haas ONNX 用の Python（3.11 以上）が見つかりません（専用 venv の作成元）。',
      '`py -3.12` が "No suitable Python runtime found" のときは、3.12 が入っていません。',
      'Cohere 用の 3.14 はそのまま残し、Python 3.12 を追加インストールしてください。',
      'https://www.python.org/downloads/ （インストール時に py launcher を有効に）',
      '確認: py -0p',
      detected ? `\n検出された環境:\n${detected}` : '',
    ].filter(Boolean).join('\n'),
  );
}

async function ensureHaasVenv(venvDir) {
  fs.mkdirSync(venvDir, { recursive: true });
  const venvPython = haasVenvPythonPath(venvDir);
  if (!fs.existsSync(venvPython)) {
    const bootstrap = await findHaasBootstrapPython();
    const created = await runPython(bootstrap, ['-m', 'venv', venvDir]);
    if (created.code !== 0) {
      throw new Error(
        `Haas 専用 venv の作成に失敗しました。\n${(created.stderr || created.stdout || '').trim()}`,
      );
    }
  }
  if (!fs.existsSync(venvPython)) {
    throw new Error(`Haas venv の Python が見つかりません: ${venvPython}`);
  }

  const check = await runPython(venvPython, [
    '-c',
    'import onnxruntime, numpy, soundfile, huggingface_hub; print("ok")',
  ]);
  if (check.code === 0) {
    return { python: venvPython, installed: false };
  }

  const upgrade = await runPython(venvPython, ['-m', 'pip', 'install', '-U', 'pip']);
  if (upgrade.code !== 0) {
    throw new Error(`pip 更新失敗:\n${(upgrade.stderr || upgrade.stdout || '').trim()}`);
  }

  const packages = [
    'numpy',
    'soundfile',
    'huggingface_hub',
  ];
  // Windows は DirectML を優先（失敗したら cpu 版へ）
  if (process.platform === 'win32') {
    const dml = await runPython(venvPython, [
      '-m', 'pip', 'install', 'onnxruntime-directml', ...packages,
    ]);
    if (dml.code !== 0) {
      const cpu = await runPython(venvPython, [
        '-m', 'pip', 'install', 'onnxruntime', ...packages,
      ]);
      if (cpu.code !== 0) {
        throw new Error(
          [
            'Haas 専用 venv への依存導入に失敗しました（システム Python には入れていません）。',
            (cpu.stderr || cpu.stdout || dml.stderr || '').trim(),
          ].join('\n'),
        );
      }
    }
  } else {
    const cpu = await runPython(venvPython, [
      '-m', 'pip', 'install', 'onnxruntime', ...packages,
    ]);
    if (cpu.code !== 0) {
      throw new Error(
        [
          'Haas 専用 venv への依存導入に失敗しました。',
          (cpu.stderr || cpu.stdout || '').trim(),
        ].join('\n'),
      );
    }
  }

  const recheck = await runPython(venvPython, [
    '-c',
    'import onnxruntime, numpy, soundfile, huggingface_hub; print("ok")',
  ]);
  if (recheck.code !== 0) {
    throw new Error((recheck.stderr || recheck.stdout || 'Haas venv 依存が使えません').trim());
  }
  return { python: venvPython, installed: true };
}

async function ensureHaasRepo(repoDir) {
  fs.mkdirSync(path.dirname(repoDir), { recursive: true });
  if (fs.existsSync(path.join(repoDir, 'ondevice'))) {
    return { path: repoDir, cloned: false };
  }
  if (fs.existsSync(repoDir)) {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
  const git = process.env.SO_HIGHLIGHT_GIT || 'git';
  const clone = await new Promise((resolve) => {
    const child = spawn(
      git,
      ['clone', '--depth', '1', 'https://github.com/third-intelligence/Haas-ASR.git', repoDir],
      { windowsHide: true },
    );
    let stderr = '';
    let stdout = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.on('error', (error) => resolve({ code: 1, stderr: error.message, stdout }));
    child.on('close', (code) => resolve({ code: code ?? 1, stderr, stdout }));
  });
  if (clone.code !== 0 || !fs.existsSync(path.join(repoDir, 'ondevice'))) {
    throw new Error(
      [
        'Haas-ASR リポジトリの取得に失敗しました（ondevice ランナー用・NeMo は入れません）。',
        (clone.stderr || clone.stdout || '').trim(),
      ].join('\n'),
    );
  }
  return { path: repoDir, cloned: true };
}

async function downloadHaasOnnxModel(haasPython, modelName, modelDir) {
  const hfId = resolveHaasHfId(modelName);
  const script = `
from pathlib import Path
import sys
hf_id = sys.argv[1]
out = Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
marker = out / ".ready"
try:
    from huggingface_hub import snapshot_download
    snapshot_download(
        repo_id=hf_id,
        local_dir=str(out),
        local_dir_use_symlinks=False,
        allow_patterns=["Haas-ja-v1.5-int8/*", "README.md"],
    )
except Exception as error:
    marker.write_text("error: " + str(error) + "\\n", encoding="utf-8")
    print("install-failed", flush=True)
    raise SystemExit(1)
cfg = out / "Haas-ja-v1.5-int8" / "config.json"
if not cfg.is_file():
    marker.write_text("error: Haas-ja-v1.5-int8/config.json missing\\n", encoding="utf-8")
    raise SystemExit(1)
marker.write_text("ok\\n", encoding="utf-8")
print("ready", flush=True)
`;
  const result = await runPython(haasPython, ['-c', script, hfId, modelDir]);
  if (result.code !== 0) {
    const status = readMarkerStatus(path.dirname(modelDir), path.basename(modelDir));
    throw new Error(
      status.detail
      || result.stderr.trim()
      || result.stdout.trim()
      || 'Haas ONNX モデル導入に失敗しました',
    );
  }
}

async function installWhisperModel({
  modelsDir,
  modelName = 'base',
  pythonExecutable = process.platform === 'win32' ? 'python' : 'python3',
  haasVenvDir = null,
  haasRepoDir = null,
  stub = process.env.SO_HIGHLIGHT_WHISPER_STUB === '1',
}) {
  if (stub) {
    return markWhisperModelReady(modelsDir, modelName);
  }

  const modelDir = path.join(modelsDir, modelName);

  if (isHaasModel(modelName)) {
    if (!isHaasInstallEnabled()) {
      throw new Error('Haas-ja-v1.5 の導入は無効です。');
    }
    if (!haasVenvDir || !haasRepoDir) {
      throw new Error('Haas 導入には専用 venv / vendor パスが必要です。');
    }
    // システム Python（Cohere）には一切 pip しない
    const venv = await ensureHaasVenv(haasVenvDir);
    await ensureHaasRepo(haasRepoDir);
    await downloadHaasOnnxModel(venv.python, modelName, modelDir);
  } else if (isCohereModel(modelName)) {
    await ensureCohereDeps(pythonExecutable);
    await downloadCohereModel(pythonExecutable, modelName, modelDir);
  } else {
    await ensureFasterWhisper(pythonExecutable);
    await downloadWhisperModel(pythonExecutable, modelName, modelDir);
  }

  if (!isWhisperModelReady(modelsDir, modelName)) {
    const status = readMarkerStatus(modelsDir, modelName);
    throw new Error(formatWhisperInstallError(status.detail));
  }

  return {
    model: modelName,
    path: modelDir,
    marker: modelMarkerPath(modelsDir, modelName),
    haas_python: isHaasModel(modelName) ? haasVenvPythonPath(haasVenvDir) : null,
    haas_repo: isHaasModel(modelName) ? haasRepoDir : null,
  };
}

function resolvePythonExecutable() {
  return process.env.SO_HIGHLIGHT_PYTHON
    || (process.platform === 'win32' ? 'python' : 'python3');
}

/** Python / CUDA の spawnSync プローブは重いので短時間キャッシュする（UI 固まり対策） */
const PROBE_CACHE_TTL_MS = 120_000;
const probeCache = {
  python: new Map(), // executable -> { at, value }
  cuda: new Map(),
};

function invalidateRuntimeProbeCache() {
  probeCache.python.clear();
  probeCache.cuda.clear();
}

function readProbeCache(map, key) {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > PROBE_CACHE_TTL_MS) {
    map.delete(key);
    return null;
  }
  return hit.value;
}

function writeProbeCache(map, key, value) {
  map.set(key, { at: Date.now(), value });
  return value;
}

function probePythonEnvironment(
  pythonExecutable = resolvePythonExecutable(),
  { force = false } = {},
) {
  const executable = pythonExecutable || resolvePythonExecutable();
  if (!force) {
    const cached = readProbeCache(probeCache.python, executable);
    if (cached) {
      return cached;
    }
  }
  try {
    const version = spawnSync(
      executable,
      ['-c', 'import sys; print(sys.executable); print(sys.version.split()[0])'],
      { encoding: 'utf8', windowsHide: true, timeout: 8000 },
    );
    if (version.status !== 0) {
      return writeProbeCache(probeCache.python, executable, {
        ok: false,
        executable,
        detail: (version.stderr || version.stdout || 'Python を実行できません').trim(),
        faster_whisper_ok: false,
      });
    }
    const lines = String(version.stdout || '').trim().split(/\r?\n/);
    const pythonPath = lines[0] || executable;
    const pythonVersion = lines[1] || null;
    const fw = spawnSync(
      executable,
      ['-c', 'import faster_whisper; print("ok")'],
      { encoding: 'utf8', windowsHide: true, timeout: 8000 },
    );
    const fasterOk = fw.status === 0;
    return writeProbeCache(probeCache.python, executable, {
      ok: true,
      executable: pythonPath,
      version: pythonVersion,
      faster_whisper_ok: fasterOk,
      detail: fasterOk
        ? `Python ${pythonVersion || ''} / faster-whisper あり`.trim()
        : `Python ${pythonVersion || ''} / faster-whisper 未導入`.trim(),
    });
  } catch (error) {
    return writeProbeCache(probeCache.python, executable, {
      ok: false,
      executable,
      detail: error.message || 'Python を検出できません',
      faster_whisper_ok: false,
    });
  }
}

function probeCudaAvailability(
  pythonExecutable = resolvePythonExecutable(),
  { force = false } = {},
) {
  const executable = pythonExecutable || resolvePythonExecutable();
  if (!force) {
    const cached = readProbeCache(probeCache.cuda, executable);
    if (cached) {
      return cached;
    }
  }
  // 日本語は Node 側で組み立てる（Windows の -c / stdout 文字化け回避）
  const script = [
    'import json, os',
    'out={"ok":False,"device_count":0,"types":[],"cublas_ok":None,"code":"no_cuda"}',
    'try:',
    '  import ctranslate2',
    '  n=int(ctranslate2.get_cuda_device_count())',
    '  out["device_count"]=n',
    '  if n<=0:',
    '    out["code"]="no_device"',
    '  else:',
    '    try:',
    '      types=sorted(ctranslate2.get_supported_compute_types("cuda"))',
    '      out["types"]=[str(t) for t in types]',
    '      if not types:',
    '        out["code"]="empty_types"',
    '      else:',
    '        cublas_ok=True',
    '        if os.name=="nt":',
    '          import ctypes',
    '          cublas_ok=False',
    '          for name in ("cublas64_12.dll","cublas64_11.dll"):',
    '            try:',
    '              ctypes.WinDLL(name)',
    '              cublas_ok=True',
    '              out["cublas_dll"]=name',
    '              break',
    '            except OSError:',
    '              pass',
    '        out["cublas_ok"]=cublas_ok',
    '        if cublas_ok:',
    '          out["ok"]=True',
    '          out["code"]="ok"',
    '        else:',
    '          out["code"]="no_cublas"',
    '    except Exception as e:',
    '      out["code"]="types_error"',
    '      out["error"]=str(e)',
    'except Exception as e:',
    '  out["code"]="probe_error"',
    '  out["error"]=str(e)',
    'print(json.dumps(out, ensure_ascii=True))',
  ].join('\n');

  const formatDetail = (parsed) => {
    const n = Number(parsed.device_count) || 0;
    const types = Array.isArray(parsed.types) ? parsed.types.join(',') : '';
    const dll = parsed.cublas_dll || '';
    switch (parsed.code) {
      case 'ok':
        return `CUDA 利用可 (${n} / ${types}${dll ? ` / ${dll}` : ''})`;
      case 'no_device':
        return 'CUDA デバイスなし';
      case 'empty_types':
        return 'CUDA デバイスはあるが compute_types 空（cuBLAS/cuDNN 不足の可能性）';
      case 'no_cublas':
        return 'CUDA デバイスはあるが cublas64_12.dll なし。CUDA 12 cuBLAS を PATH へ';
      case 'types_error':
        return `compute_types 失敗: ${parsed.error || ''}`;
      case 'probe_error':
        return parsed.error || 'CUDA プローブ失敗';
      default:
        return 'CUDA 未検出';
    }
  };

  try {
    const result = spawnSync(
      executable,
      ['-X', 'utf8', '-c', script],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 12000,
        env: {
          ...process.env,
          PYTHONUTF8: '1',
          PYTHONIOENCODING: 'utf-8',
        },
      },
    );
    const line = String(result.stdout || '').trim().split(/\r?\n/).filter(Boolean).at(-1) || '{}';
    let parsed = {};
    try {
      parsed = JSON.parse(line);
    } catch {
      parsed = { ok: false, device_count: 0, code: 'probe_error', error: line || 'CUDA プローブ失敗' };
    }
    return writeProbeCache(probeCache.cuda, executable, {
      ok: Boolean(parsed.ok),
      device_count: Number(parsed.device_count) || 0,
      detail: formatDetail(parsed),
      compute_types: parsed.types || [],
      cublas_ok: parsed.cublas_ok,
    });
  } catch (error) {
    return writeProbeCache(probeCache.cuda, executable, {
      ok: false,
      device_count: 0,
      detail: error.message || 'CUDA プローブ失敗',
      compute_types: [],
      cublas_ok: null,
    });
  }
}

function listInstalledWhisperModels(modelsDir) {
  if (!modelsDir || !fs.existsSync(modelsDir)) {
    return [];
  }
  return fs.readdirSync(modelsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const status = readMarkerStatus(modelsDir, entry.name);
      return {
        id: entry.name,
        ready: status.ready,
        detail: status.detail,
        path: path.join(modelsDir, entry.name),
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

function deleteWhisperModel(modelsDir, modelName, { currentModel } = {}) {
  const name = String(modelName || '').trim();
  if (!name) {
    throw new Error('削除するモデル名が必要です');
  }
  if (currentModel && name === String(currentModel)) {
    throw new Error('選択中のモデルは削除できません。別のモデルに切り替えてから削除してください');
  }
  const modelDir = path.join(modelsDir, name);
  if (!fs.existsSync(modelDir)) {
    throw new Error(`モデルが見つかりません: ${name}`);
  }
  fs.rmSync(modelDir, { recursive: true, force: true });
  return { ok: true, deleted: name };
}

function evaluateRuntime({
  ffmpeg,
  ffprobe,
  sidecar,
  modelsDir,
  whisperModel = 'base',
  pythonExecutable = resolvePythonExecutable(),
  refreshProbes = false,
  previous = null,
} = {}) {
  const whisper = readMarkerStatus(modelsDir, whisperModel);
  // モデル切替などでは Python/CUDA の再プローブを避け、マーカーだけ更新する
  if (
    !refreshProbes
    && previous
    && Object.prototype.hasOwnProperty.call(previous, 'python_ok')
  ) {
    return {
      ...previous,
      ffmpeg_ok: Boolean(ffmpeg?.exists),
      ffprobe_ok: Boolean(ffprobe?.exists),
      sidecar_ok: Boolean(sidecar?.ok),
      whisper_model_ok: whisper.ready,
      whisper_model_detail: whisper.detail,
      can_analyze: Boolean(ffmpeg?.exists && ffprobe?.exists && sidecar?.ok),
    };
  }
  const python = probePythonEnvironment(pythonExecutable, { force: refreshProbes });
  const cuda = python.ok
    ? probeCudaAvailability(python.executable || pythonExecutable, { force: refreshProbes })
    : { ok: false, device_count: 0, detail: 'Python 未検出のため CUDA 未確認' };
  return {
    ffmpeg_ok: Boolean(ffmpeg?.exists),
    ffprobe_ok: Boolean(ffprobe?.exists),
    sidecar_ok: Boolean(sidecar?.ok),
    python_ok: Boolean(python.ok),
    python_detail: python.detail,
    python_path: python.executable || null,
    faster_whisper_ok: Boolean(python.faster_whisper_ok),
    whisper_model_ok: whisper.ready,
    whisper_model_detail: whisper.detail,
    cuda_ok: Boolean(cuda.ok),
    cuda_detail: cuda.detail,
    cuda_device_count: cuda.device_count || 0,
    can_analyze: Boolean(ffmpeg?.exists && ffprobe?.exists && sidecar?.ok),
  };
}

module.exports = {
  modelMarkerPath,
  isWhisperModelReady,
  markWhisperModelReady,
  installWhisperModel,
  evaluateRuntime,
  invalidateRuntimeProbeCache,
  readMarkerStatus,
  formatWhisperInstallError,
  ensureFasterWhisper,
  resolvePythonExecutable,
  probePythonEnvironment,
  probeCudaAvailability,
  listInstalledWhisperModels,
  deleteWhisperModel,
  haasVenvPythonPath,
  findHaasBootstrapPython,
};
