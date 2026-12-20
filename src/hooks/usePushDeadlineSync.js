// src/hooks/usePushDeadlineSync.js
// Push-уведомления по ВСЕМ значимым событиям календаря приложения.
//
// Как это работает:
//  1. При запуске регистрируется service worker и, если уведомления разрешены,
//     автоматически оформляется push-подписка (раньше она создавалась только
//     из раздела «Работа», поэтому у многих push не было вообще).
//  2. Снимок событий на 30 дней вперёд из ВСЕХ разделов (Авто, Здоровье, Уход,
//     Дом, Работа, Путешествия…) отправляется на сервер. Сервер каждое утро
//     (07:00 по Алматы) присылает push даже при закрытом приложении:
//       • дедлайны/отчёты — за 3 и 2 дня, в день и каждый день, пока не выполнено;
//       • разовые и редкие события (ТО, врач, документы…) — накануне и в день;
//       • ежедневные дела — одной утренней сводкой, без спама.
//  3. Пока приложение открыто — дополнительно напоминание за 15 минут до события со временем.

import { useEffect, useRef } from 'react';
import { subscribeUser, registerServiceWorker } from '../utils/pushManager';
import { localDateStr, isDueOnDay, taskDate, significance } from '../utils/scheduleUtils';

const EVENT_HORIZON_DAYS = 30;
const DIGEST_HORIZON_DAYS = 14;
const LOCAL_LEAD_MIN = 15;

function getClientId() {
  let id = localStorage.getItem('ld_push_client_id');
  if (!id) {
    id = 'pc-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    localStorage.setItem('ld_push_client_id', id);
  }
  return id;
}

function sectionEmoji(section) {
  return { home: '🏠', beauty: '✨', car: '🚗', travel: '✈️', work: '💼', shopping: '🛒', pets: '🐾', health: '❤️' }[section] || '📋';
}

function cleanTitle(t) {
  return String(t || 'Событие').trim();
}

/** Снимок событий для сервера. */
export function buildPushSnapshot(tasks, now = new Date()) {
  const events = [];
  const digest = {};
  const seen = new Set();
  const list = Array.isArray(tasks) ? tasks : [];

  for (let i = 0; i < EVENT_HORIZON_DAYS; i++) {
    const d = new Date(now); d.setDate(now.getDate() + i);
    const dStr = localDateStr(d);
    for (const t of list) {
      if (!t || !t.title) continue;
      const kind = significance(t);
      if (kind === 'deadline') continue; // ниже, отдельно
      if (!isDueOnDay(t, dStr)) continue;
      const recurring = t.freq && t.freq !== 'once';
      if (recurring ? t.doneDate === dStr : !!t.doneDate) continue;

      if (kind === 'routine') {
        if (i >= DIGEST_HORIZON_DAYS) continue;
        (digest[dStr] ||= []).push(`${t.preferredTime ? t.preferredTime + ' ' : ''}${cleanTitle(t.title)}`);
        continue;
      }
      const id = `${t.id}@${dStr}`;
      if (seen.has(id)) continue; seen.add(id);
      events.push({ id, kind: 'event', title: `${sectionEmoji(t.section)} ${cleanTitle(t.title)}`, date: dStr, time: t.preferredTime || '', url: '/' });
    }
  }

  // Дедлайны: в т.ч. просроченные, пока не выполнены
  const horizonStr = localDateStr(new Date(now.getTime() + EVENT_HORIZON_DAYS * 86400000));
  for (const t of list) {
    if (!t || !t.title || significance(t) !== 'deadline' || t.doneDate) continue;
    const date = taskDate(t);
    if (!date || date > horizonStr) continue;
    events.push({ id: String(t.id), kind: 'deadline', title: cleanTitle(t.title), date, time: t.preferredTime || '', url: '/' });
  }

  const digestList = Object.entries(digest).map(([date, items]) => {
    const sorted = items.sort();
    return { date, count: sorted.length, items: sorted.slice(0, 5) };
  });

  return { events, digest: digestList };
}

