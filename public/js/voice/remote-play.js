// «Remote Play»: гость из голосового канала управляет игрой стримера, как Steam Remote Play Together (docs/REMOTE-PLAY.md).
//
// Стример — в приложении для ПК на Windows: нажатия делает мост window.sozvonDesktop.remoteInput (виртуальный
// геймпад ViGEmBus, клавиатура и мышь — SendInput). Здесь — всё остальное:
//   • стример: запросы, выдача/отзыв, ПРОВЕРКА каждого сообщения (гость с активной сессией, режим разрешает тип,
//     слот гостя, лимиты частоты) и только потом remoteInput.send();
//   • гость: геймпад (Gamepad API), в полном режиме — клавиатура и мышь при «захвате» видео трансляции;
//     отправка по DataChannel голосового пира (rtc.js), пока канал не открыт или упал — через сервер (rp:input).
// Сервер (server/remote-play.js) только сигнализирует, хранит сессии и сам режет запасной путь. Протокол — rp-proto.js.
import { state, notify, findUser } from '../state.js';
import { emit, emitAck } from '../socket.js';
import { displayName } from '../util.js';
import { toast, toastError } from '../ui/toasts.js';
import { rtc } from './rtc.js';
import {
  cleanBatch, padToXusb, samePad, videoPoint, RateWindow, NEUTRAL_PAD, RP_MAX_BATCH, RP_MAX_GUESTS,
} from './rp-proto.js';

const REQUEST_TTL_MS = 60_000;  // окно запроса у стримера (столько же ждёт сервер)
const PULSE_MS = 250;           // геймпад: «пульс» последнего состояния, даже если ничего не менялось
const STALE_PAD_MS = 1500;      // стример: от гостя давно нет геймпада — отпустить его стики/кнопки
const ESC_HOLD_MS = 1000;       // гость: удерживать Esc — выйти из захвата
const HOST_BATCHES = 300;       // стример: пачек в секунду от одного гостя
const HOST_MESSAGES = 3000;     // стример: сообщений в секунду от одного гостя
const LOSSY_BUFFER = 16 * 1024; // ненадёжный канал забит — кадр пропускаем (следующий всё равно новее)
const LS_DC = 'sozvon.rp.dc';       // 'off' — не открывать DataChannel (отладка: только через сервер)
const LS_MOUSE = 'sozvon.rp.mouse'; // 'relative' (pointer lock, по умолчанию) | 'absolute'

const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* ignore */ } };

/** Мост приложения для ПК с поддержкой управления (Windows, Astra 1.8+); null — нет */
const bridge = () => {
  const D = window.sozvonDesktop;
  return D?.isDesktop && D.remoteInput?.supported ? D.remoteInput : null;
};
export const remotePlaySupported = () => !!bridge();

export const MODE_LABEL = { gamepad: 'геймпад', full: 'геймпад, клавиатура и мышь' };

/** Имя участника моего голосового канала по socketId */
export function memberName(socketId) {
  const list = state.myVoice ? state.voice[state.myVoice.channelId] || [] : [];
  const m = list.find((x) => x.socketId === socketId);
  if (!m) return 'Участник';
  return displayName({ ...m, ...(findUser(m.userId) || {}) });
}

const changed = () => notify('remotePlay');

// ======================= стример =======================
export const host = {
  guests: new Map(),    // socketId гостя -> { userId, mode, slot, rate, msgRate, lastGpAt, padActive }
  requests: new Map(),  // socketId -> { userId, at, timer }
  active: false,        // мост запущен (remoteInput.start)
  info: null,           // { gamepad, reason, panicKey, vigemUrl }
  stats: { received: 0, forwarded: 0, dropped: 0, dc: 0, ws: 0 },
};
let starting = null;
let bridgeHooked = false;
let watchdog = null;

function bridgeSend(batch) {
  const b = bridge();
  if (!b || !batch.length) return;
  try { b.send(batch); host.stats.forwarded += batch.length; } catch (e) { console.warn('[rp] send', e); }
}

