// v27: «Стол» для D&D (server/table.js, docs/superpowers/specs/2026-12-10-dnd-table-design.md) — серверный API.
// Кубики (разбор, границы, ошибки, преимущество/помеха, крит, частота), права игрока и мастера, скрытие от игроков
// (смотрим СЫРЫЕ table:state и table:roll у игрока), бой (порядок, ходы, раунды, удаление участника), карта и туман,
// раздатки, мастерская и кампания, передача роли мастера, флаг table у channel:create/update, удаление канала.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { makeUser, createServer, ack, sleep, waitFor, uniqueName } from './fixtures/api.js';
import { DATA_DIR } from './fixtures/env.js';
import { parseDice, rollDice } from '../server/table-dice.js';

const IMG = `/media/uploads/${'0123456789abcdef01234567'}.png`;
const IMG2 = `/media/uploads/${'abcdefabcdefabcdefabcdef'}.webp`;

const sockets = [];
test.afterEach(() => { while (sockets.length) sockets.pop().disconnect(); });

async function user(prefix) {
  const u = await makeUser(prefix);
  sockets.push(u.socket);
  return u;
}
const ok = (r) => { expect(r.ok, r.error).toBe(true); return r; };
const bad = (r, re) => { expect(r.ok, JSON.stringify(r)).toBe(false); expect(r.error).toMatch(re); return r; };

/** Всё, что пришло сокету по столу: состояния, броски, отписки и сырые данные */
function track(socket, cid) {
  const tr = { states: [], rolls: [], closed: [], raw: [] };
  socket.on('table:state', (d) => { tr.raw.push(d); if (d.channelId === cid) tr.states.push(d.state); });
  socket.on('table:roll', (d) => { tr.raw.push(d); if (d.channelId === cid) tr.rolls.push(d.roll); });
  socket.on('table:closed', (d) => { if (d.channelId === cid) tr.closed.push(d); });
  return tr;
}
const last = (tr) => tr.states.at(-1);
const until = (tr, pred, message = 'table:state') => waitFor(() => {
  const s = last(tr);
  return s && pred(s) ? s : null;
}, { timeout: 5000, interval: 25, message });

/** Мастер (владелец сервера) + игроки, стол открыт у всех */
async function setup({ players = 1 } = {}) {
  const m = await user('tm');
  const server = await createServer(m, 'Стол QA');
  const ps = [];
  for (let i = 0; i < players; i++) {
    const p = await user('tp');
    ok(await ack(p.socket, 'server:join', { inviteCode: server.inviteCode }));
    ps.push(p);
  }
  const c = ok(await ack(m.socket, 'channel:create', { serverId: server.id, name: 'Подземелье', type: 'voice', table: true }));
  const cid = c.channel.id;
  const tm = track(m.socket, cid);
  const tps = ps.map((p) => track(p.socket, cid));
  const om = ok(await ack(m.socket, 'table:open', { channelId: cid }));
  for (const p of ps) p.open = ok(await ack(p.socket, 'table:open', { channelId: cid }));
  const M = (ev, data = {}) => ack(m.socket, ev, { channelId: cid, ...data });
  const P = (i) => (ev, data = {}) => ack(ps[i].socket, ev, { channelId: cid, ...data });
  return { m, ps, p: ps[0], server, cid, om, tm, tps, tp: tps[0], M, P, P0: P(0) };
}

const readDb = () => { try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'db.json'), 'utf8')); } catch { return null; } };

/** Подставной генератор: значения по очереди (и проверка, что значение подходит кубику) */
const seq = (...vals) => {
  const q = [...vals];
  return (sides) => {
    const v = q.shift();
    if (v === undefined || v < 1 || v > sides) throw new Error(`rng: ${v} для d${sides}`);
    return v;
  };
};

