// src/components/BriefCard.jsx
// «Брифинг дня» вверху экрана «Сегодня» — полный текст утреннего оповещения.
// Свёрнут — заголовок и подсказка; по нажатию разворачивается.
// Нажатие на утреннее уведомление открывает его сразу развёрнутым.
import { useEffect, useState } from 'react';
import { useApp } from '../store/AppContext';
import { buildPushSnapshot } from '../hooks/usePushDeadlineSync';

function localBrief(tasks, profile) {
  const { days } = buildPushSnapshot(tasks, new Date(), profile);
  const d = days[0], t = days[1];
  if (!d) return null;
  const wd = d.weekday ? d.weekday[0].toUpperCase() + d.weekday.slice(1) : '';
  const name = String(profile?.name || '').split(/\s+/)[0];
  const lines = [`${d.moonPhase} · ${d.moonDay}-й лунный день`, `✅ ${d.moonRec}`, `⛔ ${d.moonForbid}`];
  if (d.deadlines?.length) lines.push(`🚨 Срок сегодня: ${d.deadlines.join(', ')}`);
  if (d.events?.length) lines.push(`📅 Сегодня: ${d.events.join(', ')}`);
  if (d.count) lines.push(`📋 Дел: ${d.count} — ${d.items.slice(0, 3).join(', ')}${d.count > 3 ? '…' : ''}`);
  if (t?.events?.length) lines.push(`🔔 Завтра: ${t.events.slice(0, 2).join(', ')}`);
  return { title: `☀️ Доброе утро${name ? ', ' + name : ''}! ${wd}, ${d.dateLabel}`, body: lines.join('\n'), local: true };
}

function lineStyle(line) {
  if (line.startsWith('✅')) return { bg: 'rgba(236,246,234,0.95)', border: 'rgba(45,90,61,0.35)', color: '#163F26' };
  if (line.startsWith('⛔')) return { bg: 'rgba(251,238,234,0.95)', border: 'rgba(107,16,16,0.30)', color: '#5E0E0E' };
  if (line.startsWith('🚨')) return { bg: 'rgba(251,238,234,0.95)', border: 'rgba(107,16,16,0.30)', color: '#5E0E0E' };
  return { bg: 'rgba(255,255,255,0.7)', border: 'rgba(10,37,64,0.15)', color: '#0A2540' };
}

export function BriefCard() {
  const { tasks, profile } = useApp();
  const [brief, setBrief] = useState(() => localBrief(tasks, profile));
  const [open, setOpen] = useState(() => {
    try { const v = sessionStorage.getItem('ld_open_brief'); sessionStorage.removeItem('ld_open_brief'); return v === '1'; } catch { return false; }
  });

  // нажали на утреннее уведомление, когда «Сегодня» уже открыт
  useEffect(() => {
    const onMsg = (e) => { if (e.data?.type === 'ld-open' && String(e.data.url).includes('brief=1')) setOpen(true); };
    navigator.serviceWorker?.addEventListener('message', onMsg);
    return () => navigator.serviceWorker?.removeEventListener('message', onMsg);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const id = (() => { try { return localStorage.getItem('ld_push_client_id'); } catch { return null; } })();
    if (!id) return;
    fetch(`/api/brief?clientId=${encodeURIComponent(id)}`)
      .then(r => r.json())
      .then(j => { if (!cancelled && j.ok && j.body) setBrief({ title: j.title, body: j.body }); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  if (!brief) return null;
  const [moonLine, ...rest] = brief.body.split('\n').filter(Boolean);

  return (
    <div onClick={() => setOpen(o => !o)} data-ld-bg="#0A2540" style={{
      marginBottom: 16, borderRadius: 14, cursor: 'pointer', overflow: 'hidden',
      background: 'linear-gradient(135deg,#0A2540,#1E3A5F)', border: '1.5px solid #D4AF37',
      boxShadow: '0 6px 20px rgba(10,37,64,0.25)',
    }}>
      <div style={{ padding: '14px 16px', display: 'flex', alignItems: 'center', gap: 10 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 12, letterSpacing: 1, color: '#F0DC90', textTransform: 'uppercase', marginBottom: 4 }}>
            Брифинг дня {brief.local ? '' : '· ИИ'}
          </div>
          <div style={{ fontFamily: "'Crimson Pro',serif", fontSize: 18, fontWeight: 700, color: '#FAF3E0', lineHeight: 1.3 }}>{brief.title}</div>
          <div style={{ fontFamily: "'Crimson Pro',serif", fontSize: 15, color: '#E8D9B8', marginTop: 2 }}>{moonLine}</div>
        </div>
        <div style={{ fontSize: 18, color: '#F0DC90', transform: open ? 'rotate(180deg)' : 'none', transition: 'transform .2s' }}>▾</div>
      </div>
      {open && (
        <div data-ld-bg="#F5ECD5" style={{ background: '#F5ECD5', padding: '12px 14px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rest.map((line, i) => {
            const st = lineStyle(line);
            return (
              <div key={i} style={{
                padding: '10px 12px', borderRadius: 10, background: st.bg, border: `1px solid ${st.border}`,
                fontFamily: "'Crimson Pro',serif", fontSize: 16, lineHeight: 1.45, color: st.color,
              }}>{line}</div>
            );
          })}
          <div style={{ fontFamily: "'Crimson Pro',serif", fontSize: 13, color: '#4A6480', textAlign: 'center' }}>Нажмите, чтобы свернуть</div>
        </div>
      )}
      {!open && (
        <div style={{ padding: '0 16px 12px', fontFamily: "'Crimson Pro',serif", fontSize: 14, color: '#F0DC90' }}>Нажмите, чтобы открыть советы и план дня ▾</div>
      )}
    </div>
  );
}