function hookBridge() {
  const b = bridge();
  if (!b || bridgeHooked) return;
  bridgeHooked = true;
  try {
    // горячая клавиша стримера (работает и в игре): отключить всех
    b.onPanic?.(() => {
      if (!host.guests.size) return;
      revokeAll('panic');
      toast('Управление отключено у всех гостей', 'ok', 4000);
    });
    b.onState?.((st) => {
      if (!st) return;
      if (host.info) host.info = { ...host.info, gamepad: !!st.gamepad, reason: st.reason || null };
      // 'restarting' — помощник упал и приложение сейчас же поднимет его снова (нажатое отпустит само): гостей не трогаем
      if (st.active === false && host.active && st.reason !== 'restarting') {
        // помощник ввода остановился насовсем (сбой/закрыт) — гости больше ничего не нажимают
        host.active = false;
        if (host.guests.size) {
          revokeAll('bridge');
          toast(`Управление остановлено${st.reason ? `: ${reasonText(st.reason)}` : ''}`, 'error', 6000);
        }
      }
      changed();
    });
  } catch (e) { console.warn('[rp] мост', e); }
}

function reasonText(r) {
  return ({
    'no-vigem': 'не установлен драйвер ViGEmBus',
    'no-helper': 'нет помощника ввода',
    'not-windows': 'нужна Windows',
    denied: 'нет разрешения',
  })[r] || String(r || 'неизвестная ошибка');
}

async function startBridge() {
  if (host.active) return true;
  const b = bridge();
  if (!b) { toast('Управление доступно только в приложении Astra для Windows 1.8+'); return false; }
  hookBridge();
  starting ||= (async () => {
    let r;
    try { r = await b.start(); } catch (e) { r = { ok: false, reason: e?.message }; }
    if (!r?.ok) {
      toast(`Не удалось включить управление: ${reasonText(r?.reason)}`, 'error', 6000);
      return false;
    }
    host.active = true;
    host.info = { gamepad: !!r.gamepad, reason: r.reason || null, panicKey: String(r.panicKey || ''), vigemUrl: String(b.vigemUrl || '') };
    if (!watchdog) watchdog = setInterval(releaseStalePads, 500);
    return true;
  })();
  try { return await starting; } finally { starting = null; }
}

function stopBridge() {
  if (!host.active) return;
  host.active = false;
  clearInterval(watchdog);
  watchdog = null;
  try { bridge()?.stop(); } catch (e) { console.warn('[rp] stop', e); }
}

/** Гость давно не присылал геймпад (вкладка уснула, связь пропала) — стики и кнопки в покой */
function releaseStalePads() {
  const now = Date.now();
  for (const g of host.guests.values()) {
    if (g.padActive && now - g.lastGpAt > STALE_PAD_MS) {
      g.padActive = false;
      bridgeSend([{ t: 'gp', slot: g.slot, ...NEUTRAL_PAD }]);
    }
  }
}

function dropRequest(id) {
  const r = host.requests.get(id);
  if (!r) return;
  clearTimeout(r.timer);
  host.requests.delete(id);
  changed();
}

/** Стример: выдать управление гостю (из окна запроса; повторно — сменить режим) */
export async function grant(viewerSocketId, mode) {
  if (!state.streaming) { toast('Сначала включите демонстрацию экрана'); return false; }
  if (!(await startBridge())) return false;
  let res;
  try {
    res = await emitAck('rp:grant', { viewerSocketId, mode });
  } catch (e) {
    toastError(e);
    // не вышло (мест нет, гость ушёл): запрос закрываем и на сервере — гость узнает и сможет попросить снова
    if (!host.guests.has(viewerSocketId)) deny(viewerSocketId);
    if (!host.guests.size) stopBridge();
    return false;
  }
  const prev = host.guests.get(viewerSocketId);
  host.guests.set(viewerSocketId, prev ? { ...prev, mode: res.mode } : {
    userId: host.requests.get(viewerSocketId)?.userId || null, mode: res.mode, slot: res.slot,
    rate: new RateWindow(HOST_BATCHES), msgRate: new RateWindow(HOST_MESSAGES), lastGpAt: 0, padActive: false,
  });
  dropRequest(viewerSocketId);
  changed();
  return true;
}

export function deny(viewerSocketId) {
  dropRequest(viewerSocketId);
  emit('rp:deny', { viewerSocketId });
}

