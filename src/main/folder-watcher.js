const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

class FolderWatcher extends EventEmitter {
  constructor({
    folder,
    extensions,
    onCandidate,
    recursive = false,
    pollMs = 1500,
    ingestExisting = false,
  }) {
    super();
    this.folder = folder;
    this.extensions = new Set(extensions.map((value) => value.toLowerCase()));
    this.onCandidate = onCandidate;
    this.recursive = recursive;
    this.pollMs = pollMs;
    this.ingestExisting = Boolean(ingestExisting);
    this.known = new Set();
    this.watcher = null;
    this.pollTimer = null;
    this.closed = false;
  }

  start() {
    if (!fs.existsSync(this.folder)) {
      throw new Error(`監視フォルダが存在しません: ${this.folder}`);
    }

    // 既定では起動時点の既存ファイルを取り込み対象外にする（仕様 §3.2）
    if (!this.ingestExisting) {
      for (const filePath of this.#listFiles()) {
        this.known.add(filePath);
      }
    }

    this.watcher = fs.watch(this.folder, { recursive: this.recursive }, () => {
      this.#scan();
    });
    this.pollTimer = setInterval(() => this.#scan(), this.pollMs);
    if (this.ingestExisting) {
      this.#scan();
    }
  }

  stop() {
    this.closed = true;
    this.watcher?.close();
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
    }
  }

  #listFiles() {
    const entries = fs.readdirSync(this.folder, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      if (!entry.isFile()) {
        continue;
      }
      const fullPath = path.join(this.folder, entry.name);
      const extension = path.extname(entry.name).replace(/^\./, '').toLowerCase();
      if (this.extensions.has(extension)) {
        files.push(fullPath);
      }
    }
    return files;
  }

  #scan() {
    if (this.closed) {
      return;
    }
    for (const filePath of this.#listFiles()) {
      if (this.known.has(filePath)) {
        continue;
      }
      this.known.add(filePath);
      Promise.resolve(this.onCandidate(filePath)).catch((error) => {
        this.emit('error', error);
      });
    }
  }
}

module.exports = { FolderWatcher };
