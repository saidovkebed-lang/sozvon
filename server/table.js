// «Стол» — D&D и другие настольные ролевые игры (docs/superpowers/specs/2026-12-10-dnd-table-design.md).
// Стол — голосовой канал с пометкой table: true: голос, музыка, трансляции — как в обычном голосовом канале,
// здесь — герои, противники, кубики, бой, карта с туманом, мастерская и кампания.
//
// db.json: tables: { [channelId]: { channelId, serverId, masterId, campaign, heroes, enemies, combat, map, rolls,
//                                   master: {notes, plan, handouts}, shown, world, sessions, createdAt, updatedAt } }
// Пометку сняли (channel:update table:false) — данные остаются на случай возврата; канал удалён — стол удаляется.
//
// Кто что видит. Мастер (masterId) — всё. Игрок:
//   • нет master (заметки, план, раздатки до показа); показанная всем раздатка — в shown;
//   • противники — только на карте вне тумана или в бою вне тумана (заготовки мастера не приходят); без
//     hp/hpMax/ac/initBonus/attacks/note, вместо них wound: 'ok' (>50 %) | 'hurt' (>25 %) | 'bad' (>0) | 'down';
//   • combat.order — без противников под туманом, у которых не брошена инициатива (с брошенной видно имя);
//   • скрытые броски — {id, at, by, hidden: true, label: 'Скрытый бросок'} без чисел (и в table:roll тоже).
// У каждого свой state.me = {isMaster, canManage}; элементы combat.order — {key, init, name, color}.
//
// Сокет (ack {ok, error?}; channelId — во всех командах; всё, кроме table:open/close, — только по VIEW_CHANNEL):
//   table:open {channelId} → {state}           подписка (комната table:<id>)       table:close {channelId}
//   table:roll {expr, label?, heroId?, mode?: 'adv'|'dis', hidden?} → {roll}   любой; hidden — мастер; heroId — свой
//   table:hero:save {hero} → {hero}            без id — создать; изменить — своего (мастер — любого); ≤ 3 на игрока, ≤ 12
//   table:hero:delete {heroId}   table:hero:hp {heroId, delta} → {hero}       владелец или мастер
//   table:enemy:save {enemy} → {enemy}   table:enemy:delete {enemyId}   table:enemy:hp {enemyId, delta} → {enemy}   мастер
//   table:condition {ref: 'hero:<id>'|'enemy:<id>', condition, on} → {ref, conditions}   владелец героя или мастер
//   table:combat:start {enemyIds?} → {combat}  мастер: все герои + противники (их инициатива — скрытым броском)
//   table:combat:init {ref, value?} → {init, roll?}   без value — d20 + мод ЛОВ (игрок — свой герой); value — мастер
//   table:combat:next → {combat}               мастер или владелец того, чей ход
//   table:combat:prev | add {ref} | remove {ref} | end → {combat}            мастер
//   table:map:set {bg?, cols?, rows?, feetPerCell?} → {map}   table:map:fog {cells: [[x, y]…], hidden} | {all}   мастер
//   table:token:move {ref, x, y} | {ref, x: null} → {pos}     мастер — любую фишку, игрок — своего героя
//   table:master:notes {notes} → {notes}   table:master:plan {plan: [{id?, text, done}]} → {plan}               мастер
//   table:handout:add {url, title?} → {handout}   table:handout:delete {id}   table:handout:show {id|null} → {shown}
//   table:campaign:save {title?, tagline?, description?, recap?: {title?, text?, xp?, loot?}} → {campaign}
//   table:world:save {entry: {id?, kind, name, text}} → {entry}   table:world:delete {id}
//   table:session:save {session: {id?, n?, title, date, summary}} → {session}   table:session:delete {id}
//   table:master:set {userId} → {masterId}     мастер или «Управлять каналами»; новый — участник, видящий канал
// Рассылки: table:state {channelId, state} — каждому сокету свой вид, изменения собираются за 30 мс;
//   table:roll {channelId, roll} — сразу, для анимации; table:closed {channelId, reason} — стол закрыт или нет доступа
//   (перед каждой рассылкой право VIEW_CHANNEL проверяется заново, без него сокет отписывается).
// Картинки (portrait, map.bg, раздатки) — только /media/uploads/<24 hex>.<png|jpg|jpeg|webp|gif> (POST /api/attachments).
import { db, save, newId } from './db.js';
import { findChannel, findServer, findUser, isMember } from './model.js';
import { PERMS, has, computeChannel } from './permissions.js';
import { Limiter } from './rate-limit.js';
import { STATS, SKILL_KEYS, CONDITIONS, CLASS_MAX, RACE_MAX, statMod, profForLevel } from './table-rules.js';
import { parseDice, rollDice, DiceError, MODES } from './table-dice.js';

const EMIT_DELAY_MS = 30;
const MAX_HEROES = 12;
const MAX_HEROES_PER_PLAYER = 3;
const MAX_ENEMIES = 60;
const MAX_ROLLS = 100;
const MAX_WORLD = 100;
const MAX_SESSIONS = 200;
const MAX_HANDOUTS = 50;
const MAX_PLAN = 50;
const MAX_ATTACKS = 20;
const MAX_LOOT = 20;
const MAP_COLS = 20;
const MAP_ROWS = 14;
const WORLD_KINDS = ['villain', 'ally', 'npc', 'place', 'item'];
const STAT_NAMES = { str: 'Сила', dex: 'Ловкость', con: 'Телосложение', int: 'Интеллект', wis: 'Мудрость', cha: 'Харизма' };
const HERO_COLORS = ['#5865f2', '#eb459e', '#57f287', '#fee75c', '#f47b67', '#3ba55c', '#faa61a', '#9b59b6', '#1abc9c', '#00b0f4'];
const ENEMY_COLOR = '#ed4245';
const IMAGE_URL = /^\/media\/uploads\/[0-9a-f]{24}\.(png|jpe?g|webp|gif)$/;
const ID_RE = /^[0-9a-f]{16}$/;
const HIDDEN_LABEL = 'Скрытый бросок';
const NO_TABLE = 'Стол не найден';
const NOT_MASTER = 'Это может только мастер стола';
const NOT_OWNER = 'Можно менять только своего героя';

