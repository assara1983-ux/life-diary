// api/notify.js
// Запускается часто: каждые ~10 минут (GitHub Actions, .github/workflows/notify.yml)
// и раз в день из Vercel Cron как подстраховка. Повторный запуск безопасен:
// каждое уведомление отправляется один раз (история в поле notified).
//
// Для каждого устройства, по его часовому поясу:
//   • 07:00–12:00 — персональное утреннее оповещение: день, луна, что лучше делать
//     и чего избегать (по профилю, текст пишет Gemini; если ИИ недоступен — готовый
//     текст из лунного календаря), события сегодня и завтра, дедлайны, дела;
//   • за 15–30 минут до события со временем — «⏰ Через N мин»;
//   • дедлайны — за 3 и 2 дня, в день срока и каждый день, пока не выполнено (с 07:00).

import { askGemini, askGroq } from './ai.js';

export const config = { maxDuration: 60 };

const UPSTASH_URL   = process.env.UPSTASH_REDIS_REST_URL;
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;

async function redis(...command) {
  const res = await fetch(UPSTASH_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  });
  return res.json();
}

async function scanAllKeys(pattern) {
  let cursor = '0';
  const keys = [];
  do {
    const result = await redis('SCAN', cursor, 'MATCH', pattern, 'COUNT', '200');
    if (!result.result) break;
    cursor = String(result.result[0]);
    keys.push(...(result.result[1] || []));
  } while (cursor !== '0');
  return keys;
}

let webpushMod = null;
async function sendPush(subscription, payload) {
  try {
    if (!webpushMod) {
      const m = await import('web-push').catch(() => null);
      webpushMod = m?.default || m;
      if (!webpushMod) return { ok: false, reason: 'web-push module missing' };
      webpushMod.setVapidDetails(
        process.env.VAPID_SUBJECT || 'mailto:admin@lifediary.app',
        process.env.VAPID_PUBLIC_KEY,
        process.env.VAPID_PRIVATE_KEY
      );
    }
    await webpushMod.sendNotification(subscription, JSON.stringify(payload), { TTL: 6 * 3600 });
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: e.message, statusCode: e.statusCode };
  }
}

export function localNow(tz) {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: tz || 'Asia/Almaty', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date()).map(p => [p.type, p.value]));
    return { today: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
  } catch {
    const d = new Date();
    return { today: d.toISOString().split('T')[0], minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
  }
}

function addDaysStr(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().split('T')[0];
}

const MORNING_FROM = 7 * 60, MORNING_TO = 12 * 60, DAY_TO = 22 * 60;
const SOON_WINDOW = 30; // минут до события

function daysBetween(fromStr, toStr) {
  return Math.round((new Date(toStr + 'T00:00:00Z') - new Date(fromStr + 'T00:00:00Z')) / 86400000);
}

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

function fallbackAdvice(day) {
  return `✅ ${day.moonRec}\n⛔ ${day.moonForbid}`;
}

async function writeAdvice(record, day) {
  const p = record.profile || {};
  const who = [
    p.zodiac && `знак зодиака ${p.zodiac}`, p.eastern && `восточный знак ${p.eastern}`,
    p.chronotype && `хронотип ${p.chronotype}`, p.goals?.length && `цели: ${p.goals.join(', ')}`,
  ].filter(Boolean).join('; ');
  const system = 'Ты — помощник дневника Life Diary. Пишешь короткий утренний совет на день по-русски. ' +
    'Тон тёплый, без эзотерического пафоса и без медицинских советов. Строго две строки, без вступлений и заголовков:\n' +
    '✅ Лучше: (1–2 конкретных совета, до 90 символов)\n⛔ Избегать: (1–2 пункта, до 70 символов)';
  const user = `День: ${day.weekday}, ${day.dateLabel}. ${day.workDay ? 'Рабочий день' : 'Выходной'}.\n` +
    `Луна: ${day.moonDay}-й лунный день, ${day.moonPhase}. Традиционно: делать — ${day.moonRec} Избегать — ${day.moonForbid}\n` +
    (who ? `Профиль: ${who}.\n` : '') +
    (day.events?.length ? `События сегодня: ${day.events.join('; ')}.\n` : '') +
    (day.deadlines?.length ? `Дедлайны сегодня: ${day.deadlines.join('; ')}.\n` : '') +
    (day.count ? `Обычных дел: ${day.count}.\n` : '') +
    'Учти профиль, луну и план дня.';
  try {
    let text;
    if (process.env.GEMINI_API_KEY) text = (await askGemini(system, user, 300, process.env.GEMINI_API_KEY)).text;
    else if (process.env.GROQ_API_KEY) text = await askGroq(system, user, 300, process.env.GROQ_API_KEY);
    text = String(text || '').replace(/\*\*/g, '').trim();
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean).slice(0, 2);
    if (lines.length === 2 && text.length < 320) return lines.join('\n');
  } catch (e) {
    console.warn('advice AI failed:', e.message);
  }
  return fallbackAdvice(day);
}

