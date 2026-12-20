// src/utils/dayInfo.js
// «Контекст дня» для утреннего оповещения: день недели, лунный день и фаза
// (с рекомендациями — те же, что на экране «Сегодня»), рабочий ли день, план.
// И краткий профиль пользователя — только то, что нужно для советов
// (без здоровья, адресов и прочих личных данных).

import { getMoonDay, getZodiacSign, getEasternSign } from './knowledgeEngine';

export const MOON_PHASES = [
  { days:[1], phase:'Новолуние', energy:'🌑',
    rec:'Начинайте новые проекты. Ставьте намерения на месяц.',
    forbid:'Хирургические операции, большие финансовые решения.' },
  { days:[2,3,4], phase:'Растущий серп', energy:'🌒',
    rec:'Активно действуйте, учитесь новому, налаживайте контакты.',
    forbid:'Откладывать важные дела, пассивность.' },
  { days:[5,6,7], phase:'Первая четверть', energy:'🌓',
    rec:'Решайте конфликты, принимайте решения, действуйте решительно.',
    forbid:'Избегать конфронтации, быть нерешительным.' },
  { days:[8,9,10,11], phase:'Прибывающая', energy:'🌔',
    rec:'Максимум активности, переговоры, творческая работа.',
    forbid:'Переедание — всё хорошо усваивается, лишнее тоже.' },
  { days:[12,13,14,15,16], phase:'Полнолуние', energy:'🌕',
    rec:'Медитация, творчество, интуиция на пике. Завершайте дела.',
    forbid:'Алкоголь, ссоры — эмоции обострены.' },
  { days:[17,18,19,20], phase:'Убывающая', energy:'🌖',
    rec:'Избавляйтесь от лишнего, очищение, анализ прошедшего.',
    forbid:'Начинать новое, брать кредиты.' },
  { days:[21,22,23], phase:'Последняя четверть', energy:'🌗',
    rec:'Отдых, завершение, прощание с ненужным.',
    forbid:'Важные начинания, операции.' },
  { days:[24,25,26,27,28,29,30], phase:'Старый месяц', energy:'🌘',
    rec:'Глубокий отдых, медитация, подготовка к новому циклу.',
    forbid:'Важные решения, хирургия, большие траты.' },
];

const WEEKDAYS = ['воскресенье','понедельник','вторник','среда','четверг','пятница','суббота'];
const MONTHS = ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];

export function moonPhaseFor(day) {
  return MOON_PHASES.find(p => p.days.includes(day)) || MOON_PHASES[0];
}

/** Рабочий ли день: в профиле Пн=1 … Вс=7 */
export function isWorkDay(profile, date) {
  const list = profile?.workDaysList || [1, 2, 3, 4, 5];
  const dn = date.getDay();
  return list.includes(dn === 0 ? 7 : dn);
}

export function dayContext(profile, date) {
  // лунный день — на полдень, чтобы не зависеть от часа отправки
  const noon = new Date(date); noon.setHours(12, 0, 0, 0);
  const moonDay = getMoonDay(noon) || 1;
  const ph = moonPhaseFor(moonDay);
  return {
    weekday: WEEKDAYS[date.getDay()],
    dateLabel: `${date.getDate()} ${MONTHS[date.getMonth()]}`,
    moonDay,
    moonPhase: `${ph.energy} ${ph.phase}`,
    moonRec: ph.rec,
    moonForbid: ph.forbid,
    workDay: isWorkDay(profile, date),
  };
}

/** Краткий профиль для советов */
export function profileBrief(profile) {
  if (!profile) return null;
  const year = profile.dob ? new Date(profile.dob).getFullYear() : null;
  const firstName = String(profile.name || profile.fullName || '').trim().split(/\s+/)[0] || '';
  return {
    name: firstName.slice(0, 30),
    zodiac: profile.dob ? getZodiacSign(profile.dob) : '',
    eastern: year ? getEasternSign(year) : '',
    chronotype: String(profile.chronotype || '').replace(/[^\p{L}\s-]/gu, '').trim(),
    goals: (profile.goalAreas || []).slice(0, 6),
    wake: profile.wake || '',
    workStart: profile.workStart || '',
    workEnd: profile.workEnd || '',
  };
}