export class TableError extends Error {}
const fail = (msg) => { throw new TableError(msg); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const given = (o, k) => Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;
const room = (channelId) => `table:${channelId}`;

function tables() {
  if (!isObj(db.data.tables)) db.data.tables = {};
  return db.data.tables;
}

// ---------- проверка и обрезка полей ----------
function cleanLine(raw, { max, what, required = false }) {
  if (raw == null) raw = '';
  if (typeof raw !== 'string') fail(`${what}: введите текст`);
  const t = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (required && !t) fail(`${what} не может быть пустым`);
  if (t.length > max) fail(`${what}: не длиннее ${max} символов`);
  return t;
}

/** Многострочный текст; keepSpaces — заметки мастера (автосохранение во время набора: не трогаем пробелы) */
function cleanText(raw, { max, what, keepSpaces = false }) {
  if (raw == null) raw = '';
  if (typeof raw !== 'string') fail(`${what}: введите текст`);
  let t = raw.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
  if (!keepSpaces) t = t.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (t.length > max) fail(`${what}: не длиннее ${max} символов`);
  return t;
}

function cleanInt(raw, { min, max, what, def }) {
  if (raw == null || raw === '') {
    if (def !== undefined) return def;
    fail(`${what}: укажите число`);
  }
  const n = typeof raw === 'string' ? Number(raw.trim()) : raw;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) fail(`${what}: целое число от ${min} до ${max}`);
  return n;
}

function cleanColor(raw, def) {
  if (raw == null || raw === '') return def;
  const c = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!/^#[0-9a-f]{6}$/.test(c)) fail('Цвет — в формате #rrggbb');
  return c;
}

function cleanImage(raw, what) {
  if (raw == null || raw === '') return null;
  if (typeof raw !== 'string' || !IMAGE_URL.test(raw)) fail(`${what}: нужна загруженная картинка (png, jpg, webp, gif)`);
  return raw;
}

function cleanKeys(raw, allowed, { what, unknown }) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) fail(`${what}: нужен список`);
  if (raw.length > allowed.length * 2) fail(`${what}: слишком длинный список`);
  const out = [];
  for (const k of raw) {
    if (!allowed.includes(k)) fail(`${unknown}: ${String(k).slice(0, 30)}`);
    if (!out.includes(k)) out.push(k);
  }
  return out;
}

function cleanStats(raw, prev) {
  if (!isObj(raw)) fail('Характеристики: нужен объект {str, dex, con, int, wis, cha}');
  const out = { ...prev };
  for (const [k, v] of Object.entries(raw)) {
    if (!STATS.includes(k)) fail(`Характеристика не найдена: ${k.slice(0, 20)}`);
    out[k] = cleanInt(v, { min: 1, max: 30, what: STAT_NAMES[k], def: 10 });
  }
  return out;
}

function cleanDamage(raw, name) {
  if (raw == null || (typeof raw === 'string' && !raw.trim())) return '';
  try { return parseDice(raw).expr; } catch (e) {
    if (e instanceof DiceError) fail(`Урон «${name}»: ${e.message}`);
    throw e;
  }
}

function cleanAttacks(raw) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) fail('Атаки: нужен список');
  if (raw.length > MAX_ATTACKS) fail(`Атак — не больше ${MAX_ATTACKS}`);
  const ids = new Set();
  return raw.map((a) => {
    if (!isObj(a)) fail('Атака: нужен объект {name, bonus, damage, note}');
    const name = cleanLine(a.name, { max: 40, what: 'Название атаки', required: true });
    let id = typeof a.id === 'string' && ID_RE.test(a.id) && !ids.has(a.id) ? a.id : newId();
    while (ids.has(id)) id = newId();
    ids.add(id);
    return {
      id, name,
      bonus: cleanInt(a.bonus, { min: -20, max: 30, what: `Бонус атаки «${name}»`, def: 0 }),
      damage: cleanDamage(a.damage, name),
      note: cleanLine(a.note, { max: 100, what: `Заметка к атаке «${name}»` }),
    };
  });
}

function cleanDate(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw) && Math.abs(raw) < 8.64e15) return new Date(raw).toISOString().slice(0, 10);
  if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw) && Number.isFinite(Date.parse(raw))) return raw;
  fail('Дата: в формате ГГГГ-ММ-ДД');
}

// ---------- новые записи ----------
function newTable(channel, masterId) {
  const now = Date.now();
  return {
    channelId: channel.id, serverId: channel.serverId, masterId,
    campaign: { title: channel.name, tagline: '', description: '', recap: { title: '', text: '', xp: 0, loot: [] } },
    heroes: [], enemies: [],
    combat: { active: false, round: 0, turn: 0, order: [] },
    map: { bg: null, cols: MAP_COLS, rows: MAP_ROWS, feetPerCell: 5, fog: new Array(MAP_COLS * MAP_ROWS).fill(0) },
    rolls: [],
    master: { notes: '', plan: [], handouts: [] },
    shown: null, world: [], sessions: [],
    createdAt: now, updatedAt: now,
  };
}

const newHero = (ownerId, n) => ({
  id: newId(), ownerId, name: '', cls: '', race: '', level: 1, color: HERO_COLORS[n % HERO_COLORS.length], portrait: null,
  hp: 10, hpMax: 10, tempHp: 0, ac: 10, speed: 30,
  stats: Object.fromEntries(STATS.map((k) => [k, 10])), prof: 2,
  saves: [], skills: [], expertise: [], attacks: [], features: '', inventory: '', notes: '', conditions: [], pos: null,
});

const newEnemy = () => ({
  id: newId(), name: '', hpMax: 10, hp: 10, ac: 10, initBonus: 0, attacks: [], note: '', color: ENEMY_COLOR, conditions: [], pos: null,
});

// ---------- поиск ----------
const findIn = (list, id, msg) => (typeof id === 'string' && list.find((x) => x.id === id)) || fail(msg);
const findHero = (t, id) => findIn(t.heroes, id, 'Герой не найден');
const findEnemy = (t, id) => findIn(t.enemies, id, 'Противник не найден');

