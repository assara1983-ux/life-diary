// src/utils/googleCalendar.js
// Добавление события в Google Calendar по ссылке (без входа/OAuth): открывается
// Google Calendar с заполненной формой, остаётся нажать «Сохранить».
//
// Защита от дублей:
//  • Приложение помнит, какие события уже отправлены в Google (ld_gcal_added,
//    синхронизируется между устройствами вместе с остальными данными).
//  • Повторное нажатие на то же событие — из любого раздела (Сегодня, Расписание,
//    Уход, Здоровье, Дом…) — не создаёт копию, а спрашивает подтверждение.
//  • Повторяющиеся дела (ежедневно, по дням недели, раз в N дней, по числам месяца)
//    добавляются в Google ОДНОЙ повторяющейся серией, а не отдельной записью на
//    каждый день — именно из-за этого раньше появлялись копии одного дела.

import { normTitle } from './taskDedupe';

const REG_KEY = 'ld_gcal_added';

function pad(n) { return String(n).padStart(2, '0'); }

function toGCalDate(d) {
  return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + 'T' +
    pad(d.getHours()) + pad(d.getMinutes()) + '00';
}

function readReg() {
  try { return JSON.parse(localStorage.getItem(REG_KEY) || '{}') || {}; } catch { return {}; }
}
function writeReg(reg) {
  try { localStorage.setItem(REG_KEY, JSON.stringify(reg)); } catch {}
}

const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/** RRULE для повторяющейся задачи приложения, или '' для разового события. */
export function rruleFor(freq) {
  if (!freq || freq === 'once') return '';
  if (freq === 'daily') return 'RRULE:FREQ=DAILY';
  if (freq === 'workdays') return 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
  if (freq.startsWith('weekly:')) {
    const days = freq.split(':')[1].split(',').map(Number).filter(n => n >= 0 && n <= 6).map(n => DAY_CODES[n]);
    return days.length ? `RRULE:FREQ=WEEKLY;BYDAY=${days.join(',')}` : '';
  }
  if (freq.startsWith('every:')) {
    const n = parseInt(freq.split(':')[1]);
    return n > 0 ? `RRULE:FREQ=DAILY;INTERVAL=${n}` : '';
  }
  if (freq.startsWith('monthly:')) {
    const days = freq.split(':')[1].split(',').map(Number).filter(n => n >= 1 && n <= 31);
    return days.length ? `RRULE:FREQ=MONTHLY;BYMONTHDAY=${days.join(',')}` : '';
  }
  return '';
}

/** Ключ события в реестре: для повторяющихся — сама серия, для разовых — название + дата. */
export function gcalKey(title, dateStr, time = '', task = null) {
  const rr = rruleFor(task?.freq);
  if (rr) return `rec|${task?.section || ''}|${normTitle(task?.title || title)}|${task.freq}|${task.preferredTime || time || ''}`;
  const datePart = (dateStr || '').split('T')[0];
  return `one|${normTitle(title)}|${datePart}`;
}

export function isInGoogleCalendar(title, dateStr, time = '', task = null) {
  return !!readReg()[gcalKey(title, dateStr, time, task)];
}

/**
 * @param {string} title
 * @param {string} dateStr 'YYYY-MM-DD' или ISO
 * @param {string} [time] 'HH:MM'
 * @param {string} [details]
 * @param {number} [durationMinutes]
 * @param {object} [task] задача приложения — нужна, чтобы повторяющееся дело ушло одной серией
 */
export function googleCalendarUrl(title, dateStr, time = '', details = '', durationMinutes = 60, task = null) {
  if (!dateStr) return null;
  const datePart = dateStr.split('T')[0];
  const timePart = time || (dateStr.includes('T') ? dateStr.split('T')[1]?.slice(0, 5) : '') || '09:00';
  const start = new Date(`${datePart}T${timePart}:00`);
  if (isNaN(start.getTime())) return null;
  const dur = task?.beautyDuration ? Math.max(5, parseInt(task.beautyDuration) || 0) : durationMinutes;
  const end = new Date(start.getTime() + dur * 60000);

  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: title || 'Задача',
    dates: `${toGCalDate(start)}/${toGCalDate(end)}`,
    details: details || '',
    ctz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Almaty',
  });
  const rr = rruleFor(task?.freq);
  if (rr) params.set('recur', rr);

  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function openGoogleCalendar(title, dateStr, time = '', details = '', durationMinutes = 60, task = null) {
  const url = googleCalendarUrl(title, dateStr, time, details, durationMinutes, task);
  if (!url) return false;

  const key = gcalKey(title, dateStr, time, task);
  const reg = readReg();
  if (reg[key]) {
    const when = new Date(reg[key]).toLocaleDateString('ru-RU');
    const what = rruleFor(task?.freq) ? 'Это повторяющееся дело уже добавлено в Google Календарь сериёй' : 'Это событие уже добавлено в Google Календарь';
    const again = window.confirm(`${what} (${when}).\n\nДобавить ещё раз? Появится копия.`);
    if (!again) return false;
  }
  reg[key] = Date.now();
  writeReg(reg);
  window.open(url, '_blank');
  return true;
}
