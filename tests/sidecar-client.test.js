const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { SidecarClient } = require('../src/main/sidecar-client');

test('exchanges a ping over JSON Lines', async (t) => {
  const client = new SidecarClient({
    sidecarRoot: path.resolve(__dirname, '../sidecar'),
  });
  t.after(() => client.stop());

  const response = await client.ping();

  assert.equal(response.ok, true);
  assert.equal(response.version, '0.1.0');
  assert.match(response.id, /^\d+$/);
});

test('rejects unsupported sidecar commands', async (t) => {
  const client = new SidecarClient({
    sidecarRoot: path.resolve(__dirname, '../sidecar'),
  });
  t.after(() => client.stop());

  await assert.rejects(
    client.request('not-implemented'),
    /Unsupported command: not-implemented/,
  );
});
