const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes, randomUUID } = require('node:crypto');

// Separate from roster state: acknowledgements must never overwrite member edits.
function createDeliveryStore(file, sendPush, now = () => Date.now()) {
  const queues = new Map();
  const hash = value => createHash('sha256').update(value).digest('hex');
  function read() {
    try {
      const entries = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(entries)) throw Error('Invalid notification history');
      return entries;
    } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }
  function update(change) {
    const entries = read();
    const result = change(entries);
    const recent = entries.filter(entry => now() - Date.parse(entry.createdAt) < 30 * 86400000);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(recent));
    fs.renameSync(temporary, file);
    return result;
  }
  function summary(entry) {
    return {
      id: entry.id, app: entry.payload.app, title: entry.payload.title,
      createdAt: entry.createdAt, expiresAt: entry.expiresAt,
      recipients: entry.recipients,
      devices: entry.devices.map(({ token, endpointHash, ...device }) => device),
      missingRecipients: entry.recipients.filter(name => !entry.devices.some(device => device.userName.toLowerCase() === name.toLowerCase() && (device.acceptedAt || device.receivedAt))),
    };
  }
  async function run({ key, payload, recipients, targets, ttl = 3600 }) {
    const id = key ? hash(`${payload.app}:${key}`) : randomUUID();
    const fingerprint = hash(JSON.stringify({ payload, recipients: [...recipients].sort() }));
    const seconds = Math.max(1, Math.min(86400, Number.isFinite(ttl) ? Math.floor(ttl) : 3600));
    update(entries => {
      let entry = entries.find(item => item.id === id);
      if (entry && entry.fingerprint !== fingerprint) throw Object.assign(Error('Notification ID reused for different content'), { statusCode: 409 });
      if (!entry) {
        entry = { id, fingerprint, payload, recipients, createdAt: new Date(now()).toISOString(), expiresAt: new Date(now() + seconds * 1000).toISOString(), devices: [] };
        entries.push(entry);
      }
      for (const target of targets) {
        const endpointHash = hash(target.subscription.endpoint);
        if (!entry.devices.some(device => device.endpointHash === endpointHash && device.userName === target.userName)) {
          entry.devices.push({ id: randomUUID(), endpointHash, userName: target.userName, token: randomBytes(32).toString('hex'), attempts: 0 });
        }
      }
    });
    const expiredEndpoints = [];
    // Keep concurrency bounded, and never hold a stale roster snapshot across awaits.
    const entry = read().find(item => item.id === id);
    const sendTarget = async target => {
      const device = entry.devices.find(item => item.endpointHash === hash(target.subscription.endpoint) && item.userName === target.userName);
      if (device.acceptedAt || device.receivedAt || device.permanentFailure || now() < (device.retryAt || 0) || now() >= Date.parse(entry.expiresAt)) return;
      const mutate = change => update(entries => change(entries.find(item => item.id === id).devices.find(item => item.id === device.id)));
      mutate(item => { item.attempts++; item.lastAttemptAt = new Date(now()).toISOString(); });
      try {
        await sendPush(target.subscription, JSON.stringify({ ...payload, delivery: { id, deviceId: device.id, token: device.token } }), {
          TTL: Math.max(1, Math.ceil((Date.parse(entry.expiresAt) - now()) / 1000)), urgency: 'high', timeout: 10000,
        });
        mutate(item => { item.acceptedAt = new Date(now()).toISOString(); delete item.error; delete item.retryAt; });
      } catch (error) {
        const status = Number(error.statusCode) || 0;
        const expired = status === 404 || status === 410;
        if (expired) expiredEndpoints.push(target.subscription.endpoint);
        mutate(item => {
          item.error = status ? `Push provider HTTP ${status}` : 'Push request failed or timed out; acceptance unknown';
          item.permanentFailure = status >= 400 && status < 500 && ![408, 429].includes(status);
          const retryAfter = error.headers?.['retry-after'];
          const delay = /^\d+$/.test(String(retryAfter)) ? Number(retryAfter) * 1000 : Math.max(0, Date.parse(retryAfter) - now()) || 60000;
          item.retryAt = now() + Math.min(86400000, Math.max(60000, delay));
        });
      }
    };
    for (let offset = 0; offset < targets.length; offset += 8) await Promise.all(targets.slice(offset, offset + 8).map(sendTarget));
    const latest = read().find(item => item.id === id);
    const accepted = latest.devices.filter(device => device.acceptedAt || device.receivedAt).length;
    const missingRecipients = summary(latest).missingRecipients;
    const failed = latest.devices.length - accepted;
    return { ok: missingRecipients.length === 0 && failed === 0, deliveryId: id, app: payload.app, requestedRecipients: recipients,
      matchedDevices: latest.devices.length, sent: accepted, accepted, failed, missingRecipients,
      status: missingRecipients.length || failed ? (accepted ? 'partially-accepted' : 'not-accepted') : 'accepted-by-provider',
      removedExpired: expiredEndpoints.length, expiredEndpoints };
  }
  return {
    send(input) {
      const key = input.key ? `${input.payload.app}:${input.key}` : randomUUID();
      const task = (queues.get(key) || Promise.resolve()).then(() => run(input));
      const pending = task.catch(() => undefined);
      queues.set(key, pending);
      pending.then(() => { if (queues.get(key) === pending) queues.delete(key); });
      return task;
    },
    acknowledge({ id, deviceId, token, stage }) {
      if (!['received', 'displayed', 'clicked'].includes(stage)) return false;
      return update(entries => {
        const entry = entries.find(item => item.id === id);
        const device = entry?.devices.find(item => item.id === deviceId && typeof token === 'string' && item.token === token);
        if (!device) return false;
        const timestamp = new Date(now()).toISOString();
        device.receivedAt ||= timestamp;
        if (stage === 'displayed' || stage === 'clicked') device.displayedAt ||= timestamp;
        if (stage === 'clicked') device.clickedAt ||= timestamp;
        return true;
      });
    },
    history() { return read().slice(-200).reverse().map(summary); },
  };
}
module.exports = { createDeliveryStore };
