'use strict';
// Remote Play (сторона стримера): гость из голосового канала управляет игрой стримера, как в Steam Remote Play Together.
// Кто из гостей и чем управляет, решает страница (разрешения, передача команд). Сюда приходят уже проверенные
// ею сообщения, но главный процесс проверяет их ещё раз и САМ строит строки для помощника
// sozvon-capture.exe --input (SendInput и виртуальные геймпады через ViGEmBus). Сырые строки страницы помощнику
// не передаются никогда. Протокол — desktop/native/capture/capture.cpp («Ввод»).
const { spawn } = require('node:child_process');
const { codeToVks } = require('./keymap');

const MAX_BATCH = 200;        // сообщений в одной пачке (страница шлёт ≤ ~120 пачек в секунду)
const MAX_PER_SEC = 4000;     // строк помощнику в секунду — остальное отбрасывается
const BLOCKED_VK = new Set([0x5b, 0x5c, 0x5d]); // Win, Win, «меню» — системные клавиши гостю недоступны

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const axis = (v, lo, hi) => (isNum(v) ? clamp(Math.round(v), lo, hi) : 0);
const isDown = (v) => v === true || v === false;

/**
 * Сообщение страницы → строка помощника или null (неизвестное, неверное или опасное — отбрасывается):
 *  {t:'k', code:'KeyW', d}           клавиша (KeyboardEvent.code → VK, Win/меню — нет)  → "k VK d|u"
 *  {t:'mm', x:0..1, y:0..1}          абсолютная позиция в транслируемом источнике       → "m X Y" (0..65535)
 *  {t:'mr', dx, dy}                  относительное движение (±2000)                     → "r DX DY"
 *  {t:'mb', b:0..4, d}               кнопка мыши (как в DOM)                            → "b BTN d|u"
 *  {t:'mw', dx, dy}                  колесо в пикселях DOM (deltaY>0 — вниз; 100 ≈ 120)  → "w V H"
 *  {t:'gp', slot:0..3, b, lt, rt, lx, ly, rx, ry}  геймпад Xbox 360 (значения зажимаются) → "p …"
 *  {t:'unplug', slot}, {t:'reset'}
 */
function toLine(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  switch (m.t) {
    case 'k': {
      if (typeof m.code !== 'string' || !/^[A-Za-z0-9]{1,32}$/.test(m.code) || !isDown(m.d)) return null;
      const vk = (codeToVks(m.code) || [])[0];
      if (!Number.isInteger(vk) || vk <= 0 || vk >= 512 || BLOCKED_VK.has(vk)) return null;
      return `k ${vk} ${m.d ? 'd' : 'u'}`;
    }
    case 'mm':
      if (!isNum(m.x) || !isNum(m.y) || m.x < 0 || m.x > 1 || m.y < 0 || m.y > 1) return null;
      return `m ${Math.round(m.x * 65535)} ${Math.round(m.y * 65535)}`;
    case 'mr': {
      if (!isNum(m.dx) || !isNum(m.dy)) return null;
      const dx = clamp(Math.round(m.dx), -2000, 2000);
      const dy = clamp(Math.round(m.dy), -2000, 2000);
      return dx || dy ? `r ${dx} ${dy}` : null;
    }
    case 'mb':
      if (!isInt(m.b, 0, 4) || !isDown(m.d)) return null;
      return `b ${m.b} ${m.d ? 'd' : 'u'}`;
    case 'mw': {
      if ((m.dx !== undefined && !isNum(m.dx)) || (m.dy !== undefined && !isNum(m.dy))) return null;
      // DOM: deltaY > 0 — прокрутка вниз; Windows: положительное колесо — вверх. ~100 пикселей ≈ щелчок (120)
      const v = clamp(Math.round(-(m.dy || 0) * 1.2), -1200, 1200) || 0;
      const h = clamp(Math.round((m.dx || 0) * 1.2), -1200, 1200) || 0;
      return v || h ? `w ${v} ${h}` : null;
    }
    case 'gp':
      if (!isInt(m.slot, 0, 3) || !isInt(m.b, 0, 0xffff)) return null;
      return `p ${m.slot} ${m.b & 0xf7ff} ${axis(m.lt, 0, 255)} ${axis(m.rt, 0, 255)} ${axis(m.lx, -32768, 32767)} ${axis(m.ly, -32768, 32767)} ${axis(m.rx, -32768, 32767)} ${axis(m.ry, -32768, 32767)}`;
    case 'unplug':
      return isInt(m.slot, 0, 3) ? `unplug ${m.slot}` : null;
    case 'reset':
      return 'reset';
    default:
      return null;
  }
}

