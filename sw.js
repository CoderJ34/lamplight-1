/* Lamplight service worker: reminders, notification taps, optional push. */
const DB_NAME = 'tome_audiobook_library_v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
// A fetch handler (even a passthrough) helps some browsers treat the app as installable.
self.addEventListener('fetch', () => {});

const dateKey = (d) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME);
    // Never create an empty database from here; the app owns the schema.
    req.onupgradeneeded = () => { try { req.transaction.abort(); } catch (e) {} };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('blocked'));
  });
}
function idbGet(db, storeName, key) {
  return new Promise((resolve) => {
    try {
      const r = db.transaction(storeName).objectStore(storeName).get(key);
      r.onsuccess = () => resolve(r.result || null);
      r.onerror = () => resolve(null);
    } catch (e) { resolve(null); }
  });
}
function idbPut(db, storeName, value) {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch (e) { resolve(false); }
  });
}
const hm = (s, fh, fm) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || ''));
  return m ? { h: Math.min(23, +m[1]), m: Math.min(59, +m[2]) } : { h: fh, m: fm };
};

/* Periodic background sync: fires a missed reminder if we land inside today's window. */
async function checkReminderFromBackground() {
  let db;
  try { db = await openDB(); } catch (e) { return; }
  try {
    const rec = await idbGet(db, 'meta', 'schedule');
    const sch = rec && rec.value;
    if (!sch || !sch.enabled || !sch.reminder) return;
    if (!('Notification' in self) || Notification.permission !== 'granted') return;
    const now = new Date();
    if (!(sch.days || []).includes(now.getDay())) return;
    const s = hm(sch.start, 18, 0), e = hm(sch.end, 20, 0);
    const startTs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), s.h, s.m).getTime();
    let dur = (e.h * 60 + e.m) - (s.h * 60 + s.m);
    if (dur <= 0) dur += 1440;
    if (dur >= 1440) dur = 60;
    const endTs = startTs + dur * 60000;
    if (now.getTime() < startTs || now.getTime() >= endTs) return;
    const key = dateKey(now);
    const last = await idbGet(db, 'meta', 'reminderLast');
    if (last && String(last.value) >= key) return;
    const log = await idbGet(db, 'dailyLogs', key);
    if (log && Number(log.seconds) >= (Number(sch.goal) || 30) * 60) return;
    const existing = await self.registration.getNotifications({ tag: 'lamplight-' + key });
    if (!existing.length) {
      await self.registration.showNotification('Time to listen', {
        tag: 'lamplight-' + key,
        body: sch.bookTitle
          ? `Continue “${String(sch.bookTitle).slice(0, 40)}”. Goal today: ${sch.goal || 30} min.`
          : `Your listening window is open. Goal today: ${sch.goal || 30} min.`,
        data: { url: './', kind: 'reminder' },
        vibrate: [120, 60, 120],
      });
    }
    await idbPut(db, 'meta', { key: 'reminderLast', value: key, updatedAt: Date.now() });
  } finally {
    try { db.close(); } catch (e) {}
  }
}

self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'lamplight-reminder') event.waitUntil(checkReminderFromBackground());
});

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { body: event.data && event.data.text() }; }
  event.waitUntil(self.registration.showNotification(data.title || 'Time to listen', {
    body: data.body || 'Your listening window is open.',
    tag: data.tag || 'lamplight-push',
    data: { url: data.url || './', kind: 'reminder' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || './', self.registration.scope).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if ('focus' in w) { try { await w.focus(); return; } catch (e) {} }
    }
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});
