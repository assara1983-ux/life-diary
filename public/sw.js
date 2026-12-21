// public/sw.js — уведомления Life Diary
//  • Нажатие на уведомление открывает нужный раздел приложения
//    (если приложение уже открыто — переключает раздел).
//  • Кнопки: «✓ Выполнено» — отметка сохраняется в очереди (IndexedDB) и
//    применяется приложением, сервер перестаёт напоминать; «⏰ Через час» —
//    сервер повторит уведомление через час.

const DB_NAME = 'ld-push', DB_VER = 1;

function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('queue')) db.createObjectStore('queue', { autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function kvGet(key) {
  const db = await idb();
  return new Promise(res => { const r = db.transaction('kv').objectStore('kv').get(key); r.onsuccess = () => res(r.result); r.onerror = () => res(undefined); });
}
async function queueAdd(item) {
  const db = await idb();
  return new Promise(res => { const tx = db.transaction('queue', 'readwrite'); tx.objectStore('queue').add(item); tx.oncomplete = () => res(); tx.onerror = () => res(); });
}

self.addEventListener('install', (event) => { event.waitUntil(self.skipWaiting()); });
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()); });

// ─── Входящие push-уведомления ───
self.addEventListener('push', (event) => {
  let data = { title: 'Life Diary', body: 'У вас есть задача.' };
  if (event.data) {
    try { data = { ...data, ...event.data.json() }; }
    catch { data.body = event.data.text() || data.body; }
  }

  const options = {
    body: data.body,
    icon: '/icon-192.png',
    badge: '/badge-96.png',
    vibrate: [100, 50, 100],
    tag: data.tag || ('reminder-' + Date.now()),
    renotify: true,
    data: { url: data.url || '/', taskId: data.taskId || '', eventId: data.eventId || '', date: data.date || '', section: data.section || '', title: data.body || '' },
    requireInteraction: !!data.taskId,
  };
  if (data.taskId) {
    options.actions = [
      { action: 'done', title: '✓ Выполнено' },
      { action: 'snooze', title: '⏰ Через час' },
    ];
  }
  event.waitUntil(self.registration.showNotification(data.title, options));
});

async function tellClients(msg) {
  const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  list.forEach(c => c.postMessage(msg));
  return list;
}

async function ack(payload) {
  try {
    const clientId = await kvGet('clientId');
    if (!clientId) return;
    await fetch('/api/push-ack', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId, ...payload }) });
  } catch (e) {}
}

// ─── Клик по уведомлению и по кнопкам ───
self.addEventListener('notificationclick', (event) => {
  const n = event.notification;
  const d = n.data || {};
  n.close();

  if (event.action === 'done') {
    event.waitUntil((async () => {
      await queueAdd({ type: 'done', taskId: d.taskId, date: d.date, at: Date.now() });
      await tellClients({ type: 'ld-push-action' });
      await ack({ action: 'done', taskId: d.taskId, eventId: d.eventId });
      await self.registration.showNotification('✓ Отмечено выполненным', { body: d.title, icon: '/icon-192.png', badge: '/badge-96.png', tag: 'ack-' + d.eventId, silent: true });
      setTimeout(async () => { (await self.registration.getNotifications({ tag: 'ack-' + d.eventId })).forEach(x => x.close()); }, 4000);
    })());
    return;
  }

  if (event.action === 'snooze') {
    event.waitUntil((async () => {
      await ack({ action: 'snooze', minutes: 60, taskId: d.taskId, eventId: d.eventId, title: d.title, section: d.section });
      await self.registration.showNotification('⏰ Напомню через час', { body: d.title, icon: '/icon-192.png', badge: '/badge-96.png', tag: 'ack-' + d.eventId, silent: true });
      setTimeout(async () => { (await self.registration.getNotifications({ tag: 'ack-' + d.eventId })).forEach(x => x.close()); }, 4000);
    })());
    return;
  }

  // Обычное нажатие — открыть нужный раздел
  const target = new URL(d.url || '/', self.location.origin).href;
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of list) {
      if (new URL(client.url).origin === self.location.origin) {
        client.postMessage({ type: 'ld-open', url: target });
        try { await client.focus(); return; } catch (e) {}
      }
    }
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});
