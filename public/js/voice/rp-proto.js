// «Remote Play»: протокол вводов гостя (docs/REMOTE-PLAY.md). Чистые функции без DOM — модуль общий
// для браузера (гость кодирует, стример проверяет) и сервера (запасной путь через сокет, server/remote-play.js).
//
// Сообщения (то, что получает мост приложения для ПК window.sozvonDesktop.remoteInput.send):
//   {t:'k', code, d}            клавиша (KeyboardEvent.code), d — нажата/отпущена
//   {t:'mm', x, y}              мышь абсолютно: доля кадра трансляции 0..1
//   {t:'mr', dx, dy}            мышь относительно (pointer lock)
//   {t:'mb', b, d}              кнопка мыши 0..4 (как MouseEvent.button)
//   {t:'mw', dx, dy}            колесо: deltaX/deltaY в пикселях
//   {t:'gp', slot, b, lt, rt, lx, ly, rx, ry}  геймпад XUSB: b — маска кнопок, курки 0..255, оси −32768..32767
//   {t:'unplug', slot}          отключить виртуальный геймпад
//   {t:'reset'}                 отпустить всё нажатое
// Слот геймпада выбирает не гость: стример (и сервер) подставляют слот сессии гостя.

export const RP_MAX_GUESTS = 4;
export const RP_MAX_BATCH = 64;          // сообщений в одной пачке
export const RP_MODES = ['gamepad', 'full'];
export const RP_GAMEPAD_TYPES = new Set(['gp', 'unplug']); // режим «Только геймпад»
// ненадёжный неупорядоченный канал: важнее последнее значение; остальное — надёжный упорядоченный
export const RP_LOSSY_TYPES = new Set(['mm', 'mr', 'gp']);

/** Маски кнопок XUSB (XINPUT_GAMEPAD_*) */
export const XUSB = Object.freeze({
  UP: 0x0001, DOWN: 0x0002, LEFT: 0x0004, RIGHT: 0x0008,
  START: 0x0010, BACK: 0x0020, LS: 0x0040, RS: 0x0080,
  LB: 0x0100, RB: 0x0200, GUIDE: 0x0400,
  A: 0x1000, B: 0x2000, X: 0x4000, Y: 0x8000,
});

// Стандартная раскладка Gamepad API (index → маска); 6/7 — курки, идут в lt/rt
const STANDARD_BUTTONS = [
  XUSB.A, XUSB.B, XUSB.X, XUSB.Y, XUSB.LB, XUSB.RB, 0, 0,
  XUSB.BACK, XUSB.START, XUSB.LS, XUSB.RS, XUSB.UP, XUSB.DOWN, XUSB.LEFT, XUSB.RIGHT, XUSB.GUIDE,
];
const ALL_BUTTONS = Object.values(XUSB).reduce((a, b) => a | b, 0);

export const DEADZONE = 0.08;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const axis16 = (v) => clamp(Math.round(num(v) * 32767), -32768, 32767);
const pressed = (b) => !!b && (b.pressed === true || num(b.value) > 0.5);

/**
 * Стик: [x, y] в −1..1 (ось Y вверх — плюс, как в XInput). Мёртвая зона радиальная — дрожание стика
 * в покое не уходит в игру; дальше значения как есть (свои мёртвые зоны и кривые игра делает сама).
 */
function stick(ax, ay, dz) {
  const x = num(ax); const y = -num(ay);
  if (Math.hypot(x, y) < dz) return [0, 0];
  return [clamp(x, -1, 1), clamp(y, -1, 1)];
}

/** Gamepad (стандартная раскладка) → {b, lt, rt, lx, ly, rx, ry}; null — геймпада нет */
export function padToXusb(pad, dz = DEADZONE) {
  if (!pad) return null;
  const btn = pad.buttons || [];
  const ax = pad.axes || [];
  let b = 0;
  for (let i = 0; i < STANDARD_BUTTONS.length; i++) if (STANDARD_BUTTONS[i] && pressed(btn[i])) b |= STANDARD_BUTTONS[i];
  const trig = (x) => clamp(Math.round(num(x?.value ?? (x?.pressed ? 1 : 0)) * 255), 0, 255);
  const [lx, ly] = stick(ax[0], ax[1], dz);
  const [rx, ry] = stick(ax[2], ax[3], dz);
  return { b, lt: trig(btn[6]), rt: trig(btn[7]), lx: axis16(lx), ly: axis16(ly), rx: axis16(rx), ry: axis16(ry) };
}

