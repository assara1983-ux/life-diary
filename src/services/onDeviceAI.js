// src/services/onDeviceAI.js
// ИИ на устройстве пользователя (Gemini Nano) с запасным вариантом — облако.
//
// Порядок попыток для КАЖДОГО запроса к ИИ в приложении:
//   1. Нативный мост (window.LifeDiaryNative.prompt) — если приложение когда-нибудь
//      будет обёрнуто в нативную оболочку с ML Kit GenAI / AICore.
//   2. Встроенный в браузер Gemini Nano (Prompt API: глобальный LanguageModel,
//      или старый window.ai.languageModel). На Chrome для Android Google его пока
//      не включил, на компьютере (Chrome 148+) работает. Как только Google включит
//      его на телефонах — приложение начнёт использовать его автоматически.
//   3. Облако: наш серверный /api/ai (Groq, запасной Gemini Flash).
//
// Пользователь может принудительно выключить локальный ИИ: localStorage ld_ai_mode = 'cloud'.

const MODE_KEY = 'ld_ai_mode'; // 'auto' | 'cloud'
const LAST_KEY = 'ld_ai_last_engine'; // для отображения: 'device' | 'cloud'

let sessionPromise = null;

function getLM() {
  if (typeof globalThis === 'undefined') return null;
  if (globalThis.LanguageModel) return globalThis.LanguageModel;
  if (globalThis.ai?.languageModel) return globalThis.ai.languageModel; // старые версии Chrome
  return null;
}

function aiMode() {
  try { return localStorage.getItem(MODE_KEY) || 'auto'; } catch { return 'auto'; }
}

function markEngine(engine) {
  try { localStorage.setItem(LAST_KEY, engine); } catch {}
  try { window.dispatchEvent(new CustomEvent('ld-ai-engine', { detail: engine })); } catch {}
}

export function lastAiEngine() {
  try { return localStorage.getItem(LAST_KEY) || ''; } catch { return ''; }
}

/** Состояние встроенного ИИ: 'native' | 'available' | 'downloadable' | 'downloading' | 'unavailable' */
export async function onDeviceStatus() {
  if (typeof window !== 'undefined' && window.LifeDiaryNative?.prompt) return 'native';
  const LM = getLM();
  if (!LM) return 'unavailable';
  try {
    if (typeof LM.availability === 'function') {
      const a = await LM.availability({ expectedInputs: [{ type: 'text', languages: ['ru', 'en'] }], expectedOutputs: [{ type: 'text', languages: ['ru'] }] })
        .catch(() => LM.availability());
      return a === 'readily' ? 'available' : (a || 'unavailable');
    }
    if (typeof LM.capabilities === 'function') {
      const c = await LM.capabilities();
      return c?.available === 'readily' ? 'available' : c?.available === 'after-download' ? 'downloadable' : 'unavailable';
    }
  } catch {}
  return 'unavailable';
}

async function getBaseSession() {
  const LM = getLM();
  if (!LM) return null;
  if (!sessionPromise) {
    sessionPromise = LM.create({
      expectedInputs: [{ type: 'text', languages: ['ru', 'en'] }],
      expectedOutputs: [{ type: 'text', languages: ['ru'] }],
    }).catch(() => LM.create()).catch(e => { sessionPromise = null; throw e; });
  }
  return sessionPromise;
}

async function promptOnDevice(system, user) {
  // 1. Нативный мост
  if (typeof window !== 'undefined' && window.LifeDiaryNative?.prompt) {
    const text = await window.LifeDiaryNative.prompt(String(system || ''), String(user || ''));
    if (text && String(text).trim()) return String(text).trim();
    throw new Error('empty native answer');
  }
  // 2. Prompt API в браузере
  const status = await onDeviceStatus();
  if (status === 'unavailable') throw new Error('on-device AI unavailable');
  const base = await getBaseSession();
  if (!base) throw new Error('no session');
  // Каждому запросу — чистый контекст (клон базовой сессии), чтобы ответы не смешивались
  const session = typeof base.clone === 'function' ? await base.clone() : base;
  try {
    const input = system ? `${system}\n\n${user}` : user;
    const text = await session.prompt(input);
    if (!text || !String(text).trim()) throw new Error('empty answer');
    return String(text).trim();
  } finally {
    if (session !== base && typeof session.destroy === 'function') { try { session.destroy(); } catch {} }
  }
}

async function promptCloud(system, user, maxTokens) {
  const res = await window.fetch('/api/ai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ system, user, maxTokens }),
  });
  if (!res.ok) throw new Error(`Ошибка сервера: ${res.status}`);
  const data = await res.json();
  if (!data.text) throw new Error('Пустой ответ от AI');
  return data.text;
}

/** Главная функция: сначала ИИ на устройстве, при неудаче — облако. */
export async function askAI(system, user, maxTokens = 1024) {
  if (aiMode() !== 'cloud') {
    try {
      const text = await promptOnDevice(system, user);
      // Если просили JSON, а локальная модель вернула не JSON — пусть ответит облако
      const wantsJson = /JSON/i.test(String(system || '') + String(user || '').slice(-400));
      if (!wantsJson || looksLikeJson(text)) {
        markEngine('device');
        return text;
      }
    } catch (e) {
      // тихо уходим в облако
    }
  }
  const text = await promptCloud(system, user, maxTokens);
  markEngine('cloud');
  return text;
}

function looksLikeJson(text) {
  const t = String(text).replace(/```json|```/g, '').trim();
  const start = t.search(/[[{]/);
  if (start < 0) return false;
  try { JSON.parse(t.slice(start)); return true; } catch { return false; }
}

/**
 * Замена fetch('/api/ai', …) для старых мест кода: возвращает объект как у fetch,
 * res.ok / res.json() → { text }.
 */
export async function aiFetch(url, init = {}) {
  let body = {};
  try { body = JSON.parse(init.body || '{}'); } catch {}
  try {
    const text = await askAI(body.system || '', body.user || body.prompt || '', body.maxTokens || 1024);
    return new Response(JSON.stringify({ text }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  } catch (e) {
    return new Response(JSON.stringify({ error: e.message || 'AI error' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}