export async function morningBrief(record, today) {
  const day = (record.days || []).find(d => d.date === today);
  if (!day) return null;
  const tomorrow = (record.days || []).find(d => d.date === addDaysStr(today, 1));
  const name = record.profile?.name ? `, ${record.profile.name}` : '';
  const wd = day.weekday ? day.weekday[0].toUpperCase() + day.weekday.slice(1) : '';

  const lines = [`${day.moonPhase} · ${day.moonDay}-й лунный день`, await writeAdvice(record, day)];
  if (day.deadlines?.length) lines.push(`🚨 Срок сегодня: ${day.deadlines.join(', ')}`);
  if (day.events?.length) lines.push(`📅 Сегодня: ${day.events.join(', ')}`);
  if (day.count) lines.push(`📋 Дел: ${day.count} — ${day.items.slice(0, 3).join(', ')}${day.count > 3 ? '…' : ''}`);
  if (tomorrow?.events?.length) lines.push(`🔔 Завтра: ${tomorrow.events.slice(0, 2).join(', ')}`);

  return {
    key: `brief:${today}`,
    payload: { title: `☀️ Доброе утро${name}! ${wd}, ${day.dateLabel}`, body: lines.join('\n').slice(0, 600), tag: `brief-${today}`, url: '/?open=today&brief=1' },
  };
}

function legacyDigest(record, today) {
  const dg = (record.digest || []).find(d => d.date === today);
  if (!dg || !dg.count) return null;
  const more = dg.count > dg.items.length ? `\n…и ещё ${dg.count - dg.items.length}` : '';
  return {
    key: `digest:${today}`,
    payload: { title: `☀️ Сегодня в плане: ${dg.count} ${plural(dg.count, 'дело', 'дела', 'дел')}`, body: dg.items.join('\n') + more, tag: `digest-${today}`, url: '/' },
  };
}

/** Что отправить этому устройству прямо сейчас. Ленивая генерация утреннего текста. */
export function planFor(record, now) {
  const { today, minutes } = typeof now === 'string' ? { today: now, minutes: 8 * 60 } : now;
  const out = [];
  const events = record.events || (record.deadlines || []).map(d => ({ ...d, kind: 'deadline' }));
  const newMode = Array.isArray(record.days) && record.days.length > 0;
  const daytime = minutes >= MORNING_FROM && minutes < DAY_TO;

  // 0. «Напомнить через час»
  for (const z of record.snoozes || []) {
    if (z.at && z.at <= Date.now()) {
      out.push({
        key: `snooze:${z.eventId}:${z.at}`, snoozeAt: z.at,
        payload: { title: '⏰ Напоминание', body: z.title || 'Задача', tag: `snooze-${z.eventId}`, url: z.section ? `/?open=${z.section}` : '/', taskId: z.taskId || '', eventId: z.eventId, section: z.section || '' },
      });
    }
  }

  // 1. Утреннее оповещение — к подъёму: с (подъём − 1 ч), но не раньше 05:00; без подъёма в профиле — с 07:00
  const wake = /^(\d{1,2}):(\d{2})$/.exec(record.profile?.wake || '');
  const morningFrom = wake ? Math.max(5 * 60, Number(wake[1]) * 60 + Number(wake[2]) - 60) : MORNING_FROM;
  if (minutes >= morningFrom && minutes < MORNING_TO) {
    if (newMode) out.push({ key: `brief:${today}`, lazy: () => morningBrief(record, today) });
    else { const d = legacyDigest(record, today); if (d) out.push(d); }
  }

  for (const e of events) {
    if (!e.date) continue;
    const days = daysBetween(today, e.date);

    // 2. Напоминание за 15–30 минут до события со временем
    if (e.kind === 'event' && days === 0 && e.time) {
      const [h, m] = e.time.split(':').map(Number);
      const until = h * 60 + m - minutes;
      if (until > 0 && until <= SOON_WINDOW) {
        out.push({
          key: `${e.id}:soon`,
          payload: { title: `⏰ Через ${until} мин · ${e.time}`, body: e.title, tag: `soon-${e.id}`, url: e.url || '/', taskId: e.taskId || '', eventId: e.id, date: e.date, section: e.section || '' },
        });
      }
    }

    if (!daytime) continue;

    // 3. Дедлайны
    if (e.kind === 'deadline') {
      if (!(days === 3 || days === 2 || days <= 0)) continue;
      const label = days === 0 ? 'сегодня' : days > 0 ? `через ${days} ${plural(days, 'день', 'дня', 'дней')}` : `просрочено на ${-days} ${plural(-days, 'день', 'дня', 'дней')}`;
      out.push({
        key: `${e.id}:${e.date}:${days <= 0 ? `d${days}` : days}`,
        payload: { title: `${days <= 0 ? '🚨' : '⚠️'} Дедлайн ${label}`, body: e.title, tag: `deadline-${e.id}`, url: e.url || '/?open=work', taskId: e.taskId || e.id, eventId: e.id, date: today, section: e.section || 'work' },
      });
      continue;
    }

    // 4. Старые клиенты без утреннего брифинга: накануне и в день
    if (!newMode && (days === 0 || days === 1)) {
      const at = e.time ? ` в ${e.time}` : '';
      out.push({
        key: `${e.id}:${e.date}:${days}`,
        payload: { title: days === 0 ? `📅 Сегодня${at}` : `🔔 Завтра${at}`, body: e.title, tag: `event-${e.id}`, url: e.url || '/' },
      });
    }
  }
  return out;
}

