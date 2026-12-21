// api/brief.js
// Текст сегодняшнего утреннего оповещения для карточки «Брифинг дня» на экране «Сегодня».
// Если оповещение ещё не формировалось — собирает его сейчас (тем же способом, с советом Gemini).
import { morningBrief, localNow } from './notify.js';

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

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const clientId = String(req.query?.clientId || '').slice(0, 64);
  if (!clientId || !UPSTASH_URL) return res.status(200).json({ ok: false });
  const key = `push:${clientId}`;
  const got = await redis('GET', key);
  if (!got.result) return res.status(200).json({ ok: false, reason: 'no record' });
  const record = JSON.parse(got.result);
  const { today } = localNow(record.tz);

  if (record.brief?.date === today) return res.status(200).json({ ok: true, ...record.brief });

  const built = await morningBrief(record, today);
  if (!built) return res.status(200).json({ ok: false, reason: 'no day data' });
  record.brief = { date: today, title: built.payload.title, body: built.payload.body };
  await redis('SET', key, JSON.stringify(record), 'EX', '5184000');
  return res.status(200).json({ ok: true, ...record.brief });
}
