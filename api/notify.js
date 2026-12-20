// api/notify.js
// Vercel Cron — раз в день (vercel.json: 02:00 UTC = 07:00 по Алматы).
// Для каждого устройства проверяет снимок событий и присылает push:
//   • deadline — за 3 и 2 дня, в день дедлайна и каждый день, пока не выполнено;
//   • event    — накануне и в день события (ТО, врач, документы, поездки…);
//   • сводка   — одно уведомление со списком ежедневных дел на сегодня.
// Каждое уведомление отправляется один раз (история в поле notified).

export const config = { maxDuration: 30 };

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

function todayIn(tz) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'Asia/Almaty', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch {
    return new Date().toISOString().split('T')[0];
  }
}

function daysBetween(fromStr, toStr) {
  return Math.round((new Date(toStr + 'T00:00:00Z') - new Date(fromStr + 'T00:00:00Z')) / 86400000);
}

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

export function planFor(record, today) {
  const out = [];
  const events = record.events || (record.deadlines || []).map(d => ({ ...d, kind: 'deadline' }));

  for (const e of events) {
    if (!e.date) continue;
    const days = daysBetween(today, e.date);
    const at = e.time ? ` в ${e.time}` : '';
    if (e.kind === 'deadline') {
      if (!(days === 3 || days === 2 || days <= 0)) continue;
      const label = days === 0 ? 'сегодня' : days > 0 ? `через ${days} ${plural(days, 'день', 'дня', 'дней')}` : `просрочено на ${-days} ${plural(-days, 'день', 'дня', 'дней')}`;
      out.push({
        key: `${e.id}:${e.date}:${days <= 0 ? `d${days}` : days}`,
        payload: { title: `${days <= 0 ? '🚨' : '⚠️'} Дедлайн ${label}`, body: e.title, tag: `deadline-${e.id}`, url: e.url || '/' },
      });
    } else {
      if (days !== 0 && days !== 1) continue;
      out.push({
        key: `${e.id}:${e.date}:${days}`,
        payload: { title: days === 0 ? `📅 Сегодня${at}` : `🔔 Завтра${at}`, body: e.title, tag: `event-${e.id}`, url: e.url || '/' },
      });
    }
  }

  const dg = (record.digest || []).find(d => d.date === today);
  if (dg && dg.count > 0) {
    const more = dg.count > dg.items.length ? `\n…и ещё ${dg.count - dg.items.length}` : '';
    out.push({
      key: `digest:${today}`,
      payload: { title: `☀️ Сегодня в плане: ${dg.count} ${plural(dg.count, 'дело', 'дела', 'дел')}`, body: dg.items.join('\n') + more, tag: `digest-${today}`, url: '/' },
    });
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
    const keys = await scanAllKeys('push:*');
    let sent = 0, planned = 0, failed = 0;

    for (const key of keys) {
      const got = await redis('GET', key);
      if (!got.result) continue;
      let record;
      try { record = JSON.parse(got.result); } catch { continue; }
      if (!record.subscription) continue;

      const today = todayIn(record.tz);
      const notified = new Set(record.notified || []);
      let changed = false, gone = false;

      for (const item of planFor(record, today)) {
        planned++;
        if (notified.has(item.key)) continue;
        const r = await sendPush(record.subscription, item.payload);
        if (r.ok) { sent++; notified.add(item.key); changed = true; }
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
