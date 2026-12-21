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
//  3. Сервер проверяет события каждые ~10 минут (GitHub Actions → /api/notify) и шлёт
//     напоминание за 15–30 минут до события со временем — даже если приложение
//     свёрнуто или закрыто.
//  4. Утром — персональное оповещение: день, луна, что лучше делать и чего избегать,
//     план на день (по профилю пользователя).

import { useEffect, useRef } from 'react';
import { subscribeUser, registerServiceWorker } from '../utils/pushManager';
import { localDateStr, isDueOnDay, taskDate, significance } from '../utils/scheduleUtils';
import { dayContext, profileBrief } from '../utils/dayInfo';

const EVENT_HORIZON_DAYS = 30;
const DIGEST_HORIZON_DAYS = 14;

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
export function buildPushSnapshot(tasks, now = new Date(), profile = null) {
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
      events.push({ id, taskId: String(t.id), section: t.section || '', kind: 'event', title: `${sectionEmoji(t.section)} ${cleanTitle(t.title)}`, date: dStr, time: t.preferredTime || '', url: `/?open=${t.section || 'schedule'}` });
    }
  }

  // Дедлайны: в т.ч. просроченные, пока не выполнены
  const horizonStr = localDateStr(new Date(now.getTime() + EVENT_HORIZON_DAYS * 86400000));
  for (const t of list) {
    if (!t || !t.title || significance(t) !== 'deadline' || t.doneDate) continue;
    const date = taskDate(t);
    if (!date || date > horizonStr) continue;
    events.push({ id: String(t.id), taskId: String(t.id), section: t.section || 'work', kind: 'deadline', title: cleanTitle(t.title), date, time: t.preferredTime || '', url: `/?open=${t.section || 'work'}` });
  }

  // Контекст каждого дня на 14 дней вперёд — для утреннего оповещения
  const days = [];
  for (let i = 0; i < DIGEST_HORIZON_DAYS; i++) {
    const d = new Date(now); d.setDate(now.getDate() + i);
    const dStr = localDateStr(d);
    const routine = (digest[dStr] || []).sort();
    const dayEvents = events.filter(e => e.kind === 'event' && e.date === dStr)
      .map(e => `${e.time ? e.time + ' ' : ''}${e.title}`).sort();
    const dueDeadlines = events.filter(e => e.kind === 'deadline' && e.date === dStr).map(e => e.title);
    days.push({
      date: dStr,
      ...dayContext(profile, d),
      events: dayEvents.slice(0, 6),
      deadlines: dueDeadlines.slice(0, 4),
      count: routine.length,
      items: routine.slice(0, 5),
    });
  }

  return { events, days, profile: profileBrief(profile) };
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

export function usePushDeadlineSync(tasks, profile) {
  const syncTimer = useRef(null);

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

        const { events, days, profile: brief } = buildPushSnapshot(tasks, new Date(), profile);
        await fetch('/api/save-subscription', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            subscription,
            clientId: getClientId(),
            events,
            days,
            profile: brief,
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
    // при возвращении в приложение — обновить снимок (новый день, новые 14 дней)
    const onVisible = () => { if (document.visibilityState === 'visible') sync(); };
    window.addEventListener('ld-push-enabled', onEnabled);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      if (syncTimer.current) clearTimeout(syncTimer.current);
      window.removeEventListener('ld-push-enabled', onEnabled);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [tasks, profile]);
}