/** Цель мыши для помощника: ['--monitor', 'X,Y,W,H'] | ['--hwnd', 'N'] → строка команды "target …" (или null) */
function targetLine(args) {
  if (!Array.isArray(args) || args.length !== 2) return null;
  if (args[0] === '--monitor' && /^-?\d+,-?\d+,\d+,\d+$/.test(args[1])) return `target monitor ${args[1]}`;
  if (args[0] === '--hwnd' && /^\d+$/.test(args[1])) return `target hwnd ${args[1]}`;
  return null;
}

/**
 * createRemoteInput({ helperCommand, protectPid, onState({active, gamepad, reason}), log })
 *   → { start() → Promise<{ok, gamepad, reason}>, send(messages), setTarget(args), stop(), wanted, state }
 * Упал — перезапуск с паузой (1, 2 … 5 с), то, что держал прежний помощник, отпускается заново; 5 падений подряд — стоп.
 */
function createRemoteInput({ helperCommand, protectPid = 0, onState = () => {}, log = console.log }) {
  let proc = null;
  let ready = false;
  let wanted = false;
  let fails = 0;
  let readyAt = 0;
  let timer = null;
  let target = null;          // ['--monitor', 'X,Y,W,H'] | ['--hwnd', 'N'] | null — основной монитор
  let waiters = [];
  let state = { active: false, gamepad: false, reason: '' };
  const held = new Map();      // 'k 87' / 'b 0' → строка «отпустить»: после падения помощника отпустить заново
  const budget = { sec: 0, n: 0 };

  function setState(patch) {
    const next = { ...state, ...patch };
    if (next.active === state.active && next.gamepad === state.gamepad && next.reason === state.reason) return;
    state = next;
    try { onState({ ...state }); } catch (e) { log(`[remote-input] ${e?.message || e}`); }
  }
  function settle(ok) {
    const w = waiters;
    waiters = [];
    for (const f of w) f(ok);
  }
  function write(lines) {
    if (!proc || !lines.length) return;
    try { proc.stdin.write(`${lines.join('\n')}\n`); } catch { /* вышел */ }
  }

  function launch() {
    const hc = helperCommand();
    if (!hc) { wanted = false; setState({ active: false, gamepad: false, reason: 'unavailable' }); settle(false); return; }
    const args = [...hc.pre, '--input', ...(target || []), ...(protectPid ? ['--protect-pid', String(protectPid)] : [])];
    const p = spawn(hc.cmd, args, { env: hc.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    proc = p;
    ready = false;
    let buf = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (s) => {
      buf += s;
      if (buf.length > 65536) buf = '';
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        let m;
        if ((m = /^READY gamepad=([01])(?: reason=([a-z-]+))?$/.exec(line))) {
          if (proc !== p) continue;
          ready = true;
          readyAt = Date.now();
          // после падения: клавиши и кнопки, которые держал прежний помощник, Windows считает нажатыми
          if (held.size) { write([...held.values()]); held.clear(); }
          const gamepad = m[1] === '1';
          log(`[remote-input] помощник готов${gamepad ? ', геймпады — ViGEmBus' : ` (без геймпадов: ${m[2] || 'нет драйвера'})`}`);
          setState({ active: true, gamepad, reason: gamepad ? '' : (m[2] || 'no-vigem') });
          settle(true);
        } else if ((m = /^pad ([0-3]) (ok|fail)$/.exec(line))) {
          log(`[remote-input] геймпад ${m[1]}: ${m[2] === 'ok' ? 'подключён' : 'не подключился'}`);
          if (m[2] === 'fail') setState({ reason: 'pad-fail' });
        }
      }
    });
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (s) => { for (const l of s.split('\n')) if (l.trim()) log(l.trim()); });
    p.stdin.on('error', () => { /* вышел */ });
    p.on('error', (e) => log(`[remote-input] помощник: ${e.message}`));
    p.on('exit', (code) => {
      if (proc !== p) return;
      const wasReady = ready;
      proc = null;
      ready = false;
      if (!wanted) return;
      if (!wasReady) { // не запустился вовсе — перезапуск не поможет
        log(`[remote-input] помощник не запустился (код ${code})`);
        wanted = false;
        setState({ active: false, gamepad: false, reason: 'error' });
        settle(false);
        return;
      }
      if (Date.now() - readyAt > 60_000) fails = 0; // долго работал — это не череда падений
      fails++;
      if (fails > 5) {
        log(`[remote-input] помощник падает (код ${code}) — Remote Play остановлен`);
        wanted = false;
        held.clear();
        setState({ active: false, gamepad: false, reason: 'failed' });
        return;
      }
      log(`[remote-input] помощник завершился (код ${code}) — перезапуск через ${fails} с`);
      setState({ active: false, reason: 'restarting' });
      timer = setTimeout(() => { timer = null; if (wanted && !proc) launch(); }, 1000 * fails);
    });
  }

  return {
    /** Запустить помощник; resolve(true) после READY, false — не вышло (8 с) */
    start() {
      wanted = true;
      if (proc && ready) return Promise.resolve(true);
      const wait = new Promise((resolve) => {
        waiters.push(resolve);
        setTimeout(() => { waiters = waiters.filter((f) => f !== resolve); resolve(false); }, 8000);
      });
      if (!proc && !timer) { fails = 0; launch(); }
      return wait;
    },
    /** Пачка сообщений страницы → проверка → строки помощнику. Возвращает число принятых. */
    send(batch) {
      if (!proc || !ready || !Array.isArray(batch)) return 0;
      const sec = Math.floor(Date.now() / 1000);
      if (budget.sec !== sec) { budget.sec = sec; budget.n = 0; }
      const lines = [];
      for (const msg of batch.slice(0, MAX_BATCH)) {
        const line = toLine(msg);
        if (!line) continue;
        if (budget.n >= MAX_PER_SEC && !/ u$/.test(line) && line !== 'reset') continue; // отпускания — всегда
        budget.n++;
        lines.push(line);
        const hm = /^([kb] \d+) ([du])$/.exec(line);
        if (hm) { if (hm[2] === 'd') held.set(hm[1], `${hm[1]} u`); else held.delete(hm[1]); }
        else if (line === 'reset') held.clear();
      }
      write(lines);
      return lines.length;
    },
    /** Цель абсолютной мыши — то, что сейчас транслируется (запоминается и до запуска помощника) */
    setTarget(args) {
      const line = targetLine(args);
      if (!line || (target && target[0] === args[0] && target[1] === args[1])) return;
      target = [args[0], args[1]];
      if (proc && ready) write([line]);
    },
    /** reset и завершение помощника (конец stdin — помощник сам отпускает всё и отключает геймпады) */
    stop() {
      wanted = false;
      clearTimeout(timer);
      timer = null;
      fails = 0;
      settle(false);
      held.clear();
      const p = proc;
      proc = null;
      ready = false;
      setState({ active: false, gamepad: false, reason: '' });
      if (!p) return;
      try { p.stdin.write('reset\n'); p.stdin.end(); } catch { /* ignore */ }
      setTimeout(() => { try { if (p.exitCode === null) p.kill(); } catch { /* ignore */ } }, 1500);
    },
    get wanted() { return wanted; },
    get state() { return { ...state }; },
    get target() { return target ? [...target] : null; },
  };
}

module.exports = { createRemoteInput, toLine, targetLine };
