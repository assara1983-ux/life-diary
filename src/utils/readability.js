// src/utils/readability.js
// Корректор контраста: следит за текстом на экране и чинит то, что плохо читается.
//  • Текст на однотонном фоне с контрастом ниже 4.5 : 1 (белое на светлом, золото
//    на бежевом, бледно-серое) становится тёмным: золотые оттенки — тёмным золотом,
//    остальное — тёмно-синим (или светлым, если фон тёмный).
//  • Текст поверх фотографий/иллюстраций получает тень-подложку, чтобы не терялся.
// Работает на всех экранах, включая появляющиеся позже (MutationObserver).

const DARK_NAVY = '#0A2540';
const DARK_GOLD = '#6E5208';
const LIGHT = '#FAF3E0';
const MIN_CONTRAST = 4.5;

function parseColor(str) {
  const m = String(str).match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
}

function lum({ r, g, b }) {
  const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(a, b) {
  const l1 = lum(a), l2 = lum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function blend(fg, bg) {
  const a = fg.a;
  return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 };
}

const PAGE_BG = { r: 245, g: 232, b: 199, a: 1 };

/** Фон под элементом: { color } для однотонного или { image: true } если под ним картинка/градиент */
function backgroundOf(el) {
  let node = el;
  const layers = [];
  while (node && node.nodeType === 1) {
    // подсказка из разметки: «здесь фон однотонный, такого цвета»
    if (node.dataset && node.dataset.ldBg) {
      const hex = node.dataset.ldBg.replace('#', '');
      const solid = { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16), a: 1 };
      let color = solid;
      while (layers.length) color = blend(layers.pop(), color);
      return { color };
    }
    const cs = getComputedStyle(node);
    if (cs.backgroundImage && cs.backgroundImage !== 'none') {
      if (/url\(/.test(cs.backgroundImage)) return { image: true, node };
      // градиент — считаем однотонным фоном со средним цветом
      const stops = (cs.backgroundImage.match(/rgba?\([^)]+\)/g) || []).map(parseColor).filter(Boolean);
      if (stops.length) {
        const avg = stops.reduce((a, c) => ({ r: a.r + c.r / stops.length, g: a.g + c.g / stops.length, b: a.b + c.b / stops.length, a: a.a + c.a / stops.length }), { r: 0, g: 0, b: 0, a: 0 });
        layers.push(avg);
        if (avg.a >= 0.95) break;
      }
    }
    if (node.tagName === 'IMG' || node.tagName === 'svg') return { image: true, node };
    const c = parseColor(cs.backgroundColor);
    if (c && c.a > 0) {
      layers.push(c);
      if (c.a >= 0.95) break;
    }
    // картинка-подложка рядом (абсолютно позиционированная <img> у предка)
    if (node !== el && node.querySelector(':scope > img, :scope > picture')) return { image: true, node };
    node = node.parentElement;
  }
  let color = layers.length && layers[layers.length - 1].a >= 0.95 ? layers.pop() : PAGE_BG;
  while (layers.length) color = blend(layers.pop(), color);
  return { color };
}

function hasOwnText(el) {
  for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim()) return true;
  return false;
}

function isGoldish({ r, g, b }) {
  return r > 150 && g > 110 && b < 120 && r > b + 60;
}

function fixElement(el) {
  if (el.dataset.ldContrast) return;
  if (!hasOwnText(el)) return;
  const tag = el.tagName;
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'OPTION') return;
  const cs = getComputedStyle(el);
  if (cs.visibility === 'hidden' || cs.display === 'none') return;
  const fg = parseColor(cs.color);
  if (!fg) return;

  const bg = backgroundOf(el);
  el.dataset.ldContrast = '1';

  if (bg.image) {
    // текст поверх картинки — тень-подложка в зависимости от цвета текста
    if (cs.textShadow && cs.textShadow !== 'none') return;
    selfTouched.add(el);
    el.dataset.ldShadow = '1';
    el.style.textShadow = lum(fg) > 0.35
      ? '0 1px 2px rgba(0,0,0,0.85), 0 0 8px rgba(0,0,0,0.55)'
      : '0 0 3px rgba(250,243,224,0.95), 0 0 8px rgba(250,243,224,0.8)';
    return;
  }

  const shown = fg.a < 1 ? blend(fg, bg.color) : fg;
  if (contrast(shown, bg.color) >= MIN_CONTRAST) return;

  const darkBg = lum(bg.color) < 0.25;
  let next;
  if (darkBg) next = LIGHT;
  else next = isGoldish(fg) ? DARK_GOLD : DARK_NAVY;
  selfTouched.add(el);
  el.dataset.ldOrigColor = el.style.color || '';
  el.style.setProperty('color', next, 'important');
}

// счётчик наших собственных правок стиля, чтобы не реагировать на них
const selfCount = new WeakMap();
const selfTouched = {
  add(el) { selfCount.set(el, (selfCount.get(el) || 0) + 1); },
  has(el) { return (selfCount.get(el) || 0) > 0; },
  delete(el) { const n = (selfCount.get(el) || 0) - 1; if (n > 0) selfCount.set(el, n); else selfCount.delete(el); },
};
let queued = new Set();
let scheduled = false;

function flush() {
  scheduled = false;
  const roots = [...queued]; queued = new Set();
  for (const root of roots) {
    if (!root.isConnected) continue;
    fixElement(root);
    root.querySelectorAll('*').forEach(fixElement);
  }
}

function schedule(node) {
  if (!node || node.nodeType !== 1) return;
  queued.add(node);
  if (!scheduled) {
    scheduled = true;
    (window.requestIdleCallback || (cb => setTimeout(cb, 120)))(flush, { timeout: 400 });
  }
}

export function installReadability() {
  if (typeof window === 'undefined' || window.__ldReadability) return;
  window.__ldReadability = true;
  const start = () => {
    schedule(document.body);
    new MutationObserver(muts => {
      for (const m of muts) {
        if (m.type === 'childList') m.addedNodes.forEach(schedule);
        else if (m.type === 'attributes' && m.target.nodeType === 1) {
          const t = m.target;
          if (selfTouched.has(t)) { selfTouched.delete(t); continue; } // наша же правка
          // стиль поменялся (например, вкладка стала активной) — вернуть исходное и проверить заново
          if (t.dataset.ldContrast) {
            delete t.dataset.ldContrast;
            if ('ldOrigColor' in t.dataset) {
              if (t.style.color) { selfTouched.add(t); t.style.removeProperty('color'); }
              if (t.dataset.ldOrigColor) { selfTouched.add(t); t.style.color = t.dataset.ldOrigColor; }
              delete t.dataset.ldOrigColor;
            }
            if (t.dataset.ldShadow) { selfTouched.add(t); t.style.textShadow = ''; delete t.dataset.ldShadow; }
          }
          schedule(t);
        }
      }
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
}
