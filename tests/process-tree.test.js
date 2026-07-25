const assert = require('node:assert/strict');
const test = require('node:test');
const { killProcessTree, isCancelError } = require('../src/main/process-tree');

test('killProcessTree uses taskkill /T on Windows', () => {
  const calls = [];
  const result = killProcessTree(4242, {
    platform: 'win32',
    spawnSyncFn: (cmd, args) => {
      calls.push({ cmd, args });
      return { status: 0, stderr: '' };
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(calls[0], {
    cmd: 'taskkill',
    args: ['/pid', '4242', '/T', '/F'],
  });
});

test('killProcessTree kills pid on non-Windows', () => {
  const killed = [];
  const result = killProcessTree(77, {
    platform: 'darwin',
    spawnSyncFn: () => ({ status: 0 }),
    killFn: (pid, signal) => {
      killed.push({ pid, signal });
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(killed, [{ pid: 77, signal: 'SIGKILL' }]);
});

test('isCancelError detects cancelled codes', () => {
  const error = new Error('Analysis cancelled');
  error.code = 'cancelled';
  assert.equal(isCancelError(error), true);
  assert.equal(isCancelError(new Error('boom')), false);
});
