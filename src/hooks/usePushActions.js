// src/hooks/usePushActions.js
// Связь уведомлений с приложением:
//  • нажатие на уведомление → открыть нужный раздел (?open=work, сообщение от SW);
//  • «✓ Выполнено» на уведомлении → отметка из очереди IndexedDB применяется к задаче;
//  • clientId устройства кладётся в IndexedDB, чтобы SW мог сообщить серверу.
import { useEffect } from 'react';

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

async function kvSet(key, value) {
  const db = await idb();
  return new Promise(res => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(value, key); tx.oncomplete = () => res(); tx.onerror = () => res(); });
}

async function drainQueue() {
  const db = await idb();
  return new Promise(res => {
    const tx = db.transaction('queue', 'readwrite');
    const store = tx.objectStore('queue');
    const all = store.getAll();
    all.onsuccess = () => { store.clear(); };
    tx.oncomplete = () => res(all.result || []);
    tx.onerror = () => res([]);
  });
}

function localDateStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** '/?open=work' → 'work' */
function sectionFromUrl(url) {
  try {
    const sp = new URL(url, window.location.origin).searchParams;
    if (sp.get('brief') === '1') { try { sessionStorage.setItem('ld_open_brief', '1'); } catch {} }
    return sp.get('open');
  } catch { return null; }
}

export function usePushActions({ setTasks, setActive, enabled }) {
  // clientId → IndexedDB
  useEffect(() => {
    try {
      const id = localStorage.getItem('ld_push_client_id');
      if (id && 'indexedDB' in window) kvSet('clientId', id);
    } catch {}
  });

  // Открытие раздела по ссылке из уведомления
  useEffect(() => {
    if (!enabled) return;
    const sec = sectionFromUrl(window.location.href);
    if (sec) {
      setActive(sec === 'home' ? null : sec);
      window.history.replaceState(null, '', '/');
    }
    const onMsg = (e) => {
      const m = e.data || {};
      if (m.type === 'ld-open') { const s = sectionFromUrl(m.url); if (s) setActive(s === 'home' ? null : s); }
      if (m.type === 'ld-push-action') apply();
    };
    navigator.serviceWorker?.addEventListener('message', onMsg);
    return () => navigator.serviceWorker?.removeEventListener('message', onMsg);
  }, [enabled]);

  // Применение отметок «Выполнено», сделанных прямо из уведомлений
  const apply = async () => {
    if (!('indexedDB' in window)) return;
    const items = await drainQueue();
    if (!items.length) return;
    const today = localDateStr();
    setTasks(prev => prev.map(t => {
      const hit = items.find(i => i.type === 'done' && String(i.taskId) === String(t.id));
      if (!hit) return t;
      const date = hit.date || today;
      const upd = { ...t, doneDate: date, lastDone: date };
      if ('status' in t) upd.status = 'done';
      return upd;
    }));
  };

  useEffect(() => {
    if (!enabled) return;
    apply();
    const onVis = () => { if (document.visibilityState === 'visible') apply(); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [enabled]);
}