function parseRef(raw) {
  const m = typeof raw === 'string' ? raw.match(/^(hero|enemy):(.{1,32})$/) : null;
  if (!m) fail('Участник: нужно hero:<id> или enemy:<id>');
  return { kind: m[1], id: m[2], key: `${m[1]}:${m[2]}` };
}
const refItem = (t, key) => {
  const [kind, id] = String(key).split(':');
  return (kind === 'hero' ? t.heroes : kind === 'enemy' ? t.enemies : []).find((x) => x.id === id) || null;
};
const findRef = (t, ref) => (ref.kind === 'hero' ? findHero(t, ref.id) : findEnemy(t, ref.id));

// ---------- карта и бой ----------
const inMap = (map, x, y) => Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < map.cols && y < map.rows;
const fogged = (t, pos) => !!pos && t.map.fog[pos.y * t.map.cols + pos.x] === 1;
const wound = (e) => (e.hp <= 0 ? 'down' : e.hp * 2 > e.hpMax ? 'ok' : e.hp * 4 > e.hpMax ? 'hurt' : 'bad');

/** Для равной инициативы: у кого выше ЛОВ (у противника — по бонусу инициативы) */
function dexScore(t, key) {
  const it = refItem(t, key);
  if (!it) return 0;
  return key.startsWith('hero:') ? it.stats?.dex ?? 10 : 10 + 2 * (it.initBonus || 0);
}

/**
 * Порядок: init убыв., при равенстве — выше ЛОВ, null — в конце. Ход остаётся у того же участника;
 * пока бой не сдвинулся (раунд 1, первый ход), ходит верхний в порядке.
 */
function sortOrder(t) {
  const c = t.combat;
  const cur = c.order[c.turn]?.key;
  const top = c.round <= 1 && c.turn === 0;
  c.order = c.order.map((o, i) => ({ o, i })).sort((a, b) => {
    const x = a.o.init, y = b.o.init;
    if (x == null || y == null) return (x == null) - (y == null) || a.i - b.i;
    return y - x || dexScore(t, b.o.key) - dexScore(t, a.o.key) || a.i - b.i;
  }).map((w) => w.o);
  c.turn = top ? 0 : Math.max(0, c.order.findIndex((o) => o.key === cur));
}

function removeFromCombat(t, key) {
  const c = t.combat;
  const i = c.order.findIndex((o) => o.key === key);
  if (i < 0) return;
  c.order.splice(i, 1);
  if (i < c.turn) c.turn -= 1;
  else if (c.turn >= c.order.length) { // ушёл текущий и последний — ход у первого в новом раунде
    c.turn = 0;
    if (c.order.length) c.round += 1;
  }
}

// ---------- виды ----------
const orderEntry = (t, o) => {
  const it = refItem(t, o.key);
  return { key: o.key, init: o.init, name: it?.name ?? '', color: it?.color ?? null };
};
const hiddenRoll = (r) => ({ id: r.id, at: r.at, by: r.by, hidden: true, label: HIDDEN_LABEL });

function combatFor(t, isMaster) {
  const c = t.combat;
  if (isMaster) return { active: c.active, round: c.round, turn: c.turn, order: c.order.map((o) => orderEntry(t, o)) };
  const shown = c.order.map((o) => !(o.key.startsWith('enemy:') && o.init == null && fogged(t, refItem(t, o.key)?.pos)));
  let turn = 0;
  for (let i = 0; i < c.turn; i++) if (shown[i]) turn++;
  const order = c.order.filter((o, i) => shown[i]).map((o) => orderEntry(t, o));
  return { active: c.active, round: c.round, turn: turn < order.length ? turn : 0, order };
}

function playerEnemy(t, e) {
  if (fogged(t, e.pos)) return null;
  if (!e.pos && !(t.combat.active && t.combat.order.some((o) => o.key === `enemy:${e.id}`))) return null; // заготовка
  return { id: e.id, name: e.name, color: e.color, conditions: e.conditions, pos: e.pos, wound: wound(e) };
}

/** Стол глазами пользователя (perms — его права в канале) */
function viewFor(t, userId, perms) {
  const isMaster = t.masterId === userId;
  return {
    channelId: t.channelId, serverId: t.serverId, masterId: t.masterId,
    campaign: t.campaign,
    heroes: t.heroes,
    enemies: isMaster ? t.enemies : t.enemies.map((e) => playerEnemy(t, e)).filter(Boolean),
    combat: combatFor(t, isMaster),
    map: t.map,
    rolls: isMaster ? t.rolls : t.rolls.map((r) => (r.hidden ? hiddenRoll(r) : r)),
    ...(isMaster ? { master: t.master } : {}),
    shown: t.shown,
    world: t.world, sessions: t.sessions,
    createdAt: t.createdAt, updatedAt: t.updatedAt,
    me: { isMaster, canManage: has(perms, PERMS.MANAGE_CHANNELS) },
  };
}