/** Конец сессии гостя у стримера: сразу перестаём принимать его вводы, отпускаем всё и вынимаем геймпад */
function endGuestLocal(id) {
  const g = host.guests.get(id);
  if (!g) return false;
  host.guests.delete(id);
  bridgeSend([{ t: 'unplug', slot: g.slot }, { t: 'reset' }]);
  if (!host.guests.size) stopBridge();
  changed();
  return true;
}

export function revoke(viewerSocketId) {
  endGuestLocal(viewerSocketId); // сначала локально — сообщения гостя игнорируются немедленно
  emit('rp:revoke', { viewerSocketId });
}

export function revokeAll(reason = 'revoked') {
  for (const id of [...host.guests.keys()]) endGuestLocal(id);
  emit('rp:revoke', { all: true, reason: reason === 'panic' ? 'panic' : 'revoked' });
}

/** Пачка вводов от гостя (DataChannel или запасной путь через сервер) → проверки → мост */
function receive(from, batch, via) {
  const g = host.guests.get(from);
  if (!g || !host.active || !Array.isArray(batch) || batch.length > RP_MAX_BATCH
    || !g.rate.take() || !g.msgRate.take(batch.length)) {
    host.stats.dropped += Array.isArray(batch) ? batch.length : 1;
    return;
  }
  host.stats.received += batch.length;
  host.stats[via] += 1;
  const clean = cleanBatch(batch, g); // режим, слот гостя, пределы чисел
  host.stats.dropped += batch.length - clean.length;
  for (const m of clean) {
    if (m.t === 'gp') { g.lastGpAt = Date.now(); g.padActive = !samePad(m, NEUTRAL_PAD); }
    if (m.t === 'unplug') g.padActive = false;
  }
  bridgeSend(clean);
}

// DataChannel от собеседника: принимаем только «rp-*»; кто прислал — проверяет receive() на каждом сообщении
rtc.onDataChannel = (peer, ch) => {
  if (!/^rp-(fast|sure)$/.test(ch.label) || !bridge()) { try { ch.close(); } catch { /* ignore */ } return; }
  ch.onmessage = (e) => {
    if (typeof e.data !== 'string' || e.data.length > 16384) { host.stats.dropped++; return; }
    let batch;
    try { batch = JSON.parse(e.data); } catch { host.stats.dropped++; return; }
    receive(peer.id, batch, 'dc');
  };
};

function onRequested({ fromSocketId, userId } = {}) {
  if (typeof fromSocketId !== 'string' || !bridge()) return;
  dropRequest(fromSocketId);
  const timer = setTimeout(() => { if (host.requests.has(fromSocketId)) deny(fromSocketId); }, REQUEST_TTL_MS);
  host.requests.set(fromSocketId, { userId: userId || null, at: Date.now(), timer });
  changed();
}

const ENDED_TEXT = {
  returned: (n) => `${n} вернул(а) управление`,
  'guest-left': (n) => `${n} вышел(а) из канала — управление отключено`,
};

// ======================= гость =======================
export const guest = {
  session: null,  // { hostSocketId, mode, slot }
  pending: null,  // { hostSocketId, until }
  padSeen: false, // геймпад виден Gamepad API (до первого нажатия браузер его не показывает)
  capture: null,  // захват клавиатуры/мыши (полный режим)
  stats: { dc: 0, ws: 0, skipped: 0 },
};
let link = null;
let raf = 0;
let pad = { last: null, sentAt: 0 };

const useDc = () => lsGet(LS_DC) !== 'off';
export const mouseMode = () => (lsGet(LS_MOUSE) === 'absolute' ? 'absolute' : 'relative');
export function setMouseMode(m) {
  lsSet(LS_MOUSE, m === 'absolute' ? 'absolute' : null);
  if (guest.capture) endCapture();
  changed();
}

/** Канал вводов к стримеру: два DataChannel на голосовом пире (ненадёжный + надёжный), иначе — сервер */
class InputLink {
  constructor(hostId) {
    this.hostId = hostId;
    this.fast = null;   // ненадёжный неупорядоченный: mm/mr/gp — важнее последнее значение
    this.sure = null;   // надёжный упорядоченный: клавиши, кнопки, колесо, reset
    this.peer = null;   // пир, на котором открыты каналы (пересоздан — открыть заново)
    this.closed = false;
    this.retry = null;
    this.tries = 0;
  }

