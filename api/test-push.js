// api/test-push.js
// Немедленная тестовая push-отправка на устройство, с которого нажали «Проверить».
// Отвечает кодом от push-сервиса — по нему видно, где рвётся цепочка.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const { subscription } = req.body || {};
  if (!subscription?.endpoint) return res.status(400).json({ ok: false, error: 'Нет подписки' });
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) {
    return res.status(200).json({ ok: false, error: 'На сервере не заданы VAPID-ключи' });
  }
  try {
    const m = await import('web-push');
    const webpush = m.default || m;
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@lifediary.app', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
    const r = await webpush.sendNotification(subscription, JSON.stringify({
      title: '✅ Уведомления работают',
      body: 'Это тест из Life Diary. Если вы видите это — напоминания будут приходить.',
      tag: 'test-' + Date.now(), url: '/',
    }), { TTL: 600, urgency: 'high' });
    return res.status(200).json({ ok: true, status: r.statusCode });
  } catch (e) {
    return res.status(200).json({ ok: false, status: e.statusCode, error: (e.body || e.message || '').toString().slice(0, 200) });
  }
}
