// api/ai.js — Vercel Serverless Function
// Основной провайдер: Google Gemini (та же модель, что в ИИ-ответах Google).
//   Модели по очереди: GEMINI_MODEL (если задана) → gemini-3.5-flash → gemini-3.1-flash-lite.
//   (gemini-2.0-flash Google отключил 1 июня 2026.)
// Запасной: Groq (llama-3.3-70b), если Gemini недоступен или нет ключа.

async function askGroqModel(model, system, user, maxTokens, apiKey) {
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: user });

  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      messages,
      max_tokens: maxTokens,
      temperature: 0.1
    })
  });

  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || `Groq error ${response.status}`);
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new Error('Пустой ответ от Groq');
  return text.trim();
}

// llama-3.3-70b-versatile стала платной (Enterprise) — используем доступные модели
const GROQ_MODELS = [process.env.GROQ_MODEL, 'openai/gpt-oss-120b', 'llama-3.1-8b-instant', 'openai/gpt-oss-20b'].filter(Boolean);

export async function askGroq(system, user, maxTokens, apiKey) {
  let lastErr;
  for (const model of GROQ_MODELS) {
    try { return await askGroqModel(model, system, user, maxTokens, apiKey); }
    catch (e) { lastErr = e; if (/invalid api key|unauthori/i.test(e.message)) break; }
  }
  throw lastErr || new Error('Groq недоступен');
}

export const config = { maxDuration: 30 };

function withTimeout(ms) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return { signal: c.signal, done: () => clearTimeout(t) };
}

const GEMINI_MODELS = [process.env.GEMINI_MODEL, 'gemini-3.5-flash', 'gemini-3.1-flash-lite'].filter(Boolean);

async function askGeminiModel(model, system, user, maxTokens, apiKey) {
  const body = {
    contents: [{ role: 'user', parts: [{ text: user }] }],
    generationConfig: { maxOutputTokens: maxTokens, temperature: 0.2 },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };

  // Перегруженная модель может «висеть» — даём ей 9 секунд, потом следующая
  const tm = withTimeout(9000);
  let response, data;
  try {
    response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(body),
        signal: tm.signal,
      }
    );
    data = await response.json();
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? `${model}: нет ответа за 9 с` : e.message);
  } finally { tm.done(); }
  if (!response.ok) {
    const err = new Error(data.error?.message || `Gemini error ${response.status}`);
    err.status = response.status;
    throw err;
  }
  const text = (data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
  if (!text) throw new Error('Пустой ответ от Gemini');
  return text;
}

export async function askGemini(system, user, maxTokens, apiKey) {
  let lastErr;
  for (const model of GEMINI_MODELS) {
    try {
      return { text: await askGeminiModel(model, system, user, maxTokens, apiKey), model };
    } catch (e) {
      lastErr = e;
      // Неверный ключ — другие модели не помогут
      if (e.status === 400 && /api key/i.test(e.message)) break;
      if (e.status === 401 || e.status === 403) break;
    }
  }
  throw lastErr || new Error('Gemini недоступен');
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { system, user, maxTokens = 1024 } = req.body;
  if (!user) return res.status(400).json({ error: 'Missing user message' });

  const groqKey = process.env.GROQ_API_KEY;
  const geminiKey = process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY;

  // Нет ни одного ключа
  if (!groqKey && !geminiKey) {
    return res.status(200).json({
      text: 'AI недоступен. Добавьте GEMINI_API_KEY (или GROQ_API_KEY) в настройках Vercel.'
    });
  }

  let geminiError = geminiKey ? '' : 'нет GEMINI_API_KEY';
  // 1. Gemini (Google)
  if (geminiKey) {
    try {
      const { text, model } = await askGemini(system, user, maxTokens, geminiKey);
      return res.status(200).json({ text, provider: 'gemini', model });
    } catch (err) {
      console.warn('Gemini failed, falling back to Groq:', err.message);
      geminiError = err.message;
      if (!groqKey) return res.status(200).json({ text: `Ошибка AI (Gemini): ${err.message}` });
    }
  }

  // 2. Groq (запасной)
  try {
    const text = await askGroq(system, user, maxTokens, groqKey);
    return res.status(200).json({ text, provider: 'groq', geminiStatus: geminiError ? String(geminiError).slice(0, 160) : undefined });
  } catch (err) {
    console.error('Groq failed:', err.message);
    return res.status(200).json({ text: `Ошибка AI. Gemini: ${geminiError}. Groq: ${err.message}` });
  }
}
