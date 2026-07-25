const { spawnSync } = require('node:child_process');

/**
 * プロセスとその子孫を終了する（F20）。
 * Windows は taskkill /T、それ以外は子 PID を辿ってから本体を SIGKILL。
 */
function killProcessTree(pid, {
  platform = process.platform,
  spawnSyncFn = spawnSync,
  killFn = (targetPid, signal) => process.kill(targetPid, signal),
} = {}) {
  const numericPid = Number(pid);
  if (!Number.isInteger(numericPid) || numericPid <= 0) {
    return { ok: false, reason: 'invalid_pid' };
  }

  if (platform === 'win32') {
    const result = spawnSyncFn(
      'taskkill',
      ['/pid', String(numericPid), '/T', '/F'],
      { windowsHide: true, encoding: 'utf8' },
    );
    return {
      ok: result.status === 0 || result.status === 128,
      status: result.status,
      stderr: result.stderr || '',
    };
  }

  // 直接の子を先に落とす（孤児 FFmpeg を減らす）
  try {
    spawnSyncFn('pkill', ['-KILL', '-P', String(numericPid)], {
      encoding: 'utf8',
    });
  } catch {
    // pkill が無い環境は本体だけ
  }

  try {
    killFn(numericPid, 'SIGKILL');
    return { ok: true };
  } catch (error) {
    if (error && error.code === 'ESRCH') {
      return { ok: true, reason: 'already_gone' };
    }
    return { ok: false, error: error.message || String(error) };
  }
}

function isCancelError(error) {
  if (!error) return false;
  if (error.code === 'cancelled' || error.code === 'aborted') return true;
  const message = String(error.message || error);
  return /cancelled|canceled|aborted/i.test(message);
}

module.exports = {
  killProcessTree,
  isCancelError,
};