  open() {
    clearTimeout(this.retry);
    if (this.closed || !useDc()) return;
    const peer = rtc.peers.get(this.hostId);
    if (!peer) { this.later(); return; }
    this.drop();
    this.peer = peer;
    this.fast = peer.openChannel('rp-fast', { ordered: false, maxRetransmits: 0 });
    this.sure = peer.openChannel('rp-sure', { ordered: true });
    for (const ch of [this.fast, this.sure]) {
      if (!ch) continue;
      ch.onopen = () => { this.tries = 0; changed(); };
      ch.onclose = () => this.lost(ch);
      ch.onerror = () => this.lost(ch);
    }
  }

  later() {
    if (this.closed || this.tries++ > 20) return;
    this.retry = setTimeout(() => this.open(), Math.min(10_000, 1000 * this.tries));
  }

  /** Канал упал — до переоткрытия всё идёт через сервер */
  lost(ch) {
    if (this.closed || (ch !== this.fast && ch !== this.sure)) return;
    this.drop();
    changed();
    this.later();
  }

  drop() {
    for (const ch of [this.fast, this.sure]) {
      if (!ch) continue;
      ch.onopen = ch.onclose = ch.onerror = null;
      try { ch.close(); } catch { /* ignore */ }
    }
    this.fast = this.sure = null;
  }

  get direct() { return this.fast?.readyState === 'open' && this.sure?.readyState === 'open'; }

  send(batch, lossy) {
    if (!batch.length) return;
    const ch = lossy ? this.fast : this.sure;
    if (useDc() && ch?.readyState === 'open') {
      if (lossy && ch.bufferedAmount > LOSSY_BUFFER) { guest.stats.skipped++; return; }
      try { ch.send(JSON.stringify(batch)); guest.stats.dc++; return; } catch { /* через сервер */ }
    }
    emit('rp:input', { hostSocketId: this.hostId, batch });
    guest.stats.ws++;
  }

  close() {
    this.closed = true;
    clearTimeout(this.retry);
    this.drop();
  }
}

/** Гость: попросить управление игрой стримера */
export async function requestControl(hostSocketId) {
  if (guest.session) { toast('Сначала верните управление'); return; }
  try {
    await emitAck('rp:request', { hostSocketId });
    guest.pending = { hostSocketId, until: Date.now() + REQUEST_TTL_MS };
    setTimeout(() => { if (guest.pending?.hostSocketId === hostSocketId && guest.pending.until <= Date.now()) { guest.pending = null; changed(); } }, REQUEST_TTL_MS + 50);
    changed();
  } catch (e) {
    toastError(e);
  }
}

/** Гость: «Вернуть управление» */
export function returnControl() {
  if (!guest.session && !guest.pending) return;
  stopGuest();
  guest.pending = null;
  emit('rp:leave');
  changed();
}

function startGuest({ hostSocketId, mode, slot }) {
  const same = guest.session?.hostSocketId === hostSocketId;
  guest.session = { hostSocketId, mode: mode === 'full' ? 'full' : 'gamepad', slot };
  guest.pending = null;
  if (!same) {
    link?.close();
    link = new InputLink(hostSocketId);
    link.open();
    pad = { last: null, sentAt: 0 };
  }
  if (guest.session.mode !== 'full') endCapture();
  if (!raf) raf = requestAnimationFrame(tick);
  changed();
}

function stopGuest() {
  endCapture();
  cancelAnimationFrame(raf);
  raf = 0;
  link?.close();
  link = null;
  guest.session = null;
  guest.padSeen = false;
  changed();
}

function send(batch, lossy) { link?.send(batch, lossy); }

/** Первый подключённый геймпад (если их несколько — тот, что трогали последним) */
function readPad() {
  let best = null;
  let list = [];
  try { list = navigator.getGamepads?.() || []; } catch { /* нет доступа */ }
  for (const p of list) if (p && p.connected !== false && (!best || (p.timestamp || 0) > (best.timestamp || 0))) best = p;
  return best;
}

function pollPad(now) {
  const st = padToXusb(readPad());
  if (!st) {
    if (guest.padSeen) { guest.padSeen = false; pad.last = null; send([{ t: 'unplug' }], false); changed(); }
    return;
  }
  if (!guest.padSeen) { guest.padSeen = true; changed(); }
  if (!samePad(st, pad.last) || now - pad.sentAt >= PULSE_MS) {
    send([{ t: 'gp', ...st }], true);
    pad.last = st;
    pad.sentAt = now;
  }
}

