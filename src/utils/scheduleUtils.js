// src/utils/scheduleUtils.js
// Те же правила повторения, что и в ScheduleSection — чтобы push-уведомления
// видели ровно те события, что показывает календарь приложения.

export function localDateStr(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function anchorDate(task, fallback) {
  if (task.dueDate) return task.dueDate;
  if (task.beautyStartDate) return task.beautyStartDate;
  if (task.createdAt) return task.createdAt.split('T')[0];
  const idNum = typeof task.id === 'number' ? task.id : parseInt(task.id);
  if (idNum && idNum > 1600000000000 && idNum < 4000000000000) {
    return new Date(idNum).toISOString().split('T')[0];
  }
  return fallback;
}

export function taskDate(task) {
  return task.dueDate || (task.deadline ? String(task.deadline).split('T')[0] : null);
}

export function isDueOnDay(task, dStr) {
  const d = new Date(dStr + 'T00:00:00');
  const tDate = taskDate(task);
  if (tDate && dStr < tDate) return false;
  if (!task.freq) return !!tDate && dStr === tDate;
  if (task.freq === 'once') return tDate === dStr;
  if (task.freq === 'daily') return true;
  if (task.freq === 'workdays') { const dn = d.getDay(); return dn >= 1 && dn <= 5; }
  if (task.freq.startsWith('weekly:')) return task.freq.split(':')[1].split(',').map(Number).includes(d.getDay());
  if (task.freq.startsWith('every:')) {
    const n = parseInt(task.freq.split(':')[1]);
    const start = anchorDate(task, '2024-01-01');
    if (dStr < start) return false;
    return Math.floor((new Date(dStr + 'T00:00:00') - new Date(start + 'T00:00:00')) / 86400000) % n === 0;
  }
  if (task.freq.startsWith('monthly:')) return task.freq.split(':')[1].split(',').map(Number).includes(d.getDate());
  return false;
}

/**
 * Насколько событие «значимое» для отдельного push:
 *  'deadline' — дедлайны и отчёты (напоминание за 3 и 2 дня, в день, и пока не выполнено);
 *  'event'    — разовые события и редкие повторы (раз в месяц, раз в 7+ дней): накануне и в день;
 *  'routine'  — ежедневные/еженедельные дела: не спамим, они идут одной утренней сводкой.
 */
export function significance(task) {
  if (task.type === 'report' || (task.deadline && !task.dueDate)) return 'deadline';
  const f = task.freq;
  if (!f || f === 'once') return 'event';
  if (f.startsWith('monthly:')) return 'event';
  if (f.startsWith('every:') && parseInt(f.split(':')[1]) >= 7) return 'event';
  return 'routine';
}