test.describe('v27 стол: кубики', () => {
  test('разбор выражений: формы, русские буквы, границы и ошибки', () => {
    expect(parseDice('2d6+3')).toMatchObject({ expr: '2d6+3', count: 2 });
    expect(parseDice(' 1 d 20 + 5 ').expr).toBe('1d20+5');
    expect(parseDice('к20').expr).toBe('1d20');
    expect(parseDice('2д8-1').expr).toBe('2d8-1');
    expect(parseDice('3К6').expr).toBe('3d6');
    expect(parseDice('D20').expr).toBe('1d20');
    expect(parseDice('d%').expr).toBe('1d100');
    expect(parseDice('4d6kh3').expr).toBe('4d6kh3');
    expect(parseDice('2d20kl1+4').expr).toBe('2d20kl1+4');
    expect(parseDice('-1+1d4').expr).toBe('-1+1d4');
    expect(parseDice('+1d4').expr).toBe('1d4');
    expect(parseDice('50d1000').count).toBe(50);
    expect(parseDice('50d6+50d6').count).toBe(100);
    expect(parseDice('1d6+10000').expr).toBe('1d6+10000');
    const sixty = '10d6' + '+1d6'.repeat(14);
    expect(sixty).toHaveLength(60);
    expect(parseDice(sixty).count).toBe(24);
    const cases = [
      ['', /Введите/], ['   ', /Введите/], [null, /Введите/], [42, /Введите/],
      ['51d6', /от 1 до 50/], ['0d6', /от 1 до 50/], ['1d1', /от 2 до 1000/], ['1d1001', /от 2 до 1000/],
      ['4d6kh0', /K/], ['2d6kh3', /K/], ['50d6+50d6+1d4', /100 кубиков/],
      ['1d20+', /Непонятн/], ['1d6*2', /Непонятн/], ['abc', /Непонятн/], ['d', /Непонятн/], ['1d20++2', /Непонятн/],
      ['2d6kh', /Непонятн/], ['1d6+10001', /10000/], ['5', /нет кубиков/], ['5+3', /нет кубиков/],
      ['1d6' + ' '.repeat(57) + '+1', /длинное/],
    ];
    for (const [expr, re] of cases) expect(() => parseDice(expr), String(expr)).toThrow(re);
  });

  test('бросок: сумма, kh/kl, преимущество/помеха, крит, вычитание, d%', () => {
    let r = rollDice(parseDice('2d6+3'), { rng: seq(4, 5) });
    expect(r).toEqual({ expr: '2d6+3', mode: null, dice: [{ sides: 6, v: 4 }, { sides: 6, v: 5 }], mod: 3, total: 12, crit: null });
    r = rollDice(parseDice('4d6kh3'), { rng: seq(1, 6, 3, 6) });
    expect(r.total).toBe(15);
    expect(r.dice.map((d) => !!d.drop)).toEqual([true, false, false, false]);
    r = rollDice(parseDice('3d6kl1'), { rng: seq(5, 2, 2) });
    expect(r.total).toBe(2);
    expect(r.dice.filter((d) => d.drop)).toHaveLength(2);
    // 2d20kl1 — один оставшийся d20: крит считается по нему
    r = rollDice(parseDice('2d20kl1'), { rng: seq(17, 1) });
    expect(r).toMatchObject({ total: 1, crit: 'fail' });
    // преимущество: бросаются два d20, меньший отбрасывается
    r = rollDice(parseDice('1d20+5'), { mode: 'adv', rng: seq(7, 15) });
    expect(r).toMatchObject({ mode: 'adv', total: 20, mod: 5, crit: null });
    expect(r.dice).toEqual([{ sides: 20, v: 7, drop: true }, { sides: 20, v: 15 }]);
    r = rollDice(parseDice('d20+5'), { mode: 'dis', rng: seq(7, 15) });
    expect(r).toMatchObject({ mode: 'dis', total: 12 });
    expect(r.dice).toEqual([{ sides: 20, v: 7 }, { sides: 20, v: 15, drop: true }]);
    // крит: 20 — успех, 1 — провал; с преимуществом/помехой — по оставшемуся
    expect(rollDice(parseDice('1d20+2'), { rng: seq(20) })).toMatchObject({ total: 22, crit: 'success' });
    expect(rollDice(parseDice('1d20'), { rng: seq(1) })).toMatchObject({ total: 1, crit: 'fail' });
    expect(rollDice(parseDice('1d20'), { mode: 'adv', rng: seq(1, 20) })).toMatchObject({ total: 20, crit: 'success' });
    expect(rollDice(parseDice('1d20'), { mode: 'dis', rng: seq(1, 20) })).toMatchObject({ total: 1, crit: 'fail' });
    // два оставшихся d20 — крита нет; d20 с кубиками урона — есть
    expect(rollDice(parseDice('2d20'), { rng: seq(20, 20) }).crit).toBe(null);
    expect(rollDice(parseDice('1d20+1d6'), { rng: seq(20, 3) })).toMatchObject({ total: 23, crit: 'success' });
    // режим без единственного d20 не применяется
    r = rollDice(parseDice('2d6'), { mode: 'adv', rng: seq(3, 4) });
    expect(r).toMatchObject({ mode: null, total: 7 });
    expect(r.dice).toHaveLength(2);
    expect(rollDice(parseDice('1d20+1d20'), { mode: 'dis', rng: seq(3, 4) })).toMatchObject({ mode: null, total: 7 });
    expect(rollDice(parseDice('2d20kh1'), { mode: 'adv', rng: seq(3, 4) })).toMatchObject({ mode: null, total: 4 });
    // вычитание кубика
    r = rollDice(parseDice('1d8-1d4+2'), { rng: seq(5, 3) });
    expect(r.total).toBe(4);
    expect(r.dice[1]).toEqual({ sides: 4, v: 3, neg: true });
    expect(rollDice(parseDice('d%'), { rng: seq(100) })).toMatchObject({ total: 100, dice: [{ sides: 100, v: 100 }] });
    // настоящий генератор: в границах
    for (let i = 0; i < 300; i++) {
      const x = rollDice(parseDice('1d20'));
      expect(x.total).toBeGreaterThanOrEqual(1);
      expect(x.total).toBeLessThanOrEqual(20);
    }
    const big = rollDice(parseDice('50d1000+50d2'));
    expect(big.dice).toHaveLength(100);
  });

  test('через сокет: журнал, table:roll, adv/dis, крит, скрытый бросок, герой, ошибки', async () => {
    const { M, P0, tm, tp, p, m } = await setup();
    let r = ok(await P0('table:roll', { expr: '2d6 + 3', label: 'Урон' }));
    expect(r.roll).toMatchObject({ by: p.user.id, expr: '2d6+3', label: 'Урон', mode: null, mod: 3, hidden: false, heroId: null, crit: null });
    expect(r.roll.id).toMatch(/^[0-9a-f]{16}$/);
    expect(r.roll.dice).toHaveLength(2);
    expect(r.roll.total).toBe(r.roll.dice[0].v + r.roll.dice[1].v + 3);
    const id1 = r.roll.id;
    await until(tm, (s) => s.rolls.some((x) => x.id === id1));
    await until(tp, (s) => s.rolls.some((x) => x.id === id1));
    await waitFor(() => tm.rolls.some((x) => x.id === id1) && tp.rolls.some((x) => x.id === id1), { message: 'table:roll обоим' });
    expect(tp.rolls.find((x) => x.id === id1)).toEqual(r.roll);

    // преимущество и помеха
    for (const mode of ['adv', 'dis']) {
      r = ok(await P0('table:roll', { expr: 'к20+5', mode }));
      expect(r.roll.mode).toBe(mode);
      expect(r.roll.dice).toHaveLength(2);
      const kept = r.roll.dice.filter((d) => !d.drop);
      expect(kept).toHaveLength(1);
      const vals = r.roll.dice.map((d) => d.v);
      expect(kept[0].v).toBe(mode === 'adv' ? Math.max(...vals) : Math.min(...vals));
      expect(r.roll.total).toBe(kept[0].v + 5);
      expect(r.roll.crit).toBe(kept[0].v === 20 ? 'success' : kept[0].v === 1 ? 'fail' : null);
    }
    bad(await P0('table:roll', { expr: '1d20', mode: 'double' }), /Режим/);
    // ошибки разбора — по-русски, попытку не тратят
    bad(await P0('table:roll', { expr: '101d6' }), /от 1 до 50/);
    bad(await P0('table:roll', { expr: '' }), /Введите/);
    bad(await P0('table:roll', { expr: '1d6', label: 'x'.repeat(61) }), /длинн/);
    // скрытый — только мастер
    bad(await P0('table:roll', { expr: '1d20', hidden: true }), /мастер/i);
    // бросок за героя: свой — да, чужой — нет; мастер — за любого
    const mh = ok(await M('table:hero:save', { hero: { name: 'Герой мастера' } })).hero;
    bad(await P0('table:roll', { expr: '1d20', heroId: mh.id }), /своего героя/);
    bad(await P0('table:roll', { expr: '1d20', heroId: 'ffffffffffffffff' }), /Герой не найден/);
    const ph = ok(await P0('table:hero:save', { hero: { name: 'Арья' } })).hero;
    r = ok(await P0('table:roll', { expr: '1d20', heroId: ph.id }));
    expect(r.roll.heroId).toBe(ph.id);
    expect(r.roll.crit).toBe(r.roll.dice[0].v === 20 ? 'success' : r.roll.dice[0].v === 1 ? 'fail' : null);
    r = ok(await M('table:roll', { expr: '1d20', heroId: ph.id, hidden: true }));
    expect(r.roll).toMatchObject({ heroId: ph.id, hidden: true, by: m.user.id });
    expect(r.roll.dice).toHaveLength(1);
  });

  test('частота: 10 бросков за 5 с на пользователя', async () => {
    const { P0 } = await setup();
    for (let i = 0; i < 10; i++) ok(await P0('table:roll', { expr: '1d4' }));
    bad(await P0('table:roll', { expr: '1d4' }), /Слишком много бросков/);
    bad(await P0('table:roll', { expr: '1d4' }), /подождите/);
  });
});

