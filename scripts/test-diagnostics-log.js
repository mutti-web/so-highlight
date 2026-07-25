const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createAnalyzeLog,
  readLatestAnalyzeLog,
  redactValue,
} = require('../src/main/diagnostics-log');

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assert failed');
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'so-diag-'));
const log = createAnalyzeLog({ logsDir: tmp, jobId: 'job1', logFullPaths: false });
log.info('transcribe_end', {
  path: 'C:\\\\Users\\\\me\\\\video.mkv',
  elapsed_ms: 1234,
  audio_sec: 45,
});
log.close();

const latest = readLatestAnalyzeLog(tmp);
assert(latest.ok, latest.message);
assert(latest.text.includes('transcribe_end'), 'missing event');
assert(latest.text.includes('video.mkv'), 'basename missing');
assert(!latest.text.includes('Users'), 'full path leaked');
assert(redactValue('/tmp/foo/bar.wav', { logFullPaths: false }) === 'bar.wav');

console.log('diagnostics-log ok');
