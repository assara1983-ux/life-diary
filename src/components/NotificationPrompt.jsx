// src/components/NotificationPrompt.jsx
// Ненавязчивая плашка: предлагает включить напоминания, если разрешение ещё не дано.
import { useEffect, useState } from 'react';
import { enableNotifications } from '../hooks/usePushDeadlineSync';

const DISMISS_KEY = 'ld_notif_prompt_dismissed';

export function NotificationPrompt() {
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!('Notification' in window) || !('serviceWorker' in navigator)) return;
    let dismissed = 0;
    try { dismissed = Number(localStorage.getItem(DISMISS_KEY) || 0); } catch {}
    // после «Не сейчас» снова спросим через 7 дней
    if (Notification.permission === 'default' && Date.now() - dismissed > 7 * 86400000) setShow(true);
  }, []);

  if (!show) return null;

  const enable = async () => {
    setBusy(true);
    try { await enableNotifications(); } finally { setBusy(false); setShow(false); }
  };
  const later = () => {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch {}
    setShow(false);
  };

  return (
    <div style={{
      position: 'fixed', left: 12, right: 12, bottom: 16, zIndex: 9000, maxWidth: 560, margin: '0 auto',
      background: 'linear-gradient(135deg,#1E3A5F,#0A2540)', color: '#F5E8C7', borderRadius: 14,
      border: '1.5px solid #D4AF37', boxShadow: '0 8px 28px rgba(10,37,64,0.35)', padding: '14px 16px',
      display: 'flex', alignItems: 'center', gap: 12,
    }}>
      <span style={{ fontSize: 26 }}>🔔</span>
      <div style={{ flex: 1, fontFamily: "'Crimson Pro',serif", fontSize: 16, lineHeight: 1.35 }}>
        Включить напоминания о ТО, врачах, дедлайнах и делах на день?
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <button onClick={enable} disabled={busy} style={{
          background: 'linear-gradient(135deg,#D4AF37,#B8941E)', color: '#fff', border: 'none', borderRadius: 8,
          padding: '8px 12px', fontFamily: "'Cinzel',serif", fontSize: 12, letterSpacing: 1, cursor: 'pointer',
        }}>{busy ? '…' : 'Включить'}</button>
        <button onClick={later} style={{
          background: 'transparent', color: '#F0DC90', border: 'none', fontSize: 12, cursor: 'pointer',
          fontFamily: "'JetBrains Mono',monospace",
        }}>Не сейчас</button>
      </div>
    </div>
  );
}
