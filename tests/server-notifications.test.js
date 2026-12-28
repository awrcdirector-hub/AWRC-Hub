const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pbkdf2Sync } = require('node:crypto');
test('local HTTP integration: registrations, failures, auth, receipts, and roster concurrency', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awrc-server-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  Object.assign(process.env, { HUB_STATE_FILE: path.join(dir, 'state.json'), HUB_NOTIFY_SECRET: 'test-notify-secret', ADMIN_SESSION_SECRET: 'test-session-secret', ADMIN_PASSWORD_SALT: 'test-salt', ADMIN_PASSWORD_HASH: pbkdf2Sync('test-password', 'test-salt', 210000, 32, 'sha256').toString('hex') });
  const webPush = require('web-push');
  const keys = webPush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = keys.publicKey; process.env.VAPID_PRIVATE_KEY = keys.privateKey;
  const sent = [];
  webPush.sendNotification = async (subscription, payload) => {
    assert.ok(subscription.endpoint.startsWith('https://push.example/'));
    if (subscription.endpoint.endsWith('/expired')) {
      // Register another phone while the provider request is pending.
      await api('/api/push/subscribe', { userName: 'B', subscription: { endpoint: 'https://push.example/new' } });
      throw Object.assign(Error('expired'), { statusCode: 410 });
    }
    sent.push(JSON.parse(payload));
  };
  const app = require('../server');
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function api(url, body, headers = {}) {
    return fetch(origin + url, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  }
  for (const endpoint of ['a', 'b', 'b']) assert.equal((await api('/api/push/subscribe', { userName: 'A', subscription: { endpoint: `https://push.example/${endpoint}` } })).status, 200);
  const status = await (await api('/api/push/status?userName=A&endpoint=https://push.example/a')).json();
  assert.equal(status.subscriptionCount, 2); assert.equal(status.registered, true);
  assert.equal((await (await api('/api/push/status?userName=A')).json()).registered, false);
  await api('/api/push/subscribe', { userName: 'B', subscription: { endpoint: 'https://push.example/b' } });
  assert.equal((await (await api('/api/push/status?userName=A&endpoint=https://push.example/b')).json()).registered, false);
  const job = { app: 'training-signup', notificationId: 'http-test', recipients: ['A'], title: 'Training' };
  assert.equal((await api('/api/notifications/send', job)).status, 401);
  const auth = { 'X-Hub-Notify-Secret': 'test-notify-secret' };
  const response = await api('/api/notifications/send', job, auth);
  assert.equal(response.status, 200); assert.equal((await response.json()).accepted, 1);
  await api('/api/notifications/send', job, auth); assert.equal(sent.length, 1);
  const legacy = { ...job, notificationId: undefined, tag: 'awrc-training-reminder-A-cutoff' };
  await api('/api/notifications/send', legacy, auth);
  await api('/api/notifications/send', legacy, auth);
  assert.equal(sent.length, 2);
  assert.equal((await api('/api/notifications/send', { ...job, notificationId: 'missing', recipients: ['Nobody'] }, auth)).status, 502);
  assert.equal((await api('/api/admin/notification-deliveries')).status, 401);
  const token = (await (await api('/api/admin/login', { password: 'test-password' })).json()).token;
  const admin = { Authorization: `Bearer ${token}` };
  assert.equal((await api('/api/notifications/ack', { ...sent[0].delivery, token: 'bad', stage: 'clicked' })).status, 400);
  assert.equal((await api('/api/notifications/ack', { ...sent[0].delivery, stage: 'displayed' })).status, 200);
  const history = await (await api('/api/admin/notification-deliveries', null, admin)).json();
  assert.ok(history.history.find(entry => entry.id === sent[0].delivery.id).devices[0].displayedAt);
  assert.ok(!JSON.stringify(history).includes(sent[0].delivery.token));
  assert.equal((await api('/data/.hub-deliveries.json')).headers.get('content-type').includes('json'), false);
  await api('/api/push/subscribe', { userName: 'C', subscription: { endpoint: 'https://push.example/expired' } });
  assert.equal((await api('/api/notifications/send', { ...job, notificationId: 'expired', recipients: ['C'] }, auth)).status, 502);
  const saved = JSON.parse(fs.readFileSync(process.env.HUB_STATE_FILE, 'utf8'));
  assert.ok(saved.subscriptions.some(item => item.subscription.endpoint.endsWith('/new')));
  assert.ok(!saved.subscriptions.some(item => item.subscription.endpoint.endsWith('/expired')));
});

test('Hub safely restores missing existing subscriptions, preserves renamed members and rejects stale identity takeovers', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awrc-restore-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.HUB_STATE_FILE = path.join(dir, 'state.json');
  fs.writeFileSync(process.env.HUB_STATE_FILE, JSON.stringify({ members: [{id:'athlete-1', name:'Test Athlete'}, {id:'athlete-2', name:'Other Athlete'}], subscriptions: [] }));
  delete require.cache[require.resolve('../server')];
  const webPush = require('web-push');
  const sent = [];
  webPush.sendNotification = async (subscription, payload) => sent.push([subscription.endpoint, JSON.parse(payload)]);
  const app = require('../server');
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const api = (url, body, headers={}) => fetch(origin+url, { method: body ? 'POST' : 'GET', headers: {'Content-Type':'application/json', ...headers}, ...(body ? {body: JSON.stringify(body)} : {}) });
  const subscription = { endpoint: 'https://push.example/device' };
  assert.equal((await api('/api/push/subscribe', {userName:'Test Athlete', subscription, restoreOnly:true})).status,200);
  assert.equal((await api('/api/push/subscribe', {userName:'Other Athlete', subscription, restoreOnly:true})).status,409);
  assert.equal((await api('/api/push/subscribe', {userName:'Not in roster', subscription:{endpoint:'https://push.example/unknown'}, restoreOnly:true})).status,409);
  const token = (await (await api('/api/admin/login', { password: 'test-password' })).json()).token;
  const admin = { Authorization: `Bearer ${token}` };
  assert.equal((await api('/api/members', {id:'athlete-1', name:'Renamed Athlete'}, admin)).status,200);
  const status = await (await api('/api/push/status?userName=Renamed%20%20Athlete&endpoint=https://push.example/device')).json();
  assert.equal(status.registered, true);
  const job = {app:'training-signup', notificationId:'renamed', recipients:[' Renamed  Athlete '], title:'Training'};
  assert.equal((await api('/api/notifications/send', job, {'X-Hub-Notify-Secret':'test-notify-secret'})).status, 200);
  assert.equal(sent.length, 1);
  fs.writeFileSync(process.env.HUB_STATE_FILE, '{invalid');
  assert.equal((await api('/api/push/subscribe', {userName:'Renamed Athlete',subscription})).status,500);
  assert.equal(fs.readFileSync(process.env.HUB_STATE_FILE,'utf8'),'{invalid');
});
