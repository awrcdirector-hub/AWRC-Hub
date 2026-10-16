const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
function setup({ displayFails = false, offline = false } = {}) {
  const handlers = {}, cache = new Map(), acknowledgements = [], displayed = [], opened = [];
  const context = { URL, Request, Response, AbortSignal, Date, Promise,
    caches: { open: async () => ({ put: async (key, value) => cache.set(key.url, await value.text()), keys: async () => [...cache.keys()].map(url => new Request(url)), match: async key => new Response(cache.get(key.url)), delete: async key => cache.delete(key.url) }) },
    fetch: async (url, options) => { if (offline) throw Error('offline'); acknowledgements.push(JSON.parse(options.body)); return new Response('{}'); },
    self: { location: { origin: 'https://awrc-hub.onrender.com' }, addEventListener: (name, fn) => handlers[name] = fn,
      registration: { showNotification: async (title, options) => { if (displayFails) throw Error('display failed'); displayed.push(options); } },
      clients: { matchAll: async () => [], openWindow: async url => opened.push(url) } },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../service-worker.js'), 'utf8'), context);
  async function dispatch(name, extra) { const pending = []; handlers[name]({ ...extra, waitUntil: promise => pending.push(promise) }); return Promise.allSettled(pending); }
  return { dispatch, cache, acknowledgements, displayed, opened, online() { offline = false; } };
}
const payload = { title: 'Training', url: 'https://awrc-training-signup.onrender.com/', delivery: { id: 'test', deviceId: 'phone', token: 'secret' } };
test('phone reports receipt and display, and supports old notification clicks', async () => {
  const f = setup(); await f.dispatch('push', { data: { json: () => payload } });
  assert.equal(f.displayed.length, 1);
  assert.ok(f.acknowledgements.some(item => item.stage === 'received')); assert.ok(f.acknowledgements.some(item => item.stage === 'displayed'));
  await f.dispatch('notificationclick', { notification: { close() {}, data: f.displayed[0].data } });
  assert.ok(f.acknowledgements.some(item => item.stage === 'clicked'));
  await f.dispatch('notificationclick', { notification: { close() {}, data: payload.url } });
  assert.deepEqual(f.opened, [payload.url, payload.url]);
});
test('failed display never reports displayed', async () => {
  const f = setup({ displayFails: true }); await f.dispatch('push', { data: { json: () => payload } });
  assert.ok(f.acknowledgements.some(item => item.stage === 'received'));
  assert.ok(!f.acknowledgements.some(item => item.stage === 'displayed'));
});
test('offline acknowledgements are queued without blocking display and replay later', async () => {
  const f = setup({ offline: true }); await f.dispatch('push', { data: { json: () => payload } });
  assert.equal(f.displayed.length, 1); assert.equal(f.cache.size, 2);
  f.online(); await f.dispatch('message', { data: { type: 'flush-notification-acks' } });
  assert.equal(f.cache.size, 0); assert.equal(f.acknowledgements.length, 2);
});