export const NEUTRAL_PAD = Object.freeze({ b: 0, lt: 0, rt: 0, lx: 0, ly: 0, rx: 0, ry: 0 });
export const samePad = (a, b) => !!a && !!b && a.b === b.b && a.lt === b.lt && a.rt === b.rt
  && a.lx === b.lx && a.ly === b.ly && a.rx === b.rx && a.ry === b.ry;

/**
 * Точка курсора → доля кадра видео 0..1 с учётом полей (object-fit: contain — чёрные полосы, cover — обрезка).
 * rect — getBoundingClientRect() элемента <video>; null — кадр ещё неизвестен.
 */
export function videoPoint(rect, videoW, videoH, fit, clientX, clientY) {
  if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null;
  let cw = rect.width; let ch = rect.height;
  if (videoW > 0 && videoH > 0 && fit !== 'fill') {
    const s = fit === 'cover' ? Math.max(rect.width / videoW, rect.height / videoH) : Math.min(rect.width / videoW, rect.height / videoH);
    cw = videoW * s; ch = videoH * s;
  }
  const ox = rect.left + (rect.width - cw) / 2;
  const oy = rect.top + (rect.height - ch) / 2;
  return { x: clamp((clientX - ox) / cw, 0, 1), y: clamp((clientY - oy) / ch, 0, 1) };
}

const int = (v, lo, hi) => clamp(Math.round(num(v)), lo, hi);
const CODE_RE = /^[A-Za-z0-9]{1,32}$/;

/** Одно сообщение → чистая копия или null (неизвестный тип/мусор/не разрешено режимом) */
export function cleanMessage(m, { mode, slot }) {
  if (!m || typeof m !== 'object' || typeof m.t !== 'string') return null;
  if (mode !== 'full' && !RP_GAMEPAD_TYPES.has(m.t)) return null;
  switch (m.t) {
    case 'gp': return {
      t: 'gp', slot, b: int(m.b, 0, 0xffff) & ALL_BUTTONS, lt: int(m.lt, 0, 255), rt: int(m.rt, 0, 255),
      lx: int(m.lx, -32768, 32767), ly: int(m.ly, -32768, 32767), rx: int(m.rx, -32768, 32767), ry: int(m.ry, -32768, 32767),
    };
    case 'unplug': return { t: 'unplug', slot };
    case 'k': return typeof m.code === 'string' && CODE_RE.test(m.code) && typeof m.d === 'boolean' ? { t: 'k', code: m.code, d: m.d } : null;
    case 'mm': return { t: 'mm', x: clamp(num(m.x), 0, 1), y: clamp(num(m.y), 0, 1) };
    case 'mr': return { t: 'mr', dx: int(m.dx, -4000, 4000), dy: int(m.dy, -4000, 4000) };
    case 'mb': return Number.isInteger(m.b) && m.b >= 0 && m.b <= 4 && typeof m.d === 'boolean' ? { t: 'mb', b: m.b, d: m.d } : null;
    case 'mw': return { t: 'mw', dx: int(m.dx, -4000, 4000), dy: int(m.dy, -4000, 4000) };
    case 'reset': return { t: 'reset' };
    default: return null;
  }
}

/**
 * Пачка от гостя → то, что можно передать в мост: только разрешённые режимом типы, слот гостя,
 * числа в допустимых пределах. Слишком большая пачка отбрасывается целиком (null).
 */
export function cleanBatch(batch, session) {
  if (!Array.isArray(batch) || batch.length > RP_MAX_BATCH) return null;
  const out = [];
  for (const m of batch) {
    const c = cleanMessage(m, session);
    if (c) out.push(c);
  }
  return out;
}

/** Окно частоты: не больше limit событий за windowMs (на ключ) */
export class RateWindow {
  constructor(limit, windowMs = 1000) { this.limit = limit; this.windowMs = windowMs; this.count = 0; this.reset = 0; }
  take(n = 1, now = Date.now()) {
    if (now >= this.reset) { this.count = 0; this.reset = now + this.windowMs; }
    if (this.count + n > this.limit) return false;
    this.count += n;
    return true;
  }
}