test.describe('v27 стол: права и данные', () => {
  test('права: игрок правит только своих героев и не командует боем, картой и мастерской', async () => {
    const { M, P0, P, ps } = await setup({ players: 2 });
    const P1 = P(1);
    const mine = ok(await P0('table:hero:save', {
      hero: {
        name: '  Торин  ', cls: 'Воин', race: 'Дварф', stats: { str: 16, dex: 12, con: 15, int: 8, wis: 10, cha: 10 }, hpMax: 12,
        skills: ['athletics', 'perception'], expertise: ['athletics'], saves: ['str', 'con'], color: '#AA3311',
        attacks: [{ name: 'Секира', bonus: 5, damage: '1к8 + 3' }], features: 'Второе дыхание\n\n\n\nВсплеск', ownerId: ps[1].user.id,
      },
    })).hero;
    expect(mine).toMatchObject({
      name: 'Торин', cls: 'Воин', race: 'Дварф', ownerId: ps[0].user.id, level: 1, prof: 2, hp: 12, hpMax: 12, tempHp: 0, ac: 10, speed: 30,
      pos: null, portrait: null, color: '#aa3311', skills: ['athletics', 'perception'], expertise: ['athletics'], saves: ['str', 'con'], conditions: [],
      features: 'Второе дыхание\n\nВсплеск',
    });
    expect(mine.stats).toEqual({ str: 16, dex: 12, con: 15, int: 8, wis: 10, cha: 10 });
    expect(mine.attacks[0]).toMatchObject({ name: 'Секира', bonus: 5, damage: '1d8+3', note: '' });
    expect(mine.attacks[0].id).toMatch(/^[0-9a-f]{16}$/);
    const other = ok(await P1('table:hero:save', { hero: { name: 'Чужой' } })).hero;
    expect(other.ownerId).toBe(ps[1].user.id);

    // чужого героя — нельзя
    const ref = `hero:${other.id}`;
    bad(await P0('table:hero:save', { hero: { id: other.id, name: 'Взлом' } }), /своего героя/);
    bad(await P0('table:hero:delete', { heroId: other.id }), /своего героя/);
    bad(await P0('table:hero:hp', { heroId: other.id, delta: -5 }), /своего героя/);
    bad(await P0('table:condition', { ref, condition: 'prone', on: true }), /своего героя/);
    bad(await P0('table:token:move', { ref, x: 1, y: 1 }), /своего героя/);

    // своего — можно; изменение частичное
    let h = ok(await P0('table:hero:save', { hero: { id: mine.id, level: 5 } })).hero;
    expect(h).toMatchObject({ name: 'Торин', level: 5, prof: 3, hpMax: 12 });
    h = ok(await P0('table:hero:save', { hero: { id: mine.id, prof: 4, tempHp: 5, hp: 50 } })).hero;
    expect(h).toMatchObject({ prof: 4, tempHp: 5, hp: 12 }); // hp не больше hpMax
    // урон снимает сначала временные хиты, лечение — до максимума
    h = ok(await P0('table:hero:hp', { heroId: mine.id, delta: -8 })).hero;
    expect(h).toMatchObject({ tempHp: 0, hp: 9 });
    h = ok(await P0('table:hero:hp', { heroId: mine.id, delta: 100 })).hero;
    expect(h.hp).toBe(12);
    h = ok(await P0('table:hero:hp', { heroId: mine.id, delta: -100 })).hero;
    expect(h.hp).toBe(0);
    bad(await P0('table:hero:hp', { heroId: mine.id, delta: 1.5 }), /Урон/);
    let c = ok(await P0('table:condition', { ref: `hero:${mine.id}`, condition: 'prone', on: true }));
    expect(c.conditions).toEqual(['prone']);
    c = ok(await P0('table:condition', { ref: `hero:${mine.id}`, condition: 'prone', on: true }));
    expect(c.conditions).toEqual(['prone']);
    c = ok(await P0('table:condition', { ref: `hero:${mine.id}`, condition: 'prone', on: false }));
    expect(c.conditions).toEqual([]);
    bad(await P0('table:condition', { ref: `hero:${mine.id}`, condition: 'sleepy', on: true }), /Неизвестное состояние/);
    expect(ok(await P0('table:token:move', { ref: `hero:${mine.id}`, x: 2, y: 3 })).pos).toEqual({ x: 2, y: 3 });

    // мастер правит любого
    expect(ok(await M('table:hero:save', { hero: { id: other.id, name: 'Исправлено мастером' } })).hero.ownerId).toBe(ps[1].user.id);
    ok(await M('table:condition', { ref, condition: 'poisoned', on: true }));
    ok(await M('table:token:move', { ref, x: 0, y: 0 }));

    // команды мастера — игроку нельзя (проверка прав раньше поиска)
    const masterOnly = [
      ['table:enemy:save', { enemy: { name: 'Гоблин', hpMax: 7 } }], ['table:enemy:delete', { enemyId: 'x' }],
      ['table:enemy:hp', { enemyId: 'x', delta: -1 }], ['table:condition', { ref: 'enemy:ffffffffffffffff', condition: 'prone', on: true }],
      ['table:token:move', { ref: 'enemy:ffffffffffffffff', x: 1, y: 1 }],
      ['table:combat:start', {}], ['table:combat:prev', {}], ['table:combat:add', { ref }], ['table:combat:remove', { ref }],
      ['table:combat:end', {}], ['table:map:set', { cols: 10 }], ['table:map:fog', { all: true }],
      ['table:master:notes', { notes: 'x' }], ['table:master:plan', { plan: [] }],
      ['table:handout:add', { url: IMG, title: 'x' }], ['table:handout:delete', { id: 'x' }], ['table:handout:show', { id: null }],
      ['table:campaign:save', { title: 'x' }], ['table:world:save', { entry: { kind: 'npc', name: 'x' } }], ['table:world:delete', { id: 'x' }],
      ['table:session:save', { session: { title: 'x' } }], ['table:session:delete', { id: 'x' }],
      ['table:master:set', { userId: ps[0].user.id }],
    ];
    for (const [ev, data] of masterOnly) bad(await P0(ev, data), /мастер/i);

    // не больше 3 героев у игрока
    ok(await P0('table:hero:save', { hero: { name: 'Второй' } }));
    ok(await P0('table:hero:save', { hero: { name: 'Третий' } }));
    bad(await P0('table:hero:save', { hero: { name: 'Четвёртый' } }), /не больше 3/);

    // проверка полей
    const cases = [
      [{ name: '' }, /Имя/], [{ name: 'x'.repeat(41) }, /Имя/], [{ name: 'a', stats: { str: 31 } }, /от 1 до 30/],
      [{ name: 'a', stats: { luck: 10 } }, /Характеристик/], [{ name: 'a', cls: 'к'.repeat(31) }, /Класс/], [{ name: 'a', race: 'р'.repeat(31) }, /Раса/],
      [{ name: 'a', portrait: 'https://evil.example/x.png' }, /картинк/], [{ name: 'a', portrait: '/media/uploads/../db.json' }, /картинк/],
      [{ name: 'a', portrait: '/media/uploads/0123456789abcdef01234567.svg' }, /картинк/],
      [{ name: 'a', skills: ['flying'] }, /навык/], [{ name: 'a', saves: ['luck'] }, /спасброс/], [{ name: 'a', level: 21 }, /Уровень/],
      [{ name: 'a', level: 0 }, /Уровень/], [{ name: 'a', hpMax: 0 }, /хит/i], [{ name: 'a', ac: 41 }, /КД/],
      [{ name: 'a', color: 'red' }, /Цвет/], [{ name: 'a', attacks: Array.from({ length: 21 }, () => ({ name: 'x' })) }, /атак/i],
      [{ name: 'a', attacks: [{ name: 'Меч', damage: 'abc' }] }, /Непонятн/], [{ name: 'a', attacks: 'x' }, /атак/i],
      [{ name: 'a', notes: 'x'.repeat(4001) }, /Заметки/], [{ name: 'a', conditions: ['sleepy'] }, /состояние/],
    ];
    for (const [hero, re] of cases) bad(await P1('table:hero:save', { hero }), re);
    bad(await P1('table:hero:save', { hero: 'Торин' }), /Герой/);
    bad(await P1('table:hero:save', { hero: { id: 'ffffffffffffffff', name: 'x' } }), /Герой не найден/);
    expect(ok(await P1('table:hero:save', { hero: { name: 'С портретом', portrait: IMG } })).hero.portrait).toBe(IMG);

    // мастер создаёт героя игроку; владелец — участник, видящий канал
    const forP1 = ok(await M('table:hero:save', { hero: { name: 'Для второго', ownerId: ps[1].user.id } })).hero;
    expect(forP1.ownerId).toBe(ps[1].user.id);
    bad(await M('table:hero:save', { hero: { name: 'x', ownerId: 'ffffffffffffffff' } }), /Игрок не найден/);
    bad(await M('table:hero:save', { hero: { name: 'Пятый', ownerId: ps[0].user.id } }), /не больше 3/);
    ok(await P0('table:hero:delete', { heroId: mine.id }));
    bad(await P0('table:hero:delete', { heroId: mine.id }), /Герой не найден/);
  });

  test('скрытие: игрок не получает заметки, здоровье противников, скрытые броски и противников под туманом', async () => {
    const { M, tm, tp, p, m } = await setup();
    ok(await M('table:map:set', { cols: 10, rows: 8 }));
    const SECRET = `Секрет${uniqueName()}`;
    ok(await M('table:master:notes', { notes: `${SECRET} — дракон в подвале` }));
    ok(await M('table:master:plan', { plan: [{ text: `${SECRET}-план`, done: false }] }));
    const ho = ok(await M('table:handout:add', { url: IMG, title: `${SECRET}-раздатка` })).handout;
    const gob = ok(await M('table:enemy:save', {
      enemy: { name: 'Гоблин', hpMax: 30, ac: 15, initBonus: 2, note: `${SECRET}-заметка`, attacks: [{ name: 'Ятаган', bonus: 4, damage: '1d6+2' }] },
    })).enemy;
    expect(gob).toMatchObject({ name: 'Гоблин', hp: 30, hpMax: 30, ac: 15, initBonus: 2, pos: null, conditions: [] });
    const HIDDEN = `Тень${uniqueName()}`;
    const shadow = ok(await M('table:enemy:save', { enemy: { name: HIDDEN, hpMax: 20 } })).enemy;
    const prepared = ok(await M('table:enemy:save', { enemy: { name: `Заготовка${uniqueName()}`, hpMax: 5 } })).enemy;
    ok(await M('table:map:fog', { cells: [[5, 5], [6, 5]], hidden: true }));
    ok(await M('table:token:move', { ref: `enemy:${gob.id}`, x: 2, y: 2 }));
    ok(await M('table:token:move', { ref: `enemy:${shadow.id}`, x: 5, y: 5 }));
    ok(await M('table:condition', { ref: `enemy:${shadow.id}`, condition: 'invisible', on: true }));
    const hr = ok(await M('table:roll', { expr: '1d20+7', label: `${SECRET}-бросок`, hidden: true })).roll;
    expect(hr).toMatchObject({ hidden: true, expr: '1d20+7', mod: 7, label: `${SECRET}-бросок` });

    // мастер видит всё
    const ms = await until(tm, (s) => s.rolls.some((r) => r.id === hr.id) && s.enemies.find((e) => e.id === shadow.id)?.conditions.length);
    expect(ms.me).toEqual({ isMaster: true, canManage: true });
    expect(ms.master.notes).toContain(SECRET);
    expect(ms.master.plan[0]).toMatchObject({ text: `${SECRET}-план`, done: false });
    expect(ms.master.handouts).toEqual([ho]);
    expect(ms.enemies.map((e) => e.id)).toEqual([gob.id, shadow.id, prepared.id]);
    expect(ms.enemies[0]).toMatchObject({ hp: 30, hpMax: 30, ac: 15 });
    expect(ms.rolls.find((r) => r.id === hr.id)).toEqual(hr);

    // игрок: только то, что ему можно
    const ps = await until(tp, (s) => s.rolls.some((r) => r.id === hr.id) && s.enemies.some((e) => e.id === gob.id && e.pos));
    expect(ps.me).toEqual({ isMaster: false, canManage: false });
    expect(ps).not.toHaveProperty('master');
    expect(ps.enemies.map((e) => e.id)).toEqual([gob.id]); // под туманом и заготовка — не приходят
    const g = ps.enemies[0];
    expect(g).toMatchObject({ id: gob.id, name: 'Гоблин', wound: 'ok', pos: { x: 2, y: 2 }, conditions: [] });
    for (const k of ['hp', 'hpMax', 'ac', 'attacks', 'note', 'initBonus']) expect(g).not.toHaveProperty(k);
    const pr = ps.rolls.find((r) => r.id === hr.id);
    expect(pr).toEqual({ id: hr.id, at: hr.at, by: m.user.id, hidden: true, label: 'Скрытый бросок' });
    expect(ps.map.fog).toHaveLength(80);
    expect(ps.map.fog[5 * 10 + 5]).toBe(1);
    await waitFor(() => tp.rolls.some((r) => r.id === hr.id), { message: 'table:roll игроку' });
    expect(tp.rolls.find((r) => r.id === hr.id)).toEqual(pr);
    expect(p.open.state).not.toHaveProperty('master');
    // во ВСЁМ, что пришло игроку, — ни секретов, ни скрытых противников
    const raw = JSON.stringify(tp.raw) + JSON.stringify(p.open);
    for (const s of [SECRET, HIDDEN, shadow.id, prepared.id, 'Ятаган']) expect(raw).not.toContain(s);

    // ранения: >50 % — цел, >25 % — ранен, >0 — тяжело ранен, 0 — повержен
    const wound = async (delta, w) => {
      ok(await M('table:enemy:hp', { enemyId: gob.id, delta }));
      await until(tp, (s) => s.enemies.find((e) => e.id === gob.id)?.wound === w, `wound ${w}`);
    };
    await wound(-15, 'hurt'); // 15/30
    await wound(-8, 'bad'); // 7/30
    await wound(-100, 'down'); // 0
    expect(ok(await M('table:enemy:hp', { enemyId: gob.id, delta: 100 })).enemy.hp).toBe(30);
    await until(tp, (s) => s.enemies.find((e) => e.id === gob.id)?.wound === 'ok');

    // бой: противник под туманом с брошенной инициативой — в порядке ходов есть имя, в списке противников его нет
    ok(await M('table:combat:start', { enemyIds: [shadow.id] }));
    const ps2 = await until(tp, (s) => s.combat.active);
    const entry = ps2.combat.order.find((o) => o.key === `enemy:${shadow.id}`);
    expect(entry).toMatchObject({ name: HIDDEN });
    expect(typeof entry.init).toBe('number');
    expect(ps2.enemies.some((e) => e.id === shadow.id)).toBe(false);
    expect(ps2.rolls.filter((r) => r.hidden)).toHaveLength(2); // инициатива противника — скрытым броском
    for (const r of ps2.rolls.filter((x) => x.hidden)) expect(Object.keys(r).sort()).toEqual(['at', 'by', 'hidden', 'id', 'label']);
    const ms2 = await until(tm, (s) => s.combat.active);
    expect(ms2.rolls.at(-1)).toMatchObject({ hidden: true, expr: '1d20', label: `Инициатива: ${HIDDEN}` });

    // туман снят — противник виден
    ok(await M('table:map:fog', { all: false }));
    const ps3 = await until(tp, (s) => s.enemies.some((e) => e.id === shadow.id));
    expect(ps3.enemies.find((e) => e.id === shadow.id)).toMatchObject({ wound: 'ok', conditions: ['invisible'] });

    // раздатка: «показать всем» — видна; null — убрать; удалённая снимается с показа
    expect(ps3.shown).toBe(null);
    ok(await M('table:handout:show', { id: ho.id }));
    const ps4 = await until(tp, (s) => s.shown?.id === ho.id);
    expect(ps4.shown).toMatchObject({ id: ho.id, url: IMG, title: ho.title });
    expect(typeof ps4.shown.at).toBe('number');
    expect(ps4).not.toHaveProperty('master');
    ok(await M('table:handout:show', { id: null }));
    await until(tp, (s) => s.shown === null);
    ok(await M('table:handout:show', { id: ho.id }));
    await until(tp, (s) => s.shown?.id === ho.id);
    ok(await M('table:handout:delete', { id: ho.id }));
    await until(tp, (s) => s.shown === null);
    bad(await M('table:handout:show', { id: ho.id }), /Раздатка не найдена/);
  });

  test('бой: порядок по инициативе и ЛОВ, ходы, раунды, удаление участника', async () => {
    const { M, P0, tm } = await setup();
    const a = ok(await P0('table:hero:save', { hero: { name: 'Быстрый', stats: { dex: 16 } } })).hero;
    const b = ok(await P0('table:hero:save', { hero: { name: 'Медленный', stats: { dex: 10 } } })).hero;
    const e = ok(await M('table:enemy:save', { enemy: { name: 'Орк', hpMax: 15, initBonus: 1 } })).enemy;
    const e2 = ok(await M('table:enemy:save', { enemy: { name: 'Волк', hpMax: 11, initBonus: 2 } })).enemy;
    const [A, B, E, E2] = [`hero:${a.id}`, `hero:${b.id}`, `enemy:${e.id}`, `enemy:${e2.id}`];
    bad(await P0('table:combat:next'), /Бой не идёт/);
    bad(await M('table:combat:start', { enemyIds: ['ffffffffffffffff'] }), /Противник не найден/);

    ok(await M('table:combat:start', { enemyIds: [e.id] }));
    bad(await M('table:combat:start', {}), /уже идёт/);
    let s = await until(tm, (x) => x.combat.active);
    expect(s.combat).toMatchObject({ active: true, round: 1, turn: 0 });
    expect(s.combat.order.map((o) => o.key)).toEqual([E, A, B]);
    expect(s.combat.order[0].init).toBeGreaterThanOrEqual(2);
    expect(s.combat.order[0].init).toBeLessThanOrEqual(21);
    expect(s.combat.order[0]).toMatchObject({ name: 'Орк' });
    expect(s.combat.order.slice(1).map((o) => o.init)).toEqual([null, null]);

    // игрок бросает инициативу своему герою (d20 + мод ЛОВ); число — только мастер
    const ir = ok(await P0('table:combat:init', { ref: A }));
    expect(ir.roll).toMatchObject({ heroId: a.id, label: 'Инициатива', hidden: false });
    expect(ir.roll.dice[0].sides).toBe(20);
    expect(ir.roll.total).toBe(ir.roll.dice[0].v + 3);
    expect(ir.init).toBe(ir.roll.total);
    bad(await P0('table:combat:init', { ref: A, value: 30 }), /мастер/);
    bad(await P0('table:combat:init', { ref: E }), /мастер/);
    bad(await M('table:combat:init', { ref: E2 }), /не участвует в бою/);
    bad(await M('table:combat:init', { ref: A, value: 1.5 }), /Инициатива/);

    // ничья по инициативе — выше ЛОВ ходит раньше
    ok(await M('table:combat:init', { ref: B, value: 15 }));
    ok(await M('table:combat:init', { ref: A, value: 15 }));
    ok(await M('table:combat:init', { ref: E, value: 12 }));
    s = await until(tm, (x) => x.combat.order.at(-1).init === 12);
    expect(s.combat.order.map((o) => [o.key, o.init])).toEqual([[A, 15], [B, 15], [E, 12]]);
    expect(s.combat.turn).toBe(0);

    // ход своего героя — игрок может «следующий», чужой ход — нет
    expect(ok(await P0('table:combat:next')).combat).toMatchObject({ round: 1, turn: 1 });
    expect(ok(await P0('table:combat:next')).combat).toMatchObject({ round: 1, turn: 2 });
    bad(await P0('table:combat:next'), /не ваш ход/);
    expect(ok(await M('table:combat:next')).combat).toMatchObject({ round: 2, turn: 0 });
    bad(await P0('table:combat:prev'), /мастер/);
    expect(ok(await M('table:combat:prev')).combat).toMatchObject({ round: 1, turn: 2 });
    ok(await M('table:combat:prev'));
    ok(await M('table:combat:prev'));
    expect(ok(await M('table:combat:prev')).combat).toMatchObject({ round: 1, turn: 0 }); // раньше начала — некуда
    expect(ok(await M('table:combat:next')).combat).toMatchObject({ round: 1, turn: 1 }); // ход B

    // убрать участника до текущего — ход остаётся у того же
    ok(await M('table:combat:remove', { ref: A }));
    s = await until(tm, (x) => x.combat.order.length === 2);
    expect(s.combat.order.map((o) => o.key)).toEqual([B, E]);
    expect(s.combat.order[s.combat.turn].key).toBe(B);
    bad(await M('table:combat:remove', { ref: A }), /не участвует в бою/);
    // вернуть: героя — без инициативы в конец; противника — с броском
    ok(await M('table:combat:add', { ref: A }));
    bad(await M('table:combat:add', { ref: A }), /уже в бою/);
    ok(await M('table:combat:add', { ref: E2 }));
    s = await until(tm, (x) => x.combat.order.length === 4);
    expect(s.combat.order.at(-1)).toMatchObject({ key: A, init: null });
    expect(typeof s.combat.order.find((o) => o.key === E2).init).toBe('number');
    ok(await M('table:combat:remove', { ref: E2 }));
    s = await until(tm, (x) => x.combat.order.length === 3);
    expect(s.combat.order.map((o) => o.key)).toEqual([B, E, A]);
    expect(s.combat.turn).toBe(0);

    // удалить текущего героя — ход переходит к следующему
    ok(await P0('table:hero:delete', { heroId: b.id }));
    s = await until(tm, (x) => x.combat.order.length === 2);
    expect(s.combat.order.map((o) => o.key)).toEqual([E, A]);
    expect(s.combat.turn).toBe(0);
    // удалить противника до текущего — ход у того же
    ok(await M('table:combat:next'));
    ok(await M('table:enemy:delete', { enemyId: e.id }));
    s = await until(tm, (x) => x.combat.order.length === 1);
    expect(s.combat.order[s.combat.turn].key).toBe(A);
    expect(s.enemies.map((x) => x.id)).toEqual([e2.id]);
    // убрать последнего текущего — новый раунд
    ok(await M('table:combat:add', { ref: E2 }));
    ok(await M('table:combat:init', { ref: E2, value: -5 }));
    ok(await M('table:combat:init', { ref: A, value: 10 }));
    s = await until(tm, (x) => x.combat.order.length === 2 && x.combat.order[1].init === -5);
    expect(s.combat.order.map((o) => o.key)).toEqual([A, E2]);
    ok(await M('table:combat:next'));
    s = await until(tm, (x) => x.combat.turn === 1);
    const round = s.combat.round;
    ok(await M('table:combat:remove', { ref: E2 }));
    s = await until(tm, (x) => x.combat.order.length === 1);
    expect(s.combat).toMatchObject({ turn: 0, round: round + 1 });

    expect(ok(await M('table:combat:end')).combat).toEqual({ active: false, round: 0, turn: 0, order: [] });
    s = await until(tm, (x) => !x.combat.active);
    expect(s.combat.order).toEqual([]);
  });

  test('карта и туман: размеры, фон, клетки тумана, фишки', async () => {
    const { M, P0, tp, om } = await setup();
    expect(om.state.map).toMatchObject({ bg: null, feetPerCell: 5 });
    expect(om.state.map.fog).toHaveLength(om.state.map.cols * om.state.map.rows);
    expect(om.state.map.fog.every((v) => v === 0)).toBe(true);
    for (const [patch, re] of [
      [{ cols: 4 }, /от 5 до 60/], [{ cols: 61 }, /от 5 до 60/], [{ rows: 41 }, /от 5 до 40/], [{ rows: 'x' }, /от 5 до 40/],
      [{ feetPerCell: 0 }, /клетк/i], [{ bg: 'https://evil.example/x.png' }, /картинк/], [{ bg: '/media/uploads/abc.png' }, /картинк/],
      [{ bg: '/media/uploads/0123456789abcdef01234567.svg' }, /картинк/], [{}, /Нет изменений/],
    ]) bad(await M('table:map:set', patch), re);
    let map = ok(await M('table:map:set', { cols: 10, rows: 8, bg: IMG, feetPerCell: 10 })).map;
    expect(map).toMatchObject({ cols: 10, rows: 8, bg: IMG, feetPerCell: 10 });
    expect(map.fog).toHaveLength(80);

    ok(await M('table:map:fog', { cells: [[0, 0], [9, 7], [3, 4]], hidden: true }));
    let s = await until(tp, (x) => x.map.fog.filter(Boolean).length === 3);
    expect([s.map.fog[0], s.map.fog[79], s.map.fog[4 * 10 + 3]]).toEqual([1, 1, 1]);
    ok(await M('table:map:fog', { cells: [[0, 0]], hidden: false }));
    s = await until(tp, (x) => x.map.fog.filter(Boolean).length === 2);
    expect(s.map.fog[0]).toBe(0);
    bad(await M('table:map:fog', { cells: [[10, 0]], hidden: true }), /вне карты/);
    bad(await M('table:map:fog', { cells: 'x', hidden: true }), /Клетки/);
    bad(await M('table:map:fog', { cells: [[1, 1]] }), /hidden/);
    ok(await M('table:map:fog', { all: true }));
    await until(tp, (x) => x.map.fog.every((v) => v === 1));
    ok(await M('table:map:fog', { all: false }));
    await until(tp, (x) => x.map.fog.every((v) => v === 0));

    // фишка героя: игрок двигает своего; вне карты — ошибка; x: null — убрать с карты
    const h = ok(await P0('table:hero:save', { hero: { name: 'Следопыт' } })).hero;
    const ref = `hero:${h.id}`;
    expect(ok(await P0('table:token:move', { ref, x: 9, y: 7 })).pos).toEqual({ x: 9, y: 7 });
    bad(await P0('table:token:move', { ref, x: 10, y: 0 }), /вне карты/);
    bad(await P0('table:token:move', { ref, x: 1.5, y: 0 }), /вне карты/);
    bad(await P0('table:token:move', { ref: 'hero:zzz', x: 1, y: 1 }), /Герой не найден/);
    expect(ok(await P0('table:token:move', { ref, x: null })).pos).toBe(null);
    ok(await P0('table:token:move', { ref, x: 9, y: 7 }));

    // карта меньше: туман в пределах сохраняется, фишки за краем убираются
    ok(await M('table:map:fog', { cells: [[1, 1]], hidden: true }));
    map = ok(await M('table:map:set', { cols: 6, rows: 6 })).map;
    expect(map.fog).toHaveLength(36);
    expect(map.fog[1 * 6 + 1]).toBe(1);
    expect(map.fog.filter(Boolean)).toHaveLength(1);
    s = await until(tp, (x) => x.map.cols === 6 && x.map.fog.length === 36);
    expect(s.heroes.find((x) => x.id === h.id).pos).toBe(null);
    expect(ok(await M('table:map:set', { bg: null })).map.bg).toBe(null);
  });

  test('мастерская и кампания: план, заметки, раздатки, мир, сессии', async () => {
    const { M, tm, tp, om } = await setup();
    expect(om.state.campaign).toMatchObject({ title: 'Подземелье', tagline: '', description: '', recap: { title: '', text: '', xp: 0, loot: [] } });
    const camp = ok(await M('table:campaign:save', {
      title: 'Затерянные шахты', tagline: 'Фанделвер ждёт', description: 'Начало\n\n\n\nконец',
      recap: { title: 'Серия 1', text: 'Гоблины на дороге', xp: 300, loot: ['Меч', '  Зелье  '] },
    })).campaign;
    expect(camp).toEqual({
      title: 'Затерянные шахты', tagline: 'Фанделвер ждёт', description: 'Начало\n\nконец',
      recap: { title: 'Серия 1', text: 'Гоблины на дороге', xp: 300, loot: ['Меч', 'Зелье'] },
    });
    expect(ok(await M('table:campaign:save', { recap: { xp: 450 } })).campaign.recap).toMatchObject({ title: 'Серия 1', xp: 450 });
    bad(await M('table:campaign:save', { title: 'x'.repeat(61) }), /длинн/);
    bad(await M('table:campaign:save', { title: '' }), /Название/);
    bad(await M('table:campaign:save', { recap: { xp: -1 } }), /Опыт/);
    bad(await M('table:campaign:save', { recap: { loot: Array(21).fill('a') } }), /Добыча/);
    bad(await M('table:campaign:save', {}), /Нет изменений/);

    const plan = ok(await M('table:master:plan', { plan: [{ text: 'Таверна' }, { text: 'Засада', done: true }] })).plan;
    expect(plan.map((x) => [x.text, x.done])).toEqual([['Таверна', false], ['Засада', true]]);
    expect(plan[0].id).toMatch(/^[0-9a-f]{16}$/);
    const plan2 = ok(await M('table:master:plan', { plan: [{ ...plan[0], done: true }] })).plan;
    expect(plan2).toEqual([{ id: plan[0].id, text: 'Таверна', done: true }]);
    bad(await M('table:master:plan', { plan: Array.from({ length: 51 }, () => ({ text: 'x' })) }), /План/);
    bad(await M('table:master:plan', { plan: 'x' }), /План/);
    bad(await M('table:master:notes', { notes: 'x'.repeat(20001) }), /Заметки/);
    expect(ok(await M('table:master:notes', { notes: 'Дракон спит' })).notes).toBe('Дракон спит');

    bad(await M('table:handout:add', { url: 'javascript:alert(1)', title: 'x' }), /картинк/);
    const h1 = ok(await M('table:handout:add', { url: IMG, title: 'Карта сокровищ' })).handout;
    const h2 = ok(await M('table:handout:add', { url: IMG2 })).handout;
    expect(h2).toMatchObject({ url: IMG2, title: 'Раздатка' });
    ok(await M('table:handout:delete', { id: h1.id }));
    bad(await M('table:handout:delete', { id: h1.id }), /Раздатка не найдена/);

    const w = ok(await M('table:world:save', { entry: { kind: 'villain', name: 'Чёрный паук', text: 'Дроу' } })).entry;
    expect(w).toMatchObject({ kind: 'villain', name: 'Чёрный паук', text: 'Дроу' });
    expect(ok(await M('table:world:save', { item: { id: w.id, text: 'Нецромант-дроу' } })).entry).toMatchObject({ id: w.id, kind: 'villain', text: 'Нецромант-дроу' });
    bad(await M('table:world:save', { entry: { kind: 'god', name: 'x' } }), /Вид/);
    bad(await M('table:world:save', { entry: { kind: 'npc', name: '' } }), /Имя/);
    const w2 = ok(await M('table:world:save', { entry: { kind: 'place', name: 'Фанделвер' } })).entry;
    ok(await M('table:world:delete', { id: w2.id }));
    bad(await M('table:world:delete', { id: w2.id }), /не найдена/);

    const s1 = ok(await M('table:session:save', { session: { title: 'Начало', date: '2026-12-01', summary: 'Гоблины' } })).session;
    expect(s1).toMatchObject({ n: 1, title: 'Начало', date: '2026-12-01', summary: 'Гоблины' });
    const s2 = ok(await M('table:session:save', { session: { title: 'Пещера', date: null } })).session;
    expect(s2).toMatchObject({ n: 2, date: null });
    expect(ok(await M('table:session:save', { session: { id: s2.id, n: 7 } })).session).toMatchObject({ n: 7, title: 'Пещера' });
    bad(await M('table:session:save', { session: { title: 'x', date: 'завтра' } }), /Дата/);
    bad(await M('table:session:save', { session: { title: 'x', n: 0 } }), /Номер/);
    ok(await M('table:session:delete', { id: s1.id }));

    // игрок видит кампанию, мир и сессии, но не мастерскую
    const ps = await until(tp, (x) => x.sessions.length === 1 && x.world.length === 1 && x.campaign.title === 'Затерянные шахты');
    expect(ps.world[0]).toMatchObject({ id: w.id, name: 'Чёрный паук' });
    expect(ps.sessions[0]).toMatchObject({ id: s2.id, n: 7 });
    expect(ps).not.toHaveProperty('master');
    const ms = await until(tm, (x) => x.master.handouts.length === 1);
    expect(ms.master).toMatchObject({ notes: 'Дракон спит', handouts: [h2] });
  });

  test('противники: не больше 60; журнал бросков — последние 100', async () => {
    const { M, tm } = await setup();
    const ids = [];
    for (let i = 0; i < 60; i++) ids.push(ok(await M('table:enemy:save', { enemy: { name: `Скелет ${i + 1}`, hpMax: 13, initBonus: 2 } })).enemy.id);
    bad(await M('table:enemy:save', { enemy: { name: 'Лишний', hpMax: 1 } }), /не больше 60/);
    bad(await M('table:enemy:save', { enemy: { name: 'x', hpMax: 10000 } }), /хит/i);
    ok(await M('table:combat:start', { enemyIds: ids }));
    let s = await until(tm, (x) => x.combat.active);
    expect(s.combat.order).toHaveLength(60);
    expect(s.rolls).toHaveLength(60);
    ok(await M('table:combat:end'));
    ok(await M('table:combat:start', { enemyIds: ids }));
    s = await until(tm, (x) => x.combat.active && x.rolls.length === 100);
    expect(s.rolls.at(-1).label).toBe('Инициатива: Скелет 60');
    expect(s.rolls[0].label).toBe('Инициатива: Скелет 21');
  });
});