export function createTable(io) {
  const rollLimiter = new Limiter({ limit: 10, windowMs: 5000 });
  const editLimiter = new Limiter({ limit: 120, windowMs: 10_000 });
  const timers = new Map(); // channelId → таймер рассылки

  function tableOf(channel, fallbackMaster) {
    const all = tables();
    if (!all[channel.id]) { all[channel.id] = newTable(channel, fallbackMaster); save(); }
    return all[channel.id];
  }

  /** Сокеты в комнате стола, которые всё ещё видят канал: fn(socket, userId, perms, table); остальные — отписать */
  function forSubscribers(channelId, fn) {
    const ids = io.sockets.adapter.rooms.get(room(channelId));
    if (!ids?.size) return;
    const channel = findChannel(channelId);
    const t = channel?.type === 'voice' && channel.table === true ? tables()[channelId] : null;
    const server = t && findServer(channel.serverId);
    const access = new Map();
    for (const sid of [...ids]) {
      const s = io.sockets.sockets.get(sid);
      if (!s) continue;
      const uid = s.data.user?.id;
      if (!access.has(uid)) {
        const perms = server && uid && findUser(uid) && isMember(server, uid) ? computeChannel(server, channelId, uid) : 0;
        access.set(uid, has(perms, PERMS.VIEW_CHANNEL) ? perms : null);
      }
      const perms = access.get(uid);
      if (perms === null) {
        s.leave(room(channelId));
        s.emit('table:closed', { channelId, reason: t ? 'access' : 'closed' });
        continue;
      }
      fn(s, uid, perms, t);
    }
  }

  function flush(channelId) {
    const views = new Map();
    forSubscribers(channelId, (s, uid, perms, t) => {
      if (!views.has(uid)) views.set(uid, viewFor(t, uid, perms));
      s.emit('table:state', { channelId, state: views.get(uid) });
    });
  }

  function scheduleEmit(channelId) {
    if (timers.has(channelId)) return;
    const timer = setTimeout(() => {
      timers.delete(channelId);
      try { flush(channelId); } catch (err) { console.error('[table] рассылка:', err); }
    }, EMIT_DELAY_MS);
    timer.unref?.();
    timers.set(channelId, timer);
  }

  function emitRoll(channelId, roll) {
    forSubscribers(channelId, (s, uid, perms, t) => {
      s.emit('table:roll', { channelId, roll: roll.hidden && t.masterId !== uid ? hiddenRoll(roll) : roll });
    });
  }

  function changed(c) {
    c.t.updatedAt = Date.now();
    save();
    scheduleEmit(c.channel.id);
  }

  function makeRoll(c, { parsed, mode = null, label, heroId = null, hidden = false }) {
    const r = rollDice(parsed, { mode });
    return {
      id: newId(), at: Date.now(), by: c.userId, heroId, label, expr: r.expr, mode: r.mode,
      dice: r.dice, mod: r.mod, total: r.total, crit: r.crit, hidden,
    };
  }
  function pushRoll(c, roll, { animate = true } = {}) {
    c.t.rolls.push(roll);
    if (c.t.rolls.length > MAX_ROLLS) c.t.rolls.splice(0, c.t.rolls.length - MAX_ROLLS);
    if (animate) emitRoll(c.channel.id, roll);
  }
  const checkRollRate = (userId) => {
    const w = rollLimiter.blockedFor(userId);
    if (w) fail(`Слишком много бросков — подождите ${w} с`);
  };
  /** Инициатива противника: d20 + бонус, в журнал — скрытым броском (без анимации) */
  function rollEnemyInit(c, e) {
    const b = e.initBonus || 0;
    const parsed = parseDice(b ? `1d20${b > 0 ? '+' : ''}${b}` : '1d20');
    const roll = makeRoll(c, { parsed, label: `Инициатива: ${e.name}`, hidden: true });
    pushRoll(c, roll, { animate: false });
    return roll.total;
  }

  // ---------- герои и противники ----------
  function cleanOwner(c, raw) {
    const u = typeof raw === 'string' ? findUser(raw) : null;
    if (!u || u.isBot || !isMember(c.server, u.id) || !has(computeChannel(c.server, c.channel.id, u.id), PERMS.VIEW_CHANNEL)) fail('Игрок не найден');
    return u.id;
  }

  function cleanHero(c, raw, prev) {
    const h = prev ? structuredClone(prev) : newHero(c.userId, c.t.heroes.length);
    h.expertise ||= [];
    if (!prev || given(raw, 'name')) h.name = cleanLine(raw.name, { max: 40, what: 'Имя', required: true });
    if (c.isMaster && given(raw, 'ownerId')) h.ownerId = cleanOwner(c, raw.ownerId);
    if (given(raw, 'cls')) h.cls = cleanLine(raw.cls, { max: CLASS_MAX, what: 'Класс' });
    if (given(raw, 'race')) h.race = cleanLine(raw.race, { max: RACE_MAX, what: 'Раса' });
    const prevLevel = h.level;
    if (given(raw, 'level')) h.level = cleanInt(raw.level, { min: 1, max: 20, what: 'Уровень', def: 1 });
    if (given(raw, 'color')) h.color = cleanColor(raw.color, h.color);
    if (given(raw, 'portrait')) h.portrait = cleanImage(raw.portrait, 'Портрет');
    if (given(raw, 'stats')) h.stats = cleanStats(raw.stats, h.stats);
    if (given(raw, 'hpMax')) h.hpMax = cleanInt(raw.hpMax, { min: 1, max: 999, what: 'Хиты (максимум)', def: 10 });
    if (given(raw, 'hp')) h.hp = cleanInt(raw.hp, { min: 0, max: 9999, what: 'Хиты', def: h.hpMax });
    else if (!prev) h.hp = h.hpMax;
    h.hp = Math.min(h.hp, h.hpMax);
    if (given(raw, 'tempHp')) h.tempHp = cleanInt(raw.tempHp, { min: 0, max: 999, what: 'Временные хиты', def: 0 });
    if (given(raw, 'ac')) h.ac = cleanInt(raw.ac, { min: 0, max: 40, what: 'КД', def: 10 });
    if (given(raw, 'speed')) h.speed = cleanInt(raw.speed, { min: 0, max: 200, what: 'Скорость', def: 30 });
    if (given(raw, 'prof')) h.prof = cleanInt(raw.prof, { min: 0, max: 10, what: 'Бонус мастерства', def: profForLevel(h.level) });
    else if (h.level !== prevLevel && h.prof === profForLevel(prevLevel)) h.prof = profForLevel(h.level);
    if (given(raw, 'saves')) h.saves = cleanKeys(raw.saves, STATS, { what: 'Спасброски', unknown: 'Неизвестный спасбросок' });
    if (given(raw, 'skills')) h.skills = cleanKeys(raw.skills, SKILL_KEYS, { what: 'Навыки', unknown: 'Неизвестный навык' });
    if (given(raw, 'expertise')) h.expertise = cleanKeys(raw.expertise, SKILL_KEYS, { what: 'Экспертиза', unknown: 'Неизвестный навык' });
    if (given(raw, 'attacks')) h.attacks = cleanAttacks(raw.attacks);
    if (given(raw, 'features')) h.features = cleanText(raw.features, { max: 4000, what: 'Особенности' });
    if (given(raw, 'inventory')) h.inventory = cleanText(raw.inventory, { max: 4000, what: 'Снаряжение' });
    if (given(raw, 'notes')) h.notes = cleanText(raw.notes, { max: 4000, what: 'Заметки' });
    if (given(raw, 'conditions')) h.conditions = cleanKeys(raw.conditions, CONDITIONS, { what: 'Состояния', unknown: 'Неизвестное состояние' });
    return h;
  }

  function cleanEnemy(raw, prev) {
    const e = prev ? structuredClone(prev) : newEnemy();
    if (!prev || given(raw, 'name')) e.name = cleanLine(raw.name, { max: 40, what: 'Имя', required: true });
    if (given(raw, 'hpMax')) e.hpMax = cleanInt(raw.hpMax, { min: 1, max: 9999, what: 'Хиты (максимум)', def: 10 });
    if (given(raw, 'hp')) e.hp = cleanInt(raw.hp, { min: 0, max: 9999, what: 'Хиты', def: e.hpMax });
    else if (!prev) e.hp = e.hpMax;
    e.hp = Math.min(e.hp, e.hpMax);
    if (given(raw, 'ac')) e.ac = cleanInt(raw.ac, { min: 0, max: 40, what: 'КД', def: 10 });
    if (given(raw, 'initBonus')) e.initBonus = cleanInt(raw.initBonus, { min: -10, max: 20, what: 'Бонус инициативы', def: 0 });
    if (given(raw, 'attacks')) e.attacks = cleanAttacks(raw.attacks);
    if (given(raw, 'note')) e.note = cleanText(raw.note, { max: 2000, what: 'Заметка' });
    if (given(raw, 'color')) e.color = cleanColor(raw.color, e.color);
    if (given(raw, 'conditions')) e.conditions = cleanKeys(raw.conditions, CONDITIONS, { what: 'Состояния', unknown: 'Неизвестное состояние' });
    return e;
  }

  /** Урон (−) сначала снимает временные хиты; лечение — до максимума */
  function applyHp(it, rawDelta) {
    const delta = cleanInt(rawDelta, { min: -9999, max: 9999, what: 'Урон/лечение' });
    if (delta < 0) {
      let dmg = -delta;
      if (it.tempHp) { const t = Math.min(it.tempHp, dmg); it.tempHp -= t; dmg -= t; }
      it.hp = Math.max(0, it.hp - dmg);
    } else {
      it.hp = Math.min(it.hpMax, it.hp + delta);
    }
  }

  // ---------- сокеты ----------
  function attach(socket, user) {
    /** Стол, видимый пользователю: {channel, server, perms, t, isMaster, canManage, userId} */
    function context(channelId) {
      const channel = typeof channelId === 'string' ? findChannel(channelId) : null;
      if (!channel || channel.type !== 'voice' || channel.table !== true) fail(NO_TABLE);
      const server = findServer(channel.serverId);
      if (!server || !isMember(server, user.id)) fail(NO_TABLE);
      const perms = computeChannel(server, channel.id, user.id);
      if (!has(perms, PERMS.VIEW_CHANNEL)) fail(NO_TABLE);
      const t = tableOf(channel, server.ownerId);
      return { channel, server, perms, t, userId: user.id, isMaster: t.masterId === user.id, canManage: has(perms, PERMS.MANAGE_CHANNELS) };
    }
    const requireMaster = (c) => { if (!c.isMaster) fail(NOT_MASTER); };
    const requireHeroOwner = (c, h) => { if (!c.isMaster && h.ownerId !== user.id) fail(NOT_OWNER); };
    /** Участник по ref с проверкой прав: противник — мастер, герой — владелец или мастер */
    function refFor(c, raw) {
      const ref = parseRef(raw);
      if (ref.kind === 'enemy') requireMaster(c);
      const item = findRef(c.t, ref);
      if (ref.kind === 'hero') requireHeroOwner(c, item);
      return { ...ref, item };
    }

    // обёртка: ack {ok, error?}; правки — с ограничением частоты (ошибка ввода попытку не тратит)
    const on = (event, handler, { edit = true } = {}) => socket.on(event, (payload, ack) => {
      if (typeof payload === 'function') { ack = payload; payload = {}; }
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        if (!findUser(user.id) || !db.data.sessions[socket.data.token]) fail('Сессия недействительна');
        const p = isObj(payload) ? payload : {};
        const c = context(p.channelId);
        if (edit) {
          const w = editLimiter.blockedFor(user.id);
          if (w) fail(`Слишком часто — подождите ${w} с`);
        }
        const res = handler(p, c);
        if (edit) editLimiter.hit(user.id);
        reply({ ok: true, ...(res || {}) });
      } catch (err) {
        const known = err instanceof TableError || err instanceof DiceError;
        if (!known) console.error(`[table] ${event}:`, err);
        reply({ ok: false, error: known ? err.message : 'Внутренняя ошибка сервера' });
      }
    });

    // ----- подписка -----
    on('table:open', (p, c) => {
      socket.join(room(c.channel.id));
      return { state: viewFor(c.t, user.id, c.perms) };
    }, { edit: false });

    socket.on('table:close', (payload, ack) => {
      if (typeof payload === 'function') { ack = payload; payload = {}; }
      const id = isObj(payload) && typeof payload.channelId === 'string' ? payload.channelId : null;
      if (id) socket.leave(room(id));
      if (typeof ack === 'function') ack({ ok: true });
    });

    // ----- кубики -----
    on('table:roll', (p, c) => {
      checkRollRate(user.id);
      const label = cleanLine(p.label, { max: 60, what: 'Подпись' });
      if (p.mode != null && !MODES.includes(p.mode)) fail('Режим: adv (преимущество), dis (помеха) или без режима');
      const hidden = p.hidden === true;
      if (hidden && !c.isMaster) fail('Скрытый бросок может делать только мастер');
      let heroId = null;
      if (p.heroId != null && p.heroId !== '') {
        const h = findHero(c.t, p.heroId);
        if (!c.isMaster && h.ownerId !== user.id) fail('Бросать можно только за своего героя');
        heroId = h.id;
      }
      const roll = makeRoll(c, { parsed: parseDice(p.expr), mode: p.mode ?? null, label, heroId, hidden });
      rollLimiter.hit(user.id);
      pushRoll(c, roll);
      changed(c);
      return { roll };
    }, { edit: false });

    // ----- герои -----
    on('table:hero:save', (p, c) => {
      if (!isObj(p.hero)) fail('Герой: нужен объект с полями героя');
      const prev = p.hero.id != null ? findHero(c.t, p.hero.id) : null;
      if (prev) requireHeroOwner(c, prev);
      const hero = cleanHero(c, p.hero, prev);
      if (!prev && c.t.heroes.length >= MAX_HEROES) fail(`За столом не больше ${MAX_HEROES} героев`);
      if (!prev || prev.ownerId !== hero.ownerId) {
        const n = c.t.heroes.filter((h) => h.ownerId === hero.ownerId && h.id !== hero.id).length;
        if (n >= MAX_HEROES_PER_PLAYER) fail(`У игрока не больше ${MAX_HEROES_PER_PLAYER} героев за столом`);
      }
      if (prev) c.t.heroes[c.t.heroes.indexOf(prev)] = hero;
      else c.t.heroes.push(hero);
      changed(c);
      return { hero };
    });

    on('table:hero:delete', (p, c) => {
      const h = findHero(c.t, p.heroId);
      requireHeroOwner(c, h);
      c.t.heroes.splice(c.t.heroes.indexOf(h), 1);
      removeFromCombat(c.t, `hero:${h.id}`);
      changed(c);
    });

    on('table:hero:hp', (p, c) => {
      const h = findHero(c.t, p.heroId);
      requireHeroOwner(c, h);
      applyHp(h, p.delta);
      changed(c);
      return { hero: h };
    });

    // ----- противники (мастер) -----
    on('table:enemy:save', (p, c) => {
      requireMaster(c);
      if (!isObj(p.enemy)) fail('Противник: нужен объект с полями противника');
      const prev = p.enemy.id != null ? findEnemy(c.t, p.enemy.id) : null;
      const enemy = cleanEnemy(p.enemy, prev);
      if (prev) c.t.enemies[c.t.enemies.indexOf(prev)] = enemy;
      else {
        if (c.t.enemies.length >= MAX_ENEMIES) fail(`Противников — не больше ${MAX_ENEMIES}`);
        c.t.enemies.push(enemy);
      }
      changed(c);
      return { enemy };
    });

    on('table:enemy:delete', (p, c) => {
      requireMaster(c);
      const e = findEnemy(c.t, p.enemyId);
      c.t.enemies.splice(c.t.enemies.indexOf(e), 1);
      removeFromCombat(c.t, `enemy:${e.id}`);
      changed(c);
    });

    on('table:enemy:hp', (p, c) => {
      requireMaster(c);
      const e = findEnemy(c.t, p.enemyId);
      applyHp(e, p.delta);
      changed(c);
      return { enemy: e };
    });

    on('table:condition', (p, c) => {
      const { item } = refFor(c, p.ref);
      if (!CONDITIONS.includes(p.condition)) fail('Неизвестное состояние');
      if (typeof p.on !== 'boolean') fail('Укажите on: true или false');
      const already = item.conditions.includes(p.condition);
      if (p.on && !already) item.conditions.push(p.condition);
      if (!p.on && already) item.conditions = item.conditions.filter((x) => x !== p.condition);
      changed(c);
      return { ref: p.ref, conditions: item.conditions };
    });

    on('table:token:move', (p, c) => {
      const { item } = refFor(c, p.ref);
      if (p.x === null) item.pos = null;
      else if (!inMap(c.t.map, p.x, p.y)) fail('Клетка вне карты');
      else item.pos = { x: p.x, y: p.y };
      changed(c);
      return { pos: item.pos };
    });

    // ----- бой -----
    const combatView = (c) => combatFor(c.t, c.isMaster);
    const requireCombat = (c) => { if (!c.t.combat.active) fail('Бой не идёт'); return c.t.combat; };
    const nameOf = (item) => `«${item.name}»`;

    on('table:combat:start', (p, c) => {
      requireMaster(c);
      if (c.t.combat.active) fail('Бой уже идёт');
      const ids = p.enemyIds == null ? [] : p.enemyIds;
      if (!Array.isArray(ids) || ids.length > MAX_ENEMIES) fail('Противники: нужен список id');
      const chosen = [...new Set(ids)].map((id) => findEnemy(c.t, id));
      c.t.combat = { active: true, round: 1, turn: 0, order: c.t.heroes.map((h) => ({ key: `hero:${h.id}`, init: null })) };
      for (const e of chosen) c.t.combat.order.push({ key: `enemy:${e.id}`, init: rollEnemyInit(c, e) });
      sortOrder(c.t);
      changed(c);
      return { combat: combatView(c) };
    });

    on('table:combat:init', (p, c) => {
      const ref = parseRef(p.ref);
      const byValue = p.value != null;
      if (byValue && !c.isMaster) fail('Число инициативы ставит только мастер');
      if (ref.kind === 'enemy' && !c.isMaster) fail('Инициативу противника бросает мастер');
      const item = findRef(c.t, ref);
      if (ref.kind === 'hero' && !c.isMaster && item.ownerId !== user.id) fail('Бросать можно только за своего героя');
      const cb = requireCombat(c);
      const entry = cb.order.find((o) => o.key === ref.key);
      if (!entry) fail(`${nameOf(item)} не участвует в бою`);
      let roll = null;
      if (byValue) entry.init = cleanInt(p.value, { min: -10, max: 50, what: 'Инициатива' });
      else {
        checkRollRate(user.id);
        const isHero = ref.kind === 'hero';
        const b = isHero ? statMod(item.stats.dex) : item.initBonus || 0;
        const parsed = parseDice(b ? `1d20${b > 0 ? '+' : ''}${b}` : '1d20');
        roll = makeRoll(c, { parsed, label: isHero ? 'Инициатива' : `Инициатива: ${item.name}`, heroId: isHero ? item.id : null, hidden: !isHero });
        rollLimiter.hit(user.id);
        pushRoll(c, roll);
        entry.init = roll.total;
      }
      const init = entry.init;
      sortOrder(c.t);
      changed(c);
      return roll ? { init, roll } : { init };
    });

    on('table:combat:next', (p, c) => {
      const cb = requireCombat(c);
      if (!cb.order.length) fail('В бою никого нет');
      if (!c.isMaster) {
        const key = cb.order[cb.turn]?.key || '';
        const cur = key.startsWith('hero:') ? refItem(c.t, key) : null;
        if (!cur || cur.ownerId !== user.id) fail('Сейчас не ваш ход — передать ход может мастер');
      }
      cb.turn += 1;
      if (cb.turn >= cb.order.length) { cb.turn = 0; cb.round += 1; }
      changed(c);
      return { combat: combatView(c) };
    });

    on('table:combat:prev', (p, c) => {
      if (!c.isMaster) fail('Вернуть ход может только мастер');
      const cb = requireCombat(c);
      if (cb.turn > 0) cb.turn -= 1;
      else if (cb.round > 1 && cb.order.length) { cb.round -= 1; cb.turn = cb.order.length - 1; }
      changed(c);
      return { combat: combatView(c) };
    });

    on('table:combat:add', (p, c) => {
      requireMaster(c);
      const { key, kind, item } = refFor(c, p.ref);
      const cb = requireCombat(c);
      if (cb.order.some((o) => o.key === key)) fail(`${nameOf(item)} уже в бою`);
      cb.order.push({ key, init: kind === 'enemy' ? rollEnemyInit(c, item) : null });
      sortOrder(c.t);
      changed(c);
      return { combat: combatView(c) };
    });

    on('table:combat:remove', (p, c) => {
      requireMaster(c);
      const { key, item } = refFor(c, p.ref);
      const cb = requireCombat(c);
      if (!cb.order.some((o) => o.key === key)) fail(`${nameOf(item)} не участвует в бою`);
      removeFromCombat(c.t, key);
      changed(c);
      return { combat: combatView(c) };
    });

    on('table:combat:end', (p, c) => {
      requireMaster(c);
      c.t.combat = { active: false, round: 0, turn: 0, order: [] };
      changed(c);
      return { combat: combatView(c) };
    });

    // ----- карта -----
    on('table:map:set', (p, c) => {
      requireMaster(c);
      const m = c.t.map;
      const next = { ...m };
      if (p.cols !== undefined) next.cols = cleanInt(p.cols, { min: 5, max: 60, what: 'Столбцов на карте' });
      if (p.rows !== undefined) next.rows = cleanInt(p.rows, { min: 5, max: 40, what: 'Строк на карте' });
      if (p.feetPerCell !== undefined) next.feetPerCell = cleanInt(p.feetPerCell, { min: 1, max: 100, what: 'Футов в клетке' });
      if (p.bg !== undefined) next.bg = cleanImage(p.bg, 'Фон карты');
      if (['cols', 'rows', 'feetPerCell', 'bg'].every((k) => p[k] === undefined)) fail('Нет изменений');
      if (next.cols !== m.cols || next.rows !== m.rows) {
        // туман в пределах новой карты сохраняется, фишки за краем убираются с карты
        next.fog = new Array(next.cols * next.rows).fill(0);
        for (let y = 0; y < Math.min(m.rows, next.rows); y++) {
          for (let x = 0; x < Math.min(m.cols, next.cols); x++) next.fog[y * next.cols + x] = m.fog[y * m.cols + x] ? 1 : 0;
        }
        for (const it of [...c.t.heroes, ...c.t.enemies]) if (it.pos && !inMap(next, it.pos.x, it.pos.y)) it.pos = null;
      }
      c.t.map = next;
      changed(c);
      return { map: next };
    });

    on('table:map:fog', (p, c) => {
      requireMaster(c);
      const m = c.t.map;
      if (p.all !== undefined) {
        if (typeof p.all !== 'boolean') fail('all: true или false');
        m.fog = new Array(m.cols * m.rows).fill(p.all ? 1 : 0);
      } else {
        const bad = 'Клетки тумана: нужен список [[x, y], …]';
        if (!Array.isArray(p.cells) || p.cells.length > m.cols * m.rows) fail(bad);
        if (typeof p.hidden !== 'boolean') fail('Укажите hidden: true или false');
        for (const cell of p.cells) {
          if (!Array.isArray(cell) || cell.length !== 2) fail(bad);
          if (!inMap(m, cell[0], cell[1])) fail('Клетка вне карты');
        }
        for (const [x, y] of p.cells) m.fog[y * m.cols + x] = p.hidden ? 1 : 0;
      }
      changed(c);
    });

    // ----- мастерская -----
    on('table:master:notes', (p, c) => {
      requireMaster(c);
      c.t.master.notes = cleanText(p.notes, { max: 20_000, what: 'Заметки', keepSpaces: true });
      changed(c);
      return { notes: c.t.master.notes };
    });

    on('table:master:plan', (p, c) => {
      requireMaster(c);
      if (!Array.isArray(p.plan)) fail('План: нужен список пунктов');
      if (p.plan.length > MAX_PLAN) fail(`План: не больше ${MAX_PLAN} пунктов`);
      const ids = new Set();
      c.t.master.plan = p.plan.map((it) => {
        if (!isObj(it)) fail('Пункт плана: нужен объект {text, done}');
        let id = typeof it.id === 'string' && ID_RE.test(it.id) && !ids.has(it.id) ? it.id : newId();
        while (ids.has(id)) id = newId();
        ids.add(id);
        return { id, text: cleanLine(it.text, { max: 200, what: 'Пункт плана' }), done: it.done === true };
      });
      changed(c);
      return { plan: c.t.master.plan };
    });

    on('table:handout:add', (p, c) => {
      requireMaster(c);
      const url = cleanImage(p.url, 'Раздатка');
      if (!url) fail('Раздатка: нужна загруженная картинка (png, jpg, webp, gif)');
      const title = cleanLine(p.title, { max: 80, what: 'Название раздатки' }) || 'Раздатка';
      if (c.t.master.handouts.length >= MAX_HANDOUTS) fail(`Раздаток — не больше ${MAX_HANDOUTS}`);
      const handout = { id: newId(), url, title };
      c.t.master.handouts.push(handout);
      changed(c);
      return { handout };
    });

    on('table:handout:delete', (p, c) => {
      requireMaster(c);
      const h = findIn(c.t.master.handouts, p.id, 'Раздатка не найдена');
      c.t.master.handouts.splice(c.t.master.handouts.indexOf(h), 1);
      if (c.t.shown?.id === h.id) c.t.shown = null;
      changed(c);
    });

    on('table:handout:show', (p, c) => {
      requireMaster(c);
      if (p.id == null) c.t.shown = null;
      else {
        const h = findIn(c.t.master.handouts, p.id, 'Раздатка не найдена');
        c.t.shown = { id: h.id, url: h.url, title: h.title, at: Date.now() };
      }
      changed(c);
      return { shown: c.t.shown };
    });

    // ----- кампания -----
    on('table:campaign:save', (p, c) => {
      requireMaster(c);
      const next = structuredClone(c.t.campaign);
      let any = false;
      if (p.title !== undefined) { next.title = cleanLine(p.title, { max: 60, what: 'Название', required: true }); any = true; }
      if (p.tagline !== undefined) { next.tagline = cleanLine(p.tagline, { max: 120, what: 'Подзаголовок' }); any = true; }
      if (p.description !== undefined) { next.description = cleanText(p.description, { max: 4000, what: 'Описание' }); any = true; }
      if (p.recap !== undefined) {
        const r = p.recap;
        if (!isObj(r)) fail('«В прошлой серии»: нужен объект {title, text, xp, loot}');
        if (r.title !== undefined) next.recap.title = cleanLine(r.title, { max: 80, what: 'Заголовок серии' });
        if (r.text !== undefined) next.recap.text = cleanText(r.text, { max: 4000, what: 'Текст серии' });
        if (r.xp !== undefined) next.recap.xp = cleanInt(r.xp, { min: 0, max: 1_000_000, what: 'Опыт', def: 0 });
        if (r.loot !== undefined) {
          const loot = r.loot ?? [];
          if (!Array.isArray(loot) || loot.length > MAX_LOOT) fail(`Добыча: список, не больше ${MAX_LOOT} предметов`);
          next.recap.loot = loot.map((x) => cleanLine(x, { max: 80, what: 'Предмет добычи' })).filter(Boolean);
        }
        any = true;
      }
      if (!any) fail('Нет изменений');
      c.t.campaign = next;
      changed(c);
      return { campaign: next };
    });

    on('table:world:save', (p, c) => {
      requireMaster(c);
      const raw = isObj(p.entry) ? p.entry : isObj(p.item) ? p.item : fail('Запись мира: нужен объект {kind, name, text}');
      const prev = raw.id != null ? findIn(c.t.world, raw.id, 'Запись не найдена') : null;
      const e = prev ? { ...prev } : { id: newId(), kind: 'npc', name: '', text: '' };
      if (!prev || raw.kind !== undefined) {
        if (!WORLD_KINDS.includes(raw.kind)) fail('Вид записи: villain, ally, npc, place или item');
        e.kind = raw.kind;
      }
      if (!prev || raw.name !== undefined) e.name = cleanLine(raw.name, { max: 60, what: 'Имя', required: true });
      if (raw.text !== undefined) e.text = cleanText(raw.text, { max: 2000, what: 'Описание' });
      if (prev) c.t.world[c.t.world.indexOf(prev)] = e;
      else {
        if (c.t.world.length >= MAX_WORLD) fail(`Записей мира — не больше ${MAX_WORLD}`);
        c.t.world.push(e);
      }
      changed(c);
      return { entry: e };
    });

    on('table:world:delete', (p, c) => {
      requireMaster(c);
      const e = findIn(c.t.world, p.id, 'Запись не найдена');
      c.t.world.splice(c.t.world.indexOf(e), 1);
      changed(c);
    });

    on('table:session:save', (p, c) => {
      requireMaster(c);
      if (!isObj(p.session)) fail('Сессия: нужен объект {n, title, date, summary}');
      const raw = p.session;
      const prev = raw.id != null ? findIn(c.t.sessions, raw.id, 'Сессия не найдена') : null;
      const nextN = c.t.sessions.reduce((n, x) => Math.max(n, x.n), 0) + 1;
      const s = prev ? { ...prev } : { id: newId(), n: Math.min(nextN, 9999), title: '', date: null, summary: '' };
      if (raw.n != null) s.n = cleanInt(raw.n, { min: 1, max: 9999, what: 'Номер сессии' });
      if (raw.title !== undefined) s.title = cleanLine(raw.title, { max: 80, what: 'Название сессии' });
      if (raw.date !== undefined) s.date = cleanDate(raw.date);
      if (raw.summary !== undefined) s.summary = cleanText(raw.summary, { max: 4000, what: 'Итоги сессии' });
      if (prev) c.t.sessions[c.t.sessions.indexOf(prev)] = s;
      else {
        if (c.t.sessions.length >= MAX_SESSIONS) fail(`Сессий — не больше ${MAX_SESSIONS}`);
        c.t.sessions.push(s);
      }
      c.t.sessions.sort((a, b) => a.n - b.n);
      changed(c);
      return { session: s };
    });

    on('table:session:delete', (p, c) => {
      requireMaster(c);
      const s = findIn(c.t.sessions, p.id, 'Сессия не найдена');
      c.t.sessions.splice(c.t.sessions.indexOf(s), 1);
      changed(c);
    });

    on('table:master:set', (p, c) => {
      if (!c.isMaster && !c.canManage) fail('Назначить мастера может только мастер стола или модератор');
      const u = typeof p.userId === 'string' ? findUser(p.userId) : null;
      if (!u || u.isBot || !isMember(c.server, u.id) || !has(computeChannel(c.server, c.channel.id, u.id), PERMS.VIEW_CHANNEL)) {
        fail('Участник не найден');
      }
      c.t.masterId = u.id;
      changed(c);
      return { masterId: u.id };
    });
  }

  // ---------- для server/realtime.js ----------
  /** Канал стал столом (channel:create / channel:update): новое состояние или прежнее, если пометку снимали */
  function ensureFor(channel, masterId) {
    tableOf(channel, masterId);
    scheduleEmit(channel.id);
  }
  /** Стол закрыт (пометку сняли или канал удалён): подписчикам — table:closed */
  function closeChannel(channelId, reason = 'closed') {
    clearTimeout(timers.get(channelId));
    timers.delete(channelId);
    io.to(room(channelId)).emit('table:closed', { channelId, reason });
    io.in(room(channelId)).socketsLeave(room(channelId));
  }
  /** Канал удалён — стол тоже */
  function dropChannel(channelId) {
    const all = tables();
    if (all[channelId]) { delete all[channelId]; save(); }
    closeChannel(channelId, 'deleted');
  }
  /** Права на сервере изменились: разослать столам заново (заодно отписать тех, кто больше не видит канал) */
  function refreshServer(serverId) {
    for (const t of Object.values(tables())) {
      if (t.serverId === serverId && io.sockets.adapter.rooms.get(room(t.channelId))?.size) scheduleEmit(t.channelId);
    }
  }

  return { attach, ensureFor, closeChannel, dropChannel, refreshServer };
}
