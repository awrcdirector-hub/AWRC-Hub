const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDeliveryStore } = require('../notification-delivery');
function fixture(t, send) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awrc-delivery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let time = Date.now();
  const file = path.join(dir, '.history.json');
  return { file, store: createDeliveryStore(file, send, () => time), advance: ms => time += ms };
}
const target = (name, endpoint) => ({ userName: name, subscription: { endpoint } });
function input(targets = [target('A', 'https://push.example/a')]) {
  return { key: 'session:a:cutoff', payload: { app: 'training-signup', title: 'Training', body: 'Please respond' }, recipients: ['A'], targets, ttl: 3600 };
}
test('no devices is failure and can recover after registration', async t => {
  const f = fixture(t, async () => ({}));
  const empty = await f.store.send(input([]));
  assert.equal(empty.ok, false); assert.equal(empty.sent, 0); assert.deepEqual(empty.missingRecipients, ['A']);
  assert.equal((await f.store.send(input())).ok, true);
});
test('provider acceptance is not phone receipt, and duplicates survive restart', async t => {
  let calls = 0;
  const f = fixture(t, async () => { calls++; });
  await f.store.send(input());
  assert.equal(f.store.history()[0].devices[0].receivedAt, undefined);
  const restarted = createDeliveryStore(f.file, async () => { calls++; });
  await restarted.send(input());
  assert.equal(calls, 1);
});
test('partial device failure retries only the failed endpoint', async t => {
  const calls = []; let failing = true;
  const f = fixture(t, async (sub, payload, options) => {
    calls.push(sub.endpoint); assert.equal(options.urgency, 'high'); assert.ok(options.TTL > 0);
    if (sub.endpoint.endsWith('/b') && failing) throw Object.assign(Error('busy'), { statusCode: 503 });
  });
  const job = input([target('A', 'https://push.example/a'), target('A', 'https://push.example/b')]);
  assert.equal((await f.store.send(job)).ok, false);
  await f.store.send(job); assert.equal(calls.length, 2);
  f.advance(61000); failing = false;
  assert.equal((await f.store.send(job)).ok, true);
  assert.deepEqual(calls, ['https://push.example/a', 'https://push.example/b', 'https://push.example/b']);
});
test('recipient coverage is required even with successful devices', async t => {
  const f = fixture(t, async () => {});
  const result = await f.store.send({ ...input(), recipients: ['A', 'B'] });
  assert.equal(result.ok, false); assert.deepEqual(result.missingRecipients, ['B']);
});
test('expired endpoints are returned for cleanup and are never retried', async t => {
  let calls = 0;
  const f = fixture(t, async () => { calls++; throw Object.assign(Error('expired'), { statusCode: 410 }); });
  assert.deepEqual((await f.store.send(input())).expiredEndpoints, ['https://push.example/a']);
  f.advance(61000); await f.store.send(input()); assert.equal(calls, 1);
});
test('429 retry-after is respected', async t => {
  let calls = 0;
  const f = fixture(t, async () => { calls++; throw Object.assign(Error('busy'), { statusCode: 429, headers: { 'retry-after': '600' } }); });
  await f.store.send(input()); f.advance(61000); await f.store.send(input()); assert.equal(calls, 1);
  f.advance(600000); await f.store.send(input()); assert.equal(calls, 2);
});
test('acknowledgements are authenticated, monotonic, and preserve concurrent sends', async t => {
  const payloads = []; let release;
  const f = fixture(t, async (sub, payload) => { payloads.push(JSON.parse(payload)); await new Promise(resolve => { release = resolve; }); });
  const sending = f.store.send(input());
  while (!release) await new Promise(resolve => setImmediate(resolve));
  const delivery = payloads[0].delivery;
  assert.equal(f.store.acknowledge({ ...delivery, token: 'wrong', stage: 'displayed' }), false);
  assert.equal(f.store.acknowledge({ ...delivery, stage: 'clicked' }), true);
  release(); await sending;
  f.store.acknowledge({ ...delivery, stage: 'received' });
  const history = f.store.history()[0];
  assert.ok(history.devices[0].acceptedAt); assert.ok(history.devices[0].receivedAt); assert.ok(history.devices[0].displayedAt); assert.ok(history.devices[0].clickedAt);
  assert.equal(history.devices[0].token, undefined); assert.equal(history.devices[0].endpointHash, undefined);
});
test('concurrent duplicate requests only push once; changed content is rejected', async t => {
  let calls = 0; const f = fixture(t, async () => { calls++; });
  await Promise.all([f.store.send(input()), f.store.send(input())]); assert.equal(calls, 1);
  await assert.rejects(f.store.send({ ...input(), payload: { ...input().payload, body: 'changed' } }), /reused/);
});
test('expired notifications are not retried', async t => {
  let calls = 0; const f = fixture(t, async () => { calls++; throw Error('offline'); });
  await f.store.send(input()); f.advance(3600001); await f.store.send(input()); assert.equal(calls, 1);
});
test('corrupt ledger fails closed before sending', async t => {
  let calls = 0; const f = fixture(t, async () => { calls++; });
  fs.writeFileSync(f.file, 'broken'); await assert.rejects(f.store.send(input())); assert.equal(calls, 0);
});
