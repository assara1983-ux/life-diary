// src/utils/taskDedupe.js
// Защита от дублей событий в календаре приложения.
// Одно и то же событие (тот же раздел, то же название, та же дата/повтор, то же время)
// хранится только один раз — неважно, из какого раздела или сколько раз его добавили.

export function normTitle(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '') // эмодзи
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function taskDateOf(t) {
  if (t.dueDate) return String(t.dueDate).split('T')[0];
  if (t.deadline) return String(t.deadline).split('T')[0];
  return '';
}

/** Ключ события или null, если это не календарное событие (нет ни даты, ни повтора со временем). */
export function taskKey(t) {
  if (!t || !t.title) return null;
  const date = taskDateOf(t);
  const recurring = t.freq && t.freq !== 'once';
  if (!date && !(recurring && t.preferredTime)) return null;
  return [
    t.section || '',
    normTitle(t.title),
    recurring ? `rec:${t.freq}` : `on:${date}`,
    t.preferredTime || '',
  ].join('|');
}

/** Убирает дубли, оставляя первую запись; отметки выполнения из дубля не теряются. */
export function dedupeTasks(list) {
  if (!Array.isArray(list)) return list;
  const seen = new Map();
  const out = [];
  let removed = 0;
  for (const t of list) {
    const k = taskKey(t);
    if (!k) { out.push(t); continue; }
    if (!seen.has(k)) { seen.set(k, out.length); out.push(t); continue; }
    removed++;
    const i = seen.get(k);
    const keep = out[i];
    // переносим отметку выполнения, если она была только у дубля
    if (!keep.doneDate && t.doneDate) out[i] = { ...keep, doneDate: t.doneDate, lastDone: t.lastDone || keep.lastDone };
    else if (t.lastDone && (!keep.lastDone || t.lastDone > keep.lastDone)) out[i] = { ...keep, lastDone: t.lastDone };
  }
  return removed ? out : list;
}