function tick() {
  raf = guest.session ? requestAnimationFrame(tick) : 0;
  if (!guest.session) return;
  const now = performance.now();
  pollPad(now);
  // плитку с видео убрали (ушли в текстовый канал, трансляция пропала) — захват заканчивается
  if (guest.capture && !guest.capture.video.isConnected) endCapture();
  flushMouse();
}

// ---------- захват клавиатуры и мыши (полный режим) ----------
function isTyping(el) {
  if (!el || el === document.body) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return !['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color'].includes((el.type || 'text').toLowerCase());
  return false;
}

function hostVideo() {
  const id = guest.session?.hostSocketId;
  if (!id) return null;
  return [...document.querySelectorAll('#stage-grid .tile--screen video')].find((v) => v.closest('.tile')?.dataset.socketId === id) || null;
}

function pointOf(video, e) {
  const fit = getComputedStyle(video).objectFit || 'contain';
  return videoPoint(video.getBoundingClientRect(), video.videoWidth, video.videoHeight, fit, e.clientX, e.clientY);
}

function inside(video, e) {
  const r = video.getBoundingClientRect();
  return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
}

/** Ожидающее движение мыши → в пачку (перед кнопкой — в ту же надёжную пачку, иначе клик «уедет») */
function takeMotion() {
  const c = guest.capture;
  const out = [];
  if (!c) return out;
  if (c.mr.dx || c.mr.dy) { out.push({ t: 'mr', dx: Math.round(c.mr.dx), dy: Math.round(c.mr.dy) }); c.mr = { dx: 0, dy: 0 }; }
  if (c.mm && (c.mm.x !== c.mmSent?.x || c.mm.y !== c.mmSent?.y)) { out.push({ t: 'mm', x: c.mm.x, y: c.mm.y }); c.mmSent = c.mm; }
  return out;
}

function flushMouse() {
  const c = guest.capture;
  if (!c) return;
  send(takeMotion(), true);
  if (c.mw.dx || c.mw.dy) {
    send([{ t: 'mw', dx: Math.round(c.mw.dx), dy: Math.round(c.mw.dy) }], false);
    c.mw = { dx: 0, dy: 0 };
  }
}

const WHEEL_SCALE = [1, 16, 800]; // deltaMode: пиксели / строки / страницы → пиксели

const handlers = {
  keydown(e) {
    const c = guest.capture;
    if (!c || isTyping(e.target) || isTyping(document.activeElement) || !e.code) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.code === 'Escape' && !c.escTimer) c.escTimer = setTimeout(() => endCapture(), ESC_HOLD_MS);
    if (e.repeat || c.keys.has(e.code)) return; // автоповтор делает сама система стримера
    c.keys.add(e.code);
    send([{ t: 'k', code: e.code, d: true }], false);
  },
  keyup(e) {
    const c = guest.capture;
    if (!c) return;
    if (e.code === 'Escape') { clearTimeout(c.escTimer); c.escTimer = null; }
    if (!c.keys.delete(e.code)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    send([{ t: 'k', code: e.code, d: false }], false);
  },
  mousemove(e) {
    const c = guest.capture;
    if (!c) return;
    if (c.locked) { c.mr.dx += e.movementX || 0; c.mr.dy += e.movementY || 0; return; }
    if (!c.wantLock && inside(c.video, e)) c.mm = pointOf(c.video, e) || c.mm; // ждём захвата — позицию не шлём
  },
  mousedown(e) {
    const c = guest.capture;
    if (!c) return;
    if (!c.locked && !inside(c.video, e)) { endCapture(); return; } // щелчок мимо видео — выход из захвата
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!c.locked) c.mm = pointOf(c.video, e) || c.mm;
    if (e.button < 0 || e.button > 4) return;
    c.buttons.add(e.button);
    send([...takeMotion(), { t: 'mb', b: e.button, d: true }], false);
  },
  mouseup(e) {
    const c = guest.capture;
    if (!c || !c.buttons.delete(e.button)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    send([...takeMotion(), { t: 'mb', b: e.button, d: false }], false);
  },
  click(e) {
    const c = guest.capture;
    if (c && (c.locked || inside(c.video, e))) { e.preventDefault(); e.stopImmediatePropagation(); }
  },
  wheel(e) {
    const c = guest.capture;
    if (!c || (!c.locked && !inside(c.video, e))) return;
    e.preventDefault();
    const k = WHEEL_SCALE[e.deltaMode] || 1;
    c.mw.dx += e.deltaX * k;
    c.mw.dy += e.deltaY * k;
  },
  contextmenu(e) {
    const c = guest.capture;
    if (c && (c.locked || inside(c.video, e))) e.preventDefault();
  },
};