async function getRegistration() {
  if (!('serviceWorker' in navigator)) return null;
  let reg = await navigator.serviceWorker.getRegistration('/sw.js');
  if (!reg) reg = await registerServiceWorker();
  return reg;
}

/** Вызвать по нажатию кнопки: запрос разрешения + подписка. */
export async function enableNotifications() {
  if (!('Notification' in window)) return 'unsupported';
  const perm = await Notification.requestPermission();
  if (perm === 'granted') {
    await getRegistration();
    await subscribeUser();
    window.dispatchEvent(new Event('ld-push-enabled'));
  }
  return perm;
}

export function usePushDeadlineSync(tasks) {
  const syncTimer = useRef(null);
  const localTimers = useRef([]);

  // Регистрация SW + автоподписка, если разрешение уже есть
  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    getRegistration().then(() => {
      if ('Notification' in window && Notification.permission === 'granted') subscribeUser();
    }).catch(() => {});
  }, []);

  // Отправка снимка событий на сервер
  useEffect(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;

    const sync = async () => {
      try {
        if (Notification.permission !== 'granted') return;
        const registration = await getRegistration();
        if (!registration) return;
        let subscription = await registration.pushManager.getSubscription();
        if (!subscription) subscription = await subscribeUser();
        if (!subscription) return;

        const { events, digest } = buildPushSnapshot(tasks);
        await fetch('/api/save-subscription', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            subscription,
            clientId: getClientId(),
            events,
            digest,
            tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Almaty',
          }),
        });
      } catch (e) {
        console.warn('Push sync failed:', e);
      }
    };

    if (syncTimer.current) clearTimeout(syncTimer.current);
    syncTimer.current = setTimeout(sync, 3000);
    const onEnabled = () => sync();
    window.addEventListener('ld-push-enabled', onEnabled);
    return () => {
      if (syncTimer.current) clearTimeout(syncTimer.current);
      window.removeEventListener('ld-push-enabled', onEnabled);
    };
  }, [tasks]);

  // Напоминания за 15 минут, пока приложение открыто
  useEffect(() => {
    localTimers.current.forEach(clearTimeout);
    localTimers.current = [];
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission !== 'granted') return;

    const now = new Date();
    const todayStr = localDateStr(now);
    let fired = {};
    try { fired = JSON.parse(localStorage.getItem('ld_local_notified') || '{}'); } catch {}
    // чистим старые отметки
    Object.keys(fired).forEach(k => { if (!k.includes(todayStr)) delete fired[k]; });

    for (const t of (tasks || [])) {
      if (!t?.title || !t.preferredTime) continue;
      if (significance(t) === 'routine') continue;
      if (!isDueOnDay(t, todayStr)) continue;
      const recurring = t.freq && t.freq !== 'once';
      if (recurring ? t.doneDate === todayStr : !!t.doneDate) continue;
      const at = new Date(`${todayStr}T${t.preferredTime}:00`);
      const fireAt = at.getTime() - LOCAL_LEAD_MIN * 60000;
      const key = `${t.id}@${todayStr}`;
      if (fired[key] || fireAt < now.getTime() - 60000 || at.getTime() < now.getTime()) continue;
      const delay = Math.max(0, fireAt - now.getTime());
      if (delay > 12 * 3600000) continue;
      localTimers.current.push(setTimeout(async () => {
        try {
          const reg = await getRegistration();
          await reg?.showNotification(`⏰ Через ${LOCAL_LEAD_MIN} мин: ${t.preferredTime}`, {
            body: `${sectionEmoji(t.section)} ${cleanTitle(t.title)}`,
            icon: '/icon-192.png', badge: '/badge-96.png',
            tag: `soon-${key}`, data: { url: '/' },
          });
          fired[key] = 1;
          localStorage.setItem('ld_local_notified', JSON.stringify(fired));
        } catch {}
      }, delay));
    }
    try { localStorage.setItem('ld_local_notified', JSON.stringify(fired)); } catch {}
    return () => { localTimers.current.forEach(clearTimeout); localTimers.current = []; };
  }, [tasks]);
}
