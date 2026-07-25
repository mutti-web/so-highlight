const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  MAX_LOG_AGE_DAYS,
  MAX_LOG_FILES_PER_KIND,
  pruneOldLogs,
  timestampFromLogName,
} = require('../src/main/diagnostics-log');

test('timestampFromLogName parses safeStamp filenames', () => {
  const ms = timestampFromLogName('export_abc_2026-07-23T00-19-32-364Z.jsonl');
  assert.equal(ms, Date.parse('2026-07-23T00:19:32.364Z'));
});

test('pruneOldLogs deletes by age and per-kind count', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'so-diag-prune-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const now = Date.parse('2026-07-23T12:00:00.000Z');
  const day = 24 * 60 * 60 * 1000;

  const touch = (name, ageDays) => {
    const full = path.join(root, name);
    fs.writeFileSync(full, '{}\n');
    const mtime = new Date(now - ageDays * day);
    fs.utimesSync(full, mtime, mtime);
  };

  // analyze: 1 old (age), 3 recent → keep 2 → delete oldest of remaining
  touch('analyze_a_2026-06-01T00-00-00-000Z.jsonl', 30);
  touch('analyze_b_2026-07-20T00-00-00-000Z.jsonl', 3);
  touch('analyze_c_2026-07-21T00-00-00-000Z.jsonl', 2);
  touch('analyze_d_2026-07-22T00-00-00-000Z.jsonl', 1);

  // export: 5 recent with keep=2 → delete 3 oldest
  touch('export_e1_2026-07-18T00-00-00-000Z.jsonl', 5);
  touch('export_e2_2026-07-19T00-00-00-000Z.jsonl', 4);
  touch('export_e3_2026-07-20T00-00-00-000Z.jsonl', 3);
  touch('export_e4_2026-07-21T00-00-00-000Z.jsonl', 2);
  touch('export_e5_2026-07-22T00-00-00-000Z.jsonl', 1);

  const result = pruneOldLogs(root, {
    keepPerKind: 2,
    maxAgeDays: MAX_LOG_AGE_DAYS,
    nowMs: now,
  });

  assert.ok(result.deleted.includes('analyze_a_2026-06-01T00-00-00-000Z.jsonl'));
  const analyzeLeft = fs.readdirSync(root).filter((n) => n.startsWith('analyze_')).sort();
  const exportLeft = fs.readdirSync(root).filter((n) => n.startsWith('export_')).sort();
  assert.deepEqual(analyzeLeft, [
    'analyze_c_2026-07-21T00-00-00-000Z.jsonl',
    'analyze_d_2026-07-22T00-00-00-000Z.jsonl',
  ]);
  assert.deepEqual(exportLeft, [
    'export_e4_2026-07-21T00-00-00-000Z.jsonl',
    'export_e5_2026-07-22T00-00-00-000Z.jsonl',
  ]);
  assert.equal(MAX_LOG_FILES_PER_KIND, 40);
  assert.equal(MAX_LOG_AGE_DAYS, 14);
});