function onPointerLock() {
  const c = guest.capture;
  if (!c) return;
  if (document.pointerLockElement === c.video) { c.locked = true; changed(); return; }
  if (c.locked) endCapture(); // Esc: браузер сам снял захват мыши
}
function onPointerLockError() {
  const c = guest.capture;
  if (c) { c.locked = false; c.wantLock = false; changed(); } // без захвата мыши — абсолютные координаты
}
function onBlur() { if (guest.capture) endCapture(); }
function onVisibility() {
  if (document.visibilityState !== 'hidden') return;
  if (guest.capture) endCapture();
  // вкладка уснула: геймпад больше не опрашивается — стики и кнопки в покой
  if (guest.session && guest.padSeen) { send([{ t: 'gp', ...NEUTRAL_PAD }], false); pad.last = null; }
}
function onFullscreen() {
  if (!guest.capture) return;
  if (document.fullscreenElement) navigator.keyboard?.lock?.().catch(() => {});
  else navigator.keyboard?.unlock?.();
}

/** Гость (полный режим): щёлкнул по видео трансляции стримера → клавиатура и мышь уходят в игру */
export function startCapture(video) {
  if (guest.session?.mode !== 'full' || !video || guest.capture) return false;
  const c = { video, locked: false, wantLock: false, keys: new Set(), buttons: new Set(), mr: { dx: 0, dy: 0 }, mw: { dx: 0, dy: 0 }, mm: null, mmSent: null, escTimer: null };
  guest.capture = c;
  for (const [ev, fn] of Object.entries(handlers)) window.addEventListener(ev, fn, { capture: true, passive: false });
  document.addEventListener('pointerlockchange', onPointerLock);
  document.addEventListener('pointerlockerror', onPointerLockError);
  window.addEventListener('blur', onBlur);
  document.addEventListener('fullscreenchange', onFullscreen);
  if (mouseMode() === 'relative' && video.requestPointerLock) {
    c.wantLock = true;
    // браузер молча не дал захват — работаем с абсолютными координатами
    c.lockTimer = setTimeout(() => { if (guest.capture === c && !c.locked) onPointerLockError(); }, 1500);
    const plain = () => { try { video.requestPointerLock()?.catch?.(onPointerLockError); } catch { onPointerLockError(); } };
    try {
      // без ускорения курсора ОС: движение ровно такое, как у мыши (где поддерживается)
      const p = video.requestPointerLock({ unadjustedMovement: true });
      if (p?.catch) p.catch(plain);
    } catch { plain(); }
  }
  onFullscreen(); // в полноэкранном просмотре — Keyboard Lock: Alt+Tab, Win и т. п. тоже уходят в игру
  changed();
  return true;
}

/** Выйти из захвата: отпустить всё, что гость держал нажатым */
export function endCapture() {
  const c = guest.capture;
  if (!c) return;
  guest.capture = null;
  clearTimeout(c.escTimer);
  clearTimeout(c.lockTimer);
  for (const [ev, fn] of Object.entries(handlers)) window.removeEventListener(ev, fn, { capture: true });
  document.removeEventListener('pointerlockchange', onPointerLock);
  document.removeEventListener('pointerlockerror', onPointerLockError);
  window.removeEventListener('blur', onBlur);
  document.removeEventListener('fullscreenchange', onFullscreen);
  if (document.pointerLockElement === c.video) document.exitPointerLock?.();
  navigator.keyboard?.unlock?.();
  if (guest.session) send([{ t: 'reset' }], false);
  changed();
}

