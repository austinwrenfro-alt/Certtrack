/* CertTrack Service Worker
   Handles:
   - Offline caching (app works with no internet)
   - Scheduled notification checks via periodic sync / message-based alarms
*/

const CACHE = 'certtrack-v1';
const ASSETS = ['./index.html', './manifest.json'];

// ── Install: cache shell ──────────────────────────────────────────────────────
self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

// ── Activate: clean old caches ────────────────────────────────────────────────
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// ── Fetch: serve from cache, fallback to network ──────────────────────────────
self.addEventListener('fetch', e => {
  e.respondWith(
    caches.match(e.request).then(r => r || fetch(e.request).catch(() => caches.match('./index.html')))
  );
});

// ── Message: main thread asks SW to check notifications ──────────────────────
self.addEventListener('message', e => {
  if (e.data?.type === 'CHECK_NOTIFICATIONS') {
    checkAndNotify(e.data.items || []);
  }
  if (e.data?.type === 'SHOW_TEST') {
    self.registration.showNotification('CertTrack Test 🔔', {
      body: 'Notifications are working on your device!',
      icon: './icon-192.png',
      badge: './icon-192.png',
      tag: 'certtrack-test',
      vibrate: [200, 100, 200],
      data: { type: 'test' }
    });
  }
});

// ── Periodic Background Sync (Android Chrome supports this) ──────────────────
self.addEventListener('periodicsync', e => {
  if (e.tag === 'certtrack-daily-check') {
    e.waitUntil(loadAndCheck());
  }
});

// ── Notification click: focus or open app ────────────────────────────────────
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
      const existing = cs.find(c => c.url.includes('index.html') || c.url.endsWith('/'));
      if (existing) return existing.focus();
      return clients.openWindow('./index.html');
    })
  );
});

// ── Core check logic ─────────────────────────────────────────────────────────
async function loadAndCheck() {
  // Read items from IndexedDB (written by main thread)
  const items = await idbGet('ct-items') || [];
  await checkAndNotify(items);
}

async function checkAndNotify(items) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const sentKey = 'ct-sent-notifs';
  const sent = (await idbGet(sentKey)) || {};
  let changed = false;

  for (const item of items) {
    for (const notif of (item.notifications || [])) {
      const key = `${item.id}-${notif.id}`;
      if (sent[key]) continue; // already fired

      if (!item.expDate) continue;
      const exp = new Date(item.expDate);
      exp.setHours(0, 0, 0, 0);
      const daysLeft = Math.ceil((exp - today) / 86400000);

      if (daysLeft <= notif.daysBefore) {
        const tag = `certtrack-${key}`;
        await self.registration.showNotification(`⚓ ${item.name}`, {
          body: buildBody(item, notif, daysLeft),
          icon: './icon-192.png',
          badge: './icon-192.png',
          tag,
          renotify: false,
          vibrate: [300, 100, 300, 100, 300],
          data: { itemId: item.id, notifId: notif.id },
          actions: [
            { action: 'open', title: 'Open App' },
            { action: 'dismiss', title: 'Dismiss' }
          ]
        });
        sent[key] = new Date().toISOString();
        changed = true;
      }
    }
  }

  if (changed) await idbSet(sentKey, sent);
}

function buildBody(item, notif, daysLeft) {
  const exp = new Date(item.expDate + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  if (daysLeft < 0) return `EXPIRED ${Math.abs(daysLeft)} days ago (${exp}). Renew immediately!`;
  if (daysLeft === 0) return `Expires TODAY (${exp}). Take action now!`;
  return `${notif.label} — ${daysLeft} days until expiry on ${exp}.${item.renewalDate ? ' Renewal target: ' + new Date(item.renewalDate + 'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}) : ''}`;
}

// ── Tiny IndexedDB helpers ────────────────────────────────────────────────────
function idbOpen() {
  return new Promise((res, rej) => {
    const req = indexedDB.open('certtrack', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

async function idbGet(key) {
  const db = await idbOpen();
  return new Promise((res, rej) => {
    const tx = db.transaction('kv', 'readonly');
    const req = tx.objectStore('kv').get(key);
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

async function idbSet(key, val) {
  const db = await idbOpen();
  return new Promise((res, rej) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(val, key);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}