export default async function handler(req, res) {
  const authHeader = req.headers['authorization'];
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  if (!UPSTASH_URL || !UPSTASH_TOKEN) {
    return res.status(200).json({ ok: false, message: 'Upstash не настроен' });
  }

  try {
    // ?brief=now — повторить сегодняшнее утреннее оповещение (не чаще раза в день)
    const forceBrief = (req.query?.brief || new URL(req.url, 'http://x').searchParams.get('brief')) === 'now';
    const keys = await scanAllKeys('push:*');
    let sent = 0, planned = 0, failed = 0;

    for (const key of keys) {
      const got = await redis('GET', key);
      if (!got.result) continue;
      let record;
      try { record = JSON.parse(got.result); } catch { continue; }
      if (!record.subscription) continue;

      const now = localNow(record.tz);
      const notified = new Set(record.notified || []);
      let changed = false, gone = false;

      if (forceBrief && !notified.has(`brief-forced:${now.today}`)) {
        const built = await morningBrief(record, now.today);
        if (built) {
          record.brief = { date: now.today, title: built.payload.title, body: built.payload.body };
          const r = await sendPush(record.subscription, built.payload);
          if (r.ok) { sent++; notified.add(`brief-forced:${now.today}`); notified.add(built.key); changed = true; }
          else failed++;
        }
      }

      for (const item of planFor(record, now)) {
        planned++;
        if (notified.has(item.key)) continue;
        let payload = item.payload;
        if (item.lazy) {
          const built = await item.lazy();
          if (!built) continue;
          payload = built.payload;
          record.brief = { date: now.today, title: payload.title, body: payload.body };
        }
        const r = await sendPush(record.subscription, payload);
        if (r.ok) {
          sent++; notified.add(item.key); changed = true;
          if (item.snoozeAt) record.snoozes = (record.snoozes || []).filter(z => z.at !== item.snoozeAt);
        }
        else if (r.statusCode === 404 || r.statusCode === 410) { gone = true; break; }
        else failed++;
      }

      if (gone) { await redis('DEL', key); continue; }
      if (changed) {
        // Храним историю только за последние 45 дней
        const cutoff = new Date(Date.now() - 45 * 86400000).toISOString().split('T')[0];
        record.notified = [...notified].filter(k => {
          const m = k.match(/\d{4}-\d{2}-\d{2}/);
          return !m || m[0] >= cutoff;
        });
        await redis('SET', key, JSON.stringify(record), 'EX', '5184000');
      }
    }

    return res.status(200).json({ ok: true, clients: keys.length, planned, sent, failed });
  } catch (e) {
    console.error('notify error:', e);
    return res.status(500).json({ error: e.message });
  }
}
