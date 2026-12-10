// «Стол»: общий слой данных. Подписка на состояние стола (table:open → table:state), броски (table:roll),
// команды (tableCmd → emitAck). Сервер присылает каждому свой вид (мастер / игрок) — здесь ничего не прячем.
// Один стол могут открыть несколько частей интерфейса: считаем открытия, table:close — когда закрыли все.
import { on, emit, emitAck } from '../socket.js';

const tables = new Map(); // channelId → { state, refs, pending, fns:Set, rollFns:Set }

function entry(channelId) {
  let t = tables.get(channelId);
  if (!t) { t = { state: null, refs: 0, pending: null, fns: new Set(), rollFns: new Set() }; tables.set(channelId, t); }
  return t;
}

function dropIfUnused(channelId, t) {
  if (!t.refs && !t.fns.size && !t.rollFns.size && tables.get(channelId) === t) tables.delete(channelId);
}

function setState(channelId, st) {
  const t = tables.get(channelId);
  if (!t) return;
  t.state = st || null;
  for (const fn of [...t.fns]) {
    try { fn(t.state); } catch (e) { console.warn('[table]', e); }
  }
}

function request(channelId, t) {
  const p = emitAck('table:open', { channelId })
    .then((res) => {
      if (t.pending === p) t.pending = null;
      if (t.refs > 0) setState(channelId, res.state);
      return t.state;
    })
    .catch((e) => { if (t.pending === p) t.pending = null; throw e; });
  t.pending = p;
  return p;
}

/** Открыть стол (подписка). Повторный вызов — тот же стол; Promise<state> */
export function openTable(channelId) {
  const t = entry(channelId);
  t.refs += 1;
  if (t.pending) return t.pending;
  if (t.state && t.refs > 1) return Promise.resolve(t.state);
  return request(channelId, t).catch((e) => {
    t.refs = Math.max(0, t.refs - 1);
    dropIfUnused(channelId, t);
    throw e;
  });
}

/** Закрыть стол (table:close уходит, когда закрыли все, кто открывал) */
export function closeTable(channelId) {
  const t = tables.get(channelId);
  if (!t || t.refs <= 0) return;
  t.refs -= 1;
  if (t.refs > 0) return;
  emit('table:close', { channelId });
  t.state = null;
  dropIfUnused(channelId, t);
}

/** Последнее состояние стола или null */
export function getTable(channelId) {
  return tables.get(channelId)?.state || null;
}

/** fn(state) на каждое изменение; возвращает отписку */
export function onTable(channelId, fn) {
  const t = entry(channelId);
  t.fns.add(fn);
  return () => { t.fns.delete(fn); dropIfUnused(channelId, t); };
}

/** fn(roll) на каждый бросок (table:roll); возвращает отписку */
export function onRoll(channelId, fn) {
  const t = entry(channelId);
  t.rollFns.add(fn);
  return () => { t.rollFns.delete(fn); dropIfUnused(channelId, t); };
}

/** Команда стола: emitAck(cmd, payload) → Promise<результат>; ошибка — Error с русским текстом */
export function tableCmd(cmd, payload) {
  return emitAck(cmd, payload);
}

on('table:state', (d) => {
  if (!d || typeof d.channelId !== 'string') return;
  const t = tables.get(d.channelId);
  if (t && t.refs > 0) setState(d.channelId, d.state);
});

// стол закрыт (пометку сняли) или пропал доступ: состояния больше нет
on('table:closed', (d) => {
  if (!d || typeof d.channelId !== 'string') return;
  const t = tables.get(d.channelId);
  if (t && t.refs > 0) setState(d.channelId, null);
});

on('table:roll', (d) => {
  if (!d || typeof d.channelId !== 'string' || !d.roll) return;
  const t = tables.get(d.channelId);
  if (!t || !t.refs) return;
  for (const fn of [...t.rollFns]) {
    try { fn(d.roll); } catch (e) { console.warn('[table]', e); }
  }
});

// переподключение: сервер забыл подписки — открыть заново все открытые столы
on('connect', () => {
  for (const [channelId, t] of tables) {
    if (t.refs > 0) request(channelId, t).catch((e) => console.warn('[table] open:', e.message));
  }
});
