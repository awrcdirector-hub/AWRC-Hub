// Persist acknowledgements when a phone can receive push but cannot reach the Hub.
const ACK_CACHE = 'awrc-notification-acks-v1';
async function acknowledge(delivery, stage) {
  if (!delivery?.id || !delivery?.token) return;
  const cache = await caches.open(ACK_CACHE);
  const key = new Request(new URL(`/__notification_ack/${delivery.id}/${delivery.deviceId}/${stage}`, self.location.origin));
  await cache.put(key, new Response(JSON.stringify({ ...delivery, stage, queuedAt: Date.now() })));
  await flushAcknowledgements();
}
let acknowledgementQueue = Promise.resolve();
function flushAcknowledgements() {
  const task = acknowledgementQueue.then(sendAcknowledgements);
  acknowledgementQueue = task.catch(() => undefined);
  return task;
}
async function sendAcknowledgements() {
  const cache = await caches.open(ACK_CACHE);
  for (const request of await cache.keys()) {
    const data = await (await cache.match(request)).json();
    if (Date.now() - data.queuedAt > 30 * 86400000) { await cache.delete(request); continue; }
    try {
      const response = await fetch('/api/notifications/ack', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data), signal: AbortSignal.timeout(8000),
      });
      if (response.ok || response.status === 400) await cache.delete(request);
    } catch { /* Retry on the next push or Hub visit. */ }
  }
}
self.addEventListener('message', event => {
  if (event.data?.type === 'flush-notification-acks') event.waitUntil(flushAcknowledgements());
});
self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(Promise.all([self.clients.claim(), flushAcknowledgements().catch(() => undefined)]));
});

self.addEventListener("push", (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch (_error) {
      payload = { title: "AWRC Hub", body: event.data.text() };
    }
  }

  const title = payload.title || "AWRC Hub";
  const options = {
    body: payload.body || payload.message || "Open AWRC Hub for details.",
    icon: payload.icon || "/awrc-hub-icon.png",
    badge: payload.badge || payload.icon || "/awrc-hub-icon.png",
    tag: payload.tag || "awrc-hub",
    data: { url: payload.url || "https://awrc-hub.onrender.com/#", delivery: payload.delivery },
    requireInteraction: Boolean(payload.requireInteraction),
  };

  // Acknowledgement failure must never prevent the visible notification.
  event.waitUntil(Promise.allSettled([
    acknowledge(payload.delivery, 'received').catch(() => undefined),
    self.registration.showNotification(title, options).then(() => acknowledge(payload.delivery, 'displayed').catch(() => undefined)),
  ]).then(results => {
    if (results[1].status === 'rejected') throw results[1].reason;
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data;
  const targetUrl = (typeof data === 'string' ? data : data?.url) || "https://awrc-hub.onrender.com/#";
  event.waitUntil(acknowledge(data?.delivery, 'clicked').catch(() => undefined));
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      const matchingClient = clients.find((client) => client.url === targetUrl);
      if (matchingClient) return matchingClient.focus();
      if (clients.length) return clients[0].navigate(targetUrl).then((client) => client.focus());
      return self.clients.openWindow(targetUrl);
    }),
  );
});
