// «Стол»: мелкие общие помощники вкладки «Игра» (имена, ссылки на героев/противников, здоровье, состояния)
import { h, displayName, safeColor, safeMediaUrl, firstLetter } from '../util.js';
import { state, findUser } from '../state.js';
import { CONDITION_BY_KEY, WOUNDS } from './rules.js';

export const myId = () => state.user?.id || null;
export const isMaster = (st) => !!st?.me?.isMaster;

/** Имя пользователя по id (как в чате) */
export function userName(userId) {
  if (!userId) return 'Кто-то';
  const u = findUser(userId);
  return u ? displayName(u) : 'Игрок';
}

export const heroById = (st, id) => (st?.heroes || []).find((x) => x.id === id) || null;
export const enemyById = (st, id) => (st?.enemies || []).find((x) => x.id === id) || null;

/** 'hero:<id>' | 'enemy:<id>' → { kind, id, item } (item — герой/противник или null, если скрыт) */
export function resolveRef(st, ref) {
  const m = /^(hero|enemy):(.+)$/.exec(String(ref || ''));
  if (!m) return { kind: null, id: null, item: null };
  const item = m[1] === 'hero' ? heroById(st, m[2]) : enemyById(st, m[2]);
  return { kind: m[1], id: m[2], item };
}

export const heroRef = (hero) => `hero:${hero.id}`;
export const enemyRef = (enemy) => `enemy:${enemy.id}`;

/** Свой герой (игрока) */
export const isMine = (hero) => !!hero && !!myId() && hero.ownerId === myId();
export const myHeroes = (st) => (st?.heroes || []).filter(isMine);

/** Может ли этот человек двигать фишку: мастер — любую, игрок — своего героя */
export function canMoveRef(st, ref) {
  if (isMaster(st)) return true;
  const r = resolveRef(st, ref);
  return r.kind === 'hero' && isMine(r.item);
}

/** Текущий ход в бою: ref или null */
export function currentTurnRef(st) {
  const c = st?.combat;
  if (!c?.active || !Array.isArray(c.order) || !c.order.length) return null;
  return c.order[Math.min(Math.max(0, c.turn | 0), c.order.length - 1)]?.key || null;
}

/** Доля здоровья 0..1 и уровень для цвета полоски: ok (>50 %) / warn (>25 %) / danger */
export function hpLevel(hp, hpMax) {
  const max = Math.max(1, Number(hpMax) || 1);
  const pct = Math.max(0, Math.min(1, (Number(hp) || 0) / max));
  return { pct, level: pct > 0.5 ? 'ok' : pct > 0.25 ? 'warn' : 'danger' };
}

/** Подпись состояния противника для игрока */
export const woundLabel = (w) => WOUNDS[w] || '';

/** Значки состояний: короткая плашка, подсказка — объяснение */
export function conditionChips(list, cls = 'tcond') {
  return (Array.isArray(list) ? list : []).map((key) => {
    const c = CONDITION_BY_KEY[key];
    if (!c) return null;
    const tip = `${c.name}: ${c.hint}`;
    return h('span', { class: cls, title: tip, 'aria-label': tip, tabindex: '0', dataset: { condition: key } }, c.name);
  });
}

/** Цвет героя/противника: свой (#rrggbb) или запасной (токен темы) */
export const itemColor = (item, fallback = 'var(--accent)') =>
  (typeof item?.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(item.color) ? safeColor(item.color) : fallback);

/** Круг героя/противника: портрет или буква на его цвете */
export function tokenFace(item, cls = 'tface', fallback = 'var(--accent)') {
  const url = safeMediaUrl(item?.portrait);
  const el = h('span', { class: cls, style: { '--c': itemColor(item, fallback) }, 'aria-hidden': 'true' }, firstLetter(item?.name));
  if (url) {
    const img = h('img', { src: url, alt: '', draggable: false, decoding: 'async' });
    img.addEventListener('error', () => img.remove());
    el.append(img);
  }
  return el;
}

/** Говорит ли сейчас пользователь в голосе этого канала (как подсветка в боковой панели) */
export function isSpeaking(channelId, userId) {
  if (!userId) return false;
  return (state.voice[channelId] || []).some((m) => m.userId === userId && state.speaking.has(m.socketId));
}

/** Склонение: plural(3, ['ход', 'хода', 'ходов']) */
export function plural(n, forms) {
  const m10 = n % 10; const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return forms[0];
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return forms[1];
  return forms[2];
}
