const fs = require('node:fs');
const path = require('node:path');

class JobStore {
  constructor(jobsDir) {
    this.jobsDir = jobsDir;
    fs.mkdirSync(jobsDir, { recursive: true });
  }

  #pathFor(jobId) {
    return path.join(this.jobsDir, `${jobId}.json`);
  }

  list() {
    const files = fs
      .readdirSync(this.jobsDir)
      .filter((name) => name.endsWith('.json'))
      .sort();
    return files.map((name) => this.read(path.basename(name, '.json')));
  }

  read(jobId) {
    return JSON.parse(fs.readFileSync(this.#pathFor(jobId), 'utf8'));
  }

  write(job) {
    const filePath = this.#pathFor(job.id);
    const next = {
      ...job,
      timestamps: {
        ...(job.timestamps || {}),
        updated_at: new Date().toISOString(),
      },
    };
    fs.writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`);
    return next;
  }

  exists(jobId) {
    return fs.existsSync(this.#pathFor(jobId));
  }

  delete(jobId) {
    const filePath = this.#pathFor(jobId);
    if (!fs.existsSync(filePath)) {
      return false;
    }
    fs.unlinkSync(filePath);
    return true;
  }

  findBySourceKey({ path: sourcePath, size_bytes, mtime_ms }) {
    return this.list().find((job) => (
      job.source?.path === sourcePath
      && job.source?.size_bytes === size_bytes
      && job.source?.mtime_ms === mtime_ms
    ));
  }
}

module.exports = { JobStore };