test.describe('v27 стол: мастер, каналы, доступ', () => {
  test('передача роли мастера: мастер или «Управлять каналами»; новый мастер видит мастерскую', async () => {
    const { M, P, ps, m, tm, tps } = await setup({ players: 2 });
    ok(await M('table:master:notes', { notes: 'только мастеру' }));
    bad(await M('table:master:set', { userId: 'ffffffffffffffff' }), /Участник не найден/);
    expect(ok(await M('table:master:set', { userId: ps[0].user.id })).masterId).toBe(ps[0].user.id);
    const sp = await until(tps[0], (s) => s.me.isMaster);
    expect(sp.master.notes).toBe('только мастеру');
    expect(sp.masterId).toBe(ps[0].user.id);
    const sm = await until(tm, (s) => !s.me.isMaster);
    expect(sm).not.toHaveProperty('master');
    expect(sm.me).toEqual({ isMaster: false, canManage: true });
    const s1 = await until(tps[1], (s) => s.masterId === ps[0].user.id);
    expect(s1).not.toHaveProperty('master');
    // бывший мастер — уже не мастер
    bad(await M('table:master:notes', { notes: 'x' }), /мастер/);
    // игрок без прав не назначает
    bad(await P(1)('table:master:set', { userId: ps[1].user.id }), /мастер/);
    // новый мастер передаёт дальше; владелец сервера («Управлять каналами») забирает роль себе
    ok(await P(0)('table:master:set', { userId: ps[1].user.id }));
    await until(tps[1], (s) => s.me.isMaster);
    ok(await M('table:master:set', { userId: m.user.id }));
    await until(tm, (s) => s.me.isMaster && s.master.notes === 'только мастеру');
    await until(tps[1], (s) => !s.me.isMaster && !('master' in s));
  });

  test('флаг table у channel:create/update, потеря доступа и удаление канала', async () => {
    const m = await user('tm');
    const p = await user('tp');
    const server = await createServer(m, 'Каналы стола');
    ok(await ack(p.socket, 'server:join', { inviteCode: server.inviteCode }));
    const sid = server.id;
    const text = server.channels.find((c) => c.type === 'text');
    // обычный голосовой канал — как раньше
    const v = ok(await ack(m.socket, 'channel:create', { serverId: sid, name: 'Голос', type: 'voice' })).channel;
    expect(Object.keys(v).sort()).toEqual(['id', 'name', 'position', 'serverId', 'type']);
    expect(Object.keys(server.channels.find((c) => c.type === 'voice')).sort()).toEqual(['id', 'name', 'position', 'serverId', 'type']);
    bad(await ack(m.socket, 'channel:create', { serverId: sid, name: 'Стол', type: 'text', table: true }), /голосов/);
    bad(await ack(m.socket, 'channel:create', { serverId: sid, name: 'Стол', type: 'voice', table: 'yes' }), /стол/i);
    bad(await ack(p.socket, 'channel:create', { serverId: sid, name: 'Стол', type: 'voice', table: true }), /Недостаточно прав/);
    const t = ok(await ack(m.socket, 'channel:create', { serverId: sid, name: 'Стол', type: 'voice', table: true })).channel;
    expect(t).toMatchObject({ type: 'voice', table: true, name: 'Стол' });
    expect(ok(await ack(m.socket, 'channel:create', { serverId: sid, name: 'Ещё голос', type: 'voice', table: false })).channel).not.toHaveProperty('table');

    // в bootstrap у игрока — пометка у стола и только у него
    const boot = ok(await ack(p.socket, 'bootstrap'));
    const chs = boot.servers.find((s) => s.id === sid).channels;
    expect(chs.find((c) => c.id === t.id).table).toBe(true);
    for (const c of chs.filter((x) => x.id !== t.id)) expect(c).not.toHaveProperty('table');

    // стол открывается; обычный голосовой — нет
    const tr = track(p.socket, t.id);
    const o = ok(await ack(p.socket, 'table:open', { channelId: t.id }));
    expect(o.state).toMatchObject({
      channelId: t.id, serverId: sid, masterId: m.user.id, me: { isMaster: false, canManage: false },
      heroes: [], enemies: [], rolls: [], world: [], sessions: [], shown: null,
      combat: { active: false, round: 0, turn: 0, order: [] },
    });
    expect(o.state).not.toHaveProperty('master');
    bad(await ack(p.socket, 'table:open', { channelId: v.id }), /Стол не найден/);
    bad(await ack(p.socket, 'table:open', { channelId: 'ffffffffffffffff' }), /Стол не найден/);
    bad(await ack(p.socket, 'table:roll', { channelId: v.id, expr: '1d20' }), /Стол не найден/);

    // обычный голосовой → стол и обратно; данные стола сохраняются
    bad(await ack(p.socket, 'channel:update', { channelId: v.id, table: true }), /Недостаточно прав/);
    bad(await ack(m.socket, 'channel:update', { channelId: text.id, table: true }), /голосов/);
    bad(await ack(m.socket, 'channel:update', { channelId: v.id, table: 1 }), /стол/i);
    expect(ok(await ack(m.socket, 'channel:update', { channelId: v.id, table: true })).channel.table).toBe(true);
    const ov = ok(await ack(p.socket, 'table:open', { channelId: v.id }));
    expect(ov.state.masterId).toBe(m.user.id);
    ok(await ack(m.socket, 'table:campaign:save', { channelId: v.id, title: 'Проклятие Страда' }));
    const trv = track(p.socket, v.id);
    expect(ok(await ack(m.socket, 'channel:update', { channelId: v.id, table: false })).channel).not.toHaveProperty('table');
    await waitFor(() => trv.closed.length > 0, { message: 'table:closed после снятия флага' });
    bad(await ack(p.socket, 'table:open', { channelId: v.id }), /Стол не найден/);
    await waitFor(() => readDb()?.tables?.[v.id]?.campaign?.title === 'Проклятие Страда', { message: 'данные стола в базе' });
    ok(await ack(m.socket, 'channel:update', { channelId: v.id, table: true }));
    expect(ok(await ack(p.socket, 'table:open', { channelId: v.id })).state.campaign.title).toBe('Проклятие Страда');
    expect(ok(await ack(m.socket, 'channel:update', { channelId: v.id, name: 'Равенлофт' })).channel).toMatchObject({ name: 'Равенлофт', table: true });

    // потеря права VIEW_CHANNEL: игрок отписан, больше ничего не получает
    ok(await ack(m.socket, 'channel:update', { channelId: t.id, overwrites: { [sid]: { allow: 0, deny: 1 << 7 } } }));
    await waitFor(() => tr.closed.length > 0, { message: 'table:closed после запрета просмотра' });
    const before = tr.states.length + tr.rolls.length;
    ok(await ack(m.socket, 'table:open', { channelId: t.id }));
    ok(await ack(m.socket, 'table:campaign:save', { channelId: t.id, title: 'Тайная кампания' }));
    ok(await ack(m.socket, 'table:roll', { channelId: t.id, expr: '1d6' }));
    await sleep(300);
    expect(tr.states.length + tr.rolls.length).toBe(before);
    expect(JSON.stringify(tr.raw)).not.toContain('Тайная кампания');
    bad(await ack(p.socket, 'table:open', { channelId: t.id }), /Стол не найден|Нет доступа/);
    bad(await ack(p.socket, 'table:roll', { channelId: t.id, expr: '1d6' }), /Стол не найден|Нет доступа/);

    // удаление канала удаляет стол
    const trm = track(m.socket, t.id);
    ok(await ack(m.socket, 'channel:delete', { channelId: t.id }));
    await waitFor(() => trm.closed.length > 0, { message: 'table:closed после удаления' });
    bad(await ack(m.socket, 'table:open', { channelId: t.id }), /Стол не найден/);
    await waitFor(() => { const d = readDb(); return d && !d.tables?.[t.id] && d.tables?.[v.id]; }, { message: 'стол удалён из базы' });
  });
});
