const fs = require('node:fs');
const path = require('node:path');

const MAX_LOG_FILES_PER_KIND = 40;
const MAX_LOG_AGE_DAYS = 14;
const MAX_FIELD_CHARS = 2000;

function nowIso() {
  return new Date().toISOString();
}

function safeStamp(iso = nowIso()) {
  return iso.replace(/[:.]/g, '-');
}

function redactValue(value, { logFullPaths }) {
  if (logFullPaths) {
    return value;
  }
  if (typeof value !== 'string') {
    return value;
  }
  // Windows / POSIX っぽいパスは末尾ファイル名のみ残す
  if (/^[A-Za-z]:[\\/]/.test(value) || value.includes('/') || value.includes('\\')) {
    return path.basename(value.replace(/\\/g, '/'));
  }
  return value;
}

function sanitizeData(data, options) {
  if (data == null) {
    return undefined;
  }
  if (typeof data !== 'object') {
    const text = String(data);
    return text.length > MAX_FIELD_CHARS ? `${text.slice(0, MAX_FIELD_CHARS)}…` : text;
  }
  if (Array.isArray(data)) {
    return data.slice(0, 40).map((item) => sanitizeData(item, options));
  }
  const out = {};
  for (const [key, value] of Object.entries(data)) {
    if (value == null) continue;
    if (typeof value === 'string') {
      const redacted = redactValue(value, options);
      out[key] = redacted.length > MAX_FIELD_CHARS
        ? `${redacted.slice(0, MAX_FIELD_CHARS)}…`
        : redacted;
      continue;
    }
    if (typeof value === 'object') {
      out[key] = sanitizeData(value, options);
      continue;
    }
    out[key] = value;
  }
  return out;
}

function logKindFromName(name) {
  if (/^export_/i.test(name)) {
    return 'export';
  }
  if (/^analyze_/i.test(name)) {
    return 'analyze';
  }
  return null;
}

/** ファイル名末尾の safeStamp（例: 2026-07-23T00-19-32-364Z）を ms に戻す */
function timestampFromLogName(name) {
  const match = String(name).match(/_(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.jsonl$/i);
  if (!match) {
    return null;
  }
  const iso = match[1].replace(
    /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/,
    '$1T$2:$3:$4.$5Z',
  );
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function listLogFiles(logsDir) {
  if (!fs.existsSync(logsDir)) {
    return [];
  }
  return fs.readdirSync(logsDir)
    .filter((name) => /^(analyze|export)_.*\.jsonl$/i.test(name))
    .map((name) => {
      const full = path.join(logsDir, name);
      let mtime = 0;
      let size = 0;
      try {
        const st = fs.statSync(full);
        mtime = st.mtimeMs;
        size = st.size;
      } catch {
        // ignore
      }
      const fromName = timestampFromLogName(name);
      return {
        name,
        full,
        path: full,
        kind: logKindFromName(name),
        mtime: mtime || fromName || 0,
        size,
      };
    });
}

/**
 * analyze / export を種類別に整理:
 * 1) maxAgeDays 超を削除
 * 2) 新しい順に keepPerKind を超えた分を削除
 */
function pruneOldLogs(logsDir, {
  keepPerKind = MAX_LOG_FILES_PER_KIND,
  maxAgeDays = MAX_LOG_AGE_DAYS,
  nowMs = Date.now(),
} = {}) {
  if (!fs.existsSync(logsDir)) {
    return { deleted: [] };
  }
  const ageMs = Math.max(0, Number(maxAgeDays) || 0) * 24 * 60 * 60 * 1000;
  const keep = Math.max(0, Number(keepPerKind) || 0);
  const deleted = [];

  const byKind = { analyze: [], export: [] };
  for (const item of listLogFiles(logsDir)) {
    if (!item.kind || !byKind[item.kind]) {
      continue;
    }
    byKind[item.kind].push(item);
  }

  for (const kind of Object.keys(byKind)) {
    const files = byKind[kind];
    for (const item of files) {
      if (ageMs > 0 && item.mtime > 0 && (nowMs - item.mtime) > ageMs) {
        try {
          fs.unlinkSync(item.full);
          deleted.push(item.name);
        } catch {
          // ignore
        }
      }
    }

    const remaining = listLogFiles(logsDir)
      .filter((item) => item.kind === kind)
      .sort((a, b) => b.mtime - a.mtime);
    for (const item of remaining.slice(keep)) {
      try {
        fs.unlinkSync(item.full);
        deleted.push(item.name);
      } catch {
        // ignore
      }
    }
  }

  return { deleted };
}

function listAnalyzeLogs(logsDir) {
  return listLogFiles(logsDir)
    .map(({ name, path: full, mtime, size }) => ({ name, path: full, mtime, size }))
    .sort((a, b) => b.mtime - a.mtime);
}

function readLatestAnalyzeLog(logsDir) {
  const latest = listAnalyzeLogs(logsDir)[0];
  if (!latest) {
    return { ok: false, message: '診断ログがまだありません' };
  }
  const text = fs.readFileSync(latest.path, 'utf8');
  return {
    ok: true,
    name: latest.name,
    path: latest.path,
    text,
  };
}

function createJobLog({
  logsDir,
  jobId,
  kind = 'analyze',
  logFullPaths = false,
}) {
  const prefix = kind === 'export' ? 'export' : 'analyze';
  fs.mkdirSync(logsDir, { recursive: true });
  pruneOldLogs(logsDir);
  const startedAt = nowIso();
  const fileName = `${prefix}_${jobId}_${safeStamp(startedAt)}.jsonl`;
  const filePath = path.join(logsDir, fileName);
  const options = { logFullPaths: Boolean(logFullPaths) };

  const append = (level, event, data) => {
    const row = {
      ts: nowIso(),
      level,
      event,
      job_id: jobId,
    };
    const sanitized = sanitizeData(data, options);
    if (sanitized !== undefined) {
      row.data = sanitized;
    }
    fs.appendFileSync(filePath, `${JSON.stringify(row)}\n`, 'utf8');
  };

  append('info', 'log_open', { file: fileName, kind: prefix });

  return {
    fileName,
    filePath,
    info: (event, data) => append('info', event, data),
    warn: (event, data) => append('warn', event, data),
    error: (event, data) => append('error', event, data),
    close: (event = 'log_close', data) => append('info', event, data),
  };
}

function createAnalyzeLog(opts) {
  return createJobLog({ ...opts, kind: 'analyze' });
}

function createExportLog(opts) {
  return createJobLog({ ...opts, kind: 'export' });
}

module.exports = {
  MAX_LOG_FILES_PER_KIND,
  MAX_LOG_AGE_DAYS,
  createAnalyzeLog,
  createExportLog,
  createJobLog,
  listAnalyzeLogs,
  readLatestAnalyzeLog,
  pruneOldLogs,
  timestampFromLogName,
  logKindFromName,
  redactValue,
  sanitizeData,
};
