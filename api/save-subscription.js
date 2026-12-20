// api/save-subscription.js
// Сохраняет push-подписку устройства + снимок событий календаря приложения в Redis,
// чтобы ежедневный крон (api/notify.js) присылал push, даже когда приложение закрыто.

const UPSTASH_URL   = process.env.UPSTASH_REDIS_REST_URL;
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;

// Команда целиком в теле POST-запроса — без ограничений на длину URL
async function redis(...command) {
  const res = await fetch(UPSTASH_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  });
  return res.json();
}

function cleanEvents(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(e => e && e.id && e.date && /^\d{4}-\d{2}-\d{2}$/.test(e.date))
    .slice(0, 400)
    .map(e => ({
      id: String(e.id).slice(0, 120),
      kind: e.kind === 'deadline' ? 'deadline' : 'event',
      title: String(e.title || 'Событие').slice(0, 140),
      date: e.date,
      time: /^\d{2}:\d{2}$/.test(e.time || '') ? e.time : '',
      url: '/',
    }));
}

function cleanDigest(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(d => d && /^\d{4}-\d{2}-\d{2}$/.test(d.date))
    .slice(0, 31)
    .map(d => ({
      date: d.date,
      count: Number(d.count) || 0,
      items: (Array.isArray(d.items) ? d.items : []).slice(0, 5).map(s => String(s).slice(0, 100)),
    }));
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  if (!UPSTASH_URL || !UPSTASH_TOKEN) {
    return res.status(200).json({ ok: false, message: 'Upstash не настроен' });
  }

  try {
    const { subscription, clientId, events, digest, deadlines, tz } = req.body || {};
    if (!subscription || !subscription.endpoint) return res.status(400).json({ error: 'Invalid subscription data' });
    if (!clientId) return res.status(400).json({ error: 'Missing clientId' });

    const key = `push:${String(clientId).slice(0, 64)}`;

    // История отправленных уведомлений сохраняется — чтобы не прислать одно и то же дважды
    let notified = [];
    try {
      const existing = await redis('GET', key);
      if (existing.result) notified = JSON.parse(existing.result).notified || [];
    } catch {}

    // Совместимость со старыми версиями клиента (только дедлайны)
    const legacy = Array.isArray(deadlines) ? deadlines.map(d => ({ ...d, kind: 'deadline' })) : [];

    const record = {
      subscription,
      events: cleanEvents([...(Array.isArray(events) ? events : []), ...legacy]),
      digest: cleanDigest(digest),
      tz: typeof tz === 'string' ? tz.slice(0, 60) : 'Asia/Almaty',
      notified,
      updatedAt: new Date().toISOString(),
    };

    await redis('SET', key, JSON.stringify(record), 'EX', '5184000'); // 60 дней
    return res.status(200).json({ ok: true, events: record.events.length, digestDays: record.digest.length });
  } catch (e) {
    console.error('save-subscription error:', e.message);
    return res.status(200).json({ ok: false, message: 'Failed to save subscription' });
  }
}
