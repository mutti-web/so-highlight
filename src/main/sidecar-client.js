const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline');
const { killProcessTree } = require('./process-tree');

class SidecarClient extends EventEmitter {
  #recentStderr = '';

  constructor({
    pythonExecutable = process.env.SO_HIGHLIGHT_PYTHON
      || (process.platform === 'win32' ? 'python' : 'python3'),
    sidecarRoot = path.resolve(__dirname, '../../sidecar'),
    requestTimeoutMs = 5_000,
    killProcessTreeFn = killProcessTree,
  } = {}) {
    super();
    this.pythonExecutable = pythonExecutable;
    this.sidecarRoot = sidecarRoot;
    this.requestTimeoutMs = requestTimeoutMs;
    this.killProcessTreeFn = killProcessTreeFn;
    this.process = null;
    this.pending = new Map();
    this.nextId = 1;
    this.#recentStderr = '';
  }

  start() {
    if (this.process) {
      return;
    }

    const pythonPath = [this.sidecarRoot, process.env.PYTHONPATH]
      .filter(Boolean)
      .join(path.delimiter);
    this.#recentStderr = '';
    this.process = spawn(
      this.pythonExecutable,
      ['-X', 'utf8', '-m', 'so_highlight_sidecar'],
      {
        cwd: this.sidecarRoot,
        env: { ...process.env, PYTHONPATH: pythonPath, PYTHONUTF8: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );

    const lines = readline.createInterface({ input: this.process.stdout });
    lines.on('line', (line) => this.#handleLine(line));
    this.process.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      this.#recentStderr = `${this.#recentStderr}${text}`.slice(-4000);
      this.emit('stderr', text);
    });
    this.process.on('error', (error) => this.#handleExit(error));
    this.process.on('exit', (code, signal) => {
      const detail = this.#recentStderr.trim();
      const base = `Sidecar exited (code=${code}, signal=${signal})`;
      this.#handleExit(new Error(detail ? `${base}: ${detail}` : base));
    });
  }

  request(command, payload = {}, { timeoutMs, onProgress, onLog } = {}) {
    this.start();
    const id = String(this.nextId++);
    const timeoutValue = timeoutMs ?? this.requestTimeoutMs;

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Sidecar request timed out: ${command}`));
      }, timeoutValue);

      this.pending.set(id, { resolve, reject, timeout, onProgress, onLog });
      this.process.stdin.write(`${JSON.stringify({ id, cmd: command, ...payload })}\n`);
    });
  }

  ping() {
    return this.request('ping');
  }

  /**
   * 実行中リクエストを中断し、プロセスツリーを落とす（F20）。
   * 次の request() で自動再起動する。
   */
  abort(reason = 'cancelled') {
    const error = new Error(
      reason === 'cancelled' || reason === 'canceled'
        ? 'Analysis cancelled'
        : String(reason || 'aborted'),
    );
    error.code = 'cancelled';

    const child = this.process;
    this.process = null;

    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();

    if (child?.pid) {
      try {
        this.killProcessTreeFn(child.pid);
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }
  }

  stop() {
    this.abort('stopped');
  }

  #handleLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      this.emit('protocol-error', new Error(`Invalid sidecar JSON: ${line}`));
      return;
    }

    const pending = this.pending.get(String(message.id));
    if (!pending) {
      this.emit('message', message);
      return;
    }

    // 途中進捗・診断ログはリクエストを完了させない
    if (message.type === 'progress') {
      try {
        pending.onProgress?.(message.progress || {});
      } catch {
        // ignore progress callback errors
      }
      return;
    }
    if (message.type === 'log') {
      try {
        pending.onLog?.({
          level: message.level || 'info',
          event: message.event || 'sidecar_log',
          data: message.data || {},
        });
      } catch {
        // ignore log callback errors
      }
      return;
    }

    clearTimeout(pending.timeout);
    this.pending.delete(String(message.id));
    if (message.ok === false) {
      pending.reject(new Error(message.error?.message || 'Sidecar request failed'));
      return;
    }
    pending.resolve(message);
  }

  #handleExit(error) {
    if (!this.process && this.pending.size === 0) {
      return;
    }
    this.process = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

module.exports = { SidecarClient };
