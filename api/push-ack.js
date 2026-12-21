// api/push-ack.js
// Кнопки на уведомлении: «✓ Выполнено» — сервер перестаёт напоминать об этой задаче;
// «⏰ Через час» — сервер повторит напоминание через час.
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

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (!UPSTASH_URL || !UPSTASH_TOKEN) return res.status(200).json({ ok: false });
  const { clientId, action, taskId, eventId, minutes, title, section } = req.body || {};
  if (!clientId || !eventId) return res.status(400).json({ ok: false, error: 'bad request' });
  const key = `push:${String(clientId).slice(0, 64)}`;
  const got = await redis('GET', key);
  if (!got.result) return res.status(200).json({ ok: false, error: 'no record' });
  const record = JSON.parse(got.result);

  if (action === 'done') {
    const tid = String(taskId || '');
    // Событие повторяющегося дела имеет id «задача@дата» — отмечаем только этот день.
    // Дедлайн (id без «@») — отмечаем задачу целиком.
    const oneDay = String(eventId).includes('@');
    record.events = (record.events || []).filter(e => e.id !== eventId && (oneDay || !tid || e.taskId !== tid));
    record.snoozes = (record.snoozes || []).filter(z => z.eventId !== eventId);
    record.doneIds = [...new Set([...(record.doneIds || []), oneDay ? String(eventId) : (tid || String(eventId))])].slice(-200);
  } else if (action === 'snooze') {
    const mins = Math.min(Math.max(Number(minutes) || 60, 5), 24 * 60);
    record.snoozes = [...(record.snoozes || []).filter(z => z.eventId !== eventId), {
      eventId: String(eventId).slice(0, 120), taskId: String(taskId || '').slice(0, 80),
      title: String(title || '').slice(0, 140), section: /^[a-z]{2,20}$/.test(section || '') ? section : '',
      at: Date.now() + mins * 60000,
    }].slice(-50);
  } else {
    return res.status(400).json({ ok: false, error: 'unknown action' });
  }
  await redis('SET', key, JSON.stringify(record), 'EX', '5184000');
  return res.status(200).json({ ok: true });
}
