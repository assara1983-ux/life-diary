// src/components/PushDiagnostics.jsx
// Проверка уведомлений на этом устройстве: разрешение, service worker, подписка,
// тестовая отправка с сервера. Показывает, где именно рвётся цепочка.
import { useState } from 'react';
import { enableNotifications } from '../hooks/usePushDeadlineSync';
import { subscribeUser, registerServiceWorker } from '../utils/pushManager';

const row = { display: 'flex', justifyContent: 'space-between', gap: 8, padding: '5px 0', borderBottom: '1px solid rgba(255,255,255,0.08)', fontSize: 13 };

export function PushDiagnostics() {
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    const r = { perm: 'Notification' in window ? Notification.permission : 'не поддерживается' };
    try {
      if (r.perm === 'default') r.perm = await enableNotifications();
      let reg = await navigator.serviceWorker?.getRegistration('/');
      if (!reg) reg = await registerServiceWorker();
      r.sw = reg ? (reg.active ? 'активен' : 'устанавливается') : 'нет';
      let sub = reg ? await reg.pushManager.getSubscription() : null;
      if (!sub && r.perm === 'granted') sub = await subscribeUser();
      r.sub = sub ? new URL(sub.endpoint).host : 'нет';
      if (sub) {
        const resp = await fetch('/api/test-push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub }) });
        const j = await resp.json();
        r.server = j.ok ? `отправлено (${j.status})` : `ошибка ${j.status || ''} ${j.error || ''}`;
        // заодно — обновить снимок событий на сервере для этого устройства
        window.dispatchEvent(new Event('ld-push-enabled'));
      }
      // локальный показ — проверяет, что телефон вообще показывает уведомления от приложения
      if (reg && r.perm === 'granted') {
        await reg.showNotification('🔔 Локальная проверка', { body: 'Телефон показывает уведомления Life Diary', icon: '/icon-192.png', tag: 'local-test' });
        r.local = 'показано';
      }
    } catch (e) {
      r.error = e.message;
    }
    r.ua = /Android/i.test(navigator.userAgent) ? 'Android' : /iPhone|iPad/i.test(navigator.userAgent) ? 'iOS' : 'компьютер';
    r.standalone = window.matchMedia('(display-mode: standalone)').matches || document.referrer.startsWith('android-app://') ? 'да' : 'нет';
    setInfo(r); setBusy(false);
  };

  return (
    <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid rgba(200,164,90,0.3)' }}>
      <div style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 12, letterSpacing: 1, color: '#F0DC90', marginBottom: 8 }}>🔔 УВЕДОМЛЕНИЯ</div>
      <button onClick={run} disabled={busy} style={{
        width: '100%', padding: '10px', borderRadius: 8, border: '1px solid #D4AF37', cursor: 'pointer',
        background: 'linear-gradient(135deg,#D4AF37,#B8941E)', color: '#0A2540', fontWeight: 700, fontSize: 14,
      }}>{busy ? 'Проверяю…' : 'Проверить уведомления'}</button>
      {info && (
        <div style={{ marginTop: 10, color: '#F5E8C7' }}>
          <div style={row}><span>Разрешение</span><b>{info.perm}</b></div>
          <div style={row}><span>Service worker</span><b>{info.sw || '—'}</b></div>
          <div style={row}><span>Подписка</span><b>{info.sub || '—'}</b></div>
          <div style={row}><span>Тест с сервера</span><b>{info.server || '—'}</b></div>
          <div style={row}><span>Локальный показ</span><b>{info.local || '—'}</b></div>
          <div style={row}><span>Устройство / приложение</span><b>{info.ua} / {info.standalone}</b></div>
          {info.error && <div style={{ ...row, color: '#ffb4a8' }}>{info.error}</div>}
          <div style={{ fontSize: 12, marginTop: 8, color: '#F0DC90' }}>Должны прийти два уведомления: «Локальная проверка» и «Уведомления работают».</div>
        </div>
      )}
    </div>
  );
}