/** Клик по плитке (voice-stage.js): у гостя в полном режиме клик по видео стримера начинает захват. true — обработан */
export function tileClick(tileEl, e) {
  const s = guest.session;
  if (!s || s.mode !== 'full' || tileEl.dataset.kind !== 'screen' || tileEl.dataset.socketId !== s.hostSocketId) return false;
  if (e.target.closest('button, input, a')) return false;
  const video = tileEl.querySelector(':scope > video');
  if (!video) return false;
  if (!guest.capture) startCapture(video);
  return true;
}

// ======================= голос и трансляция =======================
/** Я перестал транслировать: гости больше не управляют (сервер тоже завершит сессии) */
export function onStreamStopped() {
  for (const id of [...host.guests.keys()]) endGuestLocal(id);
  for (const id of [...host.requests.keys()]) dropRequest(id);
}

/** Я вышел из голосового канала (или связь оборвалась) */
export function onVoiceEnded() {
  onStreamStopped();
  stopGuest();
  guest.pending = null;
  changed();
}

/** Отладка (tests): window.__sozvon.remotePlay */
export function debug() {
  return {
    supported: remotePlaySupported(),
    host: {
      active: host.active, info: host.info, stats: { ...host.stats },
      guests: [...host.guests].map(([socketId, g]) => ({ socketId, mode: g.mode, slot: g.slot })),
      requests: [...host.requests.keys()],
    },
    guest: {
      session: guest.session, pending: guest.pending, padSeen: guest.padSeen, stats: { ...guest.stats },
      direct: !!link?.direct, capture: guest.capture ? { locked: guest.capture.locked } : null, mouse: mouseMode(),
    },
  };
}

export function initRemotePlay(on) {
  hookBridge();
  on('rp:requested', onRequested);
  on('rp:request-cancelled', ({ fromSocketId } = {}) => dropRequest(fromSocketId));
  on('rp:ended', ({ viewerSocketId, reason } = {}) => {
    const name = memberName(viewerSocketId);
    if (endGuestLocal(viewerSocketId) && ENDED_TEXT[reason]) toast(ENDED_TEXT[reason](name), '', 4000);
  });
  on('rp:input', ({ fromSocketId, batch } = {}) => receive(fromSocketId, batch, 'ws'));
  on('rp:granted', (p) => {
    if (!p || typeof p.hostSocketId !== 'string') return;
    const fresh = guest.session?.hostSocketId !== p.hostSocketId;
    startGuest(p);
    if (fresh) toast(`${memberName(p.hostSocketId)} дал(а) вам управление: ${MODE_LABEL[guest.session.mode]}`, 'ok', 5000);
  });
  on('rp:denied', ({ hostSocketId, reason } = {}) => {
    if (guest.pending?.hostSocketId !== hostSocketId) return;
    guest.pending = null;
    changed();
    if (reason === 'denied') toast(`${memberName(hostSocketId)} не дал(а) управление`, '', 4000);
  });
  on('rp:revoked', ({ hostSocketId, reason } = {}) => {
    if (guest.session?.hostSocketId !== hostSocketId) return;
    stopGuest();
    const text = {
      revoked: 'Стример отключил ваше управление', panic: 'Стример отключил управление у всех',
      'stream-stopped': 'Трансляция закончилась — управление отключено', 'host-left': 'Стример вышел — управление отключено',
      unsupported: 'Управление отключено', bridge: 'Управление отключено',
    }[reason];
    if (text) toast(text, '', 4000);
  });
  document.addEventListener('visibilitychange', onVisibility);
  rtc.onChange(() => {
    // пир к стримеру появился позже выдачи (или пересоздан) — открыть каналы заново
    const p = link && !link.closed ? rtc.peers.get(link.hostId) : null;
    if (p && p !== link.peer) link.open();
  });
  window.__sozvon = Object.assign(window.__sozvon || {}, {
    remotePlay: {
      debug, setMouseMode, host, guest, RP_MAX_GUESTS,
      // запасной путь через сервер (DataChannel не открывать/закрыть)
      setDataChannel: (v) => { lsSet(LS_DC, v ? null : 'off'); if (!v) link?.drop(); else link?.open(); changed(); },
      _send: (batch, lossy = false) => send(batch, lossy), // tests: «сырая» пачка гостя как есть
    },
  });
}
