// Кубики «Стола» (server/table.js): разбор выражения и бросок. Чистые функции — генератор подставляется в тестах.
//
// Выражение: слагаемые через + и -: NdM (N 1..50, M 2..1000; d% = d100), NdMkhK / NdMklK (оставить K лучших /
// худших), целые числа до 10000. Всего кубиков ≤ 100, длина ≤ 60 символов, пробелы не важны, русские к/д = d.
// Режим 'adv'|'dis' — только если в выражении ровно один d20 (без kh/kl): бросаются два, один отбрасывается.
// Крит — если остался ровно один d20: 20 → 'success', 1 → 'fail'.
import crypto from 'node:crypto';

export const EXPR_MAX = 60;
export const DICE_MAX = 100;
const N_MAX = 50;
const SIDES_MIN = 2;
const SIDES_MAX = 1000;
const NUM_MAX = 10000;
export const MODES = ['adv', 'dis'];

export class DiceError extends Error {}
const fail = (msg) => { throw new DiceError(msg); };

const TERM_DICE = /^(\d{1,3})?d(\d{1,4}|%)(?:(kh|kl)(\d{1,3}))?$/;
const TERM_NUM = /^\d{1,5}$/;

/** Разобрать выражение → {expr (нормализованное), count (кубиков), terms} или DiceError */
export function parseDice(raw) {
  if (typeof raw !== 'string' || !raw.trim()) fail('Введите выражение кубиков, например 2d6+3');
  const src = raw.trim();
  if (src.length > EXPR_MAX) fail(`Выражение слишком длинное (максимум ${EXPR_MAX} символов)`);
  let s = src.toLowerCase().replace(/\s+/g, '').replace(/[кд]/g, 'd');
  if (s[0] !== '+' && s[0] !== '-') s = '+' + s;
  const parts = s.match(/[+-][^+-]+/g) || [];
  if (parts.join('') !== s) fail('Непонятное выражение — пример: 2d6+3');
  const terms = [];
  let count = 0;
  for (const part of parts) {
    const sign = part[0] === '-' ? -1 : 1;
    const body = part.slice(1);
    let m;
    if ((m = body.match(TERM_DICE))) {
      const n = m[1] === undefined ? 1 : Number(m[1]);
      const sides = m[2] === '%' ? 100 : Number(m[2]);
      if (n < 1 || n > N_MAX) fail(`Кубиков в слагаемом — от 1 до ${N_MAX}`);
      if (sides < SIDES_MIN || sides > SIDES_MAX) fail(`Граней у кубика — от ${SIDES_MIN} до ${SIDES_MAX}`);
      let keep = null;
      if (m[3]) {
        const k = Number(m[4]);
        if (k < 1 || k > n) fail('khK/klK: K — от 1 до числа кубиков');
        keep = { hi: m[3] === 'kh', k };
      }
      count += n;
      terms.push({ sign, n, sides, keep });
    } else if (TERM_NUM.test(body)) {
      const value = Number(body);
      if (value > NUM_MAX) fail(`Число в выражении — не больше ${NUM_MAX}`);
      terms.push({ sign, value });
    } else {
      fail(`Непонятное слагаемое «${body.slice(0, 20)}» — можно NdM, d%, NdMkhK, NdMklK и числа`);
    }
  }
  if (count > DICE_MAX) fail(`Не больше ${DICE_MAX} кубиков за бросок`);
  if (!count) fail('В выражении нет кубиков');
  const expr = terms.map((t, i) => {
    const body = t.value !== undefined ? String(t.value) : `${t.n}d${t.sides}${t.keep ? (t.keep.hi ? 'kh' : 'kl') + t.keep.k : ''}`;
    return (t.sign < 0 ? '-' : i ? '+' : '') + body;
  }).join('');
  return { expr, count, terms };
}

const cryptoRng = (sides) => crypto.randomInt(1, sides + 1);

/**
 * Бросить разобранное выражение → {expr, mode, dice: [{sides, v, drop?, neg?}], mod, total, crit}.
 * mode применяется только к единственному d20 без kh/kl (иначе — null).
 */
export function rollDice(parsed, { mode = null, rng = cryptoRng } = {}) {
  const { terms, expr } = parsed;
  const d20 = terms.filter((t) => t.sides === 20);
  const single = d20.length === 1 && d20[0].n === 1 && !d20[0].keep;
  const useMode = MODES.includes(mode) && single ? mode : null;
  const dice = [];
  let total = 0;
  let mod = 0;
  for (const t of terms) {
    if (t.value !== undefined) { mod += t.sign * t.value; continue; }
    let { n, keep } = t;
    if (useMode && t.sides === 20) { n = 2; keep = { hi: useMode === 'adv', k: 1 }; }
    const vals = Array.from({ length: n }, () => rng(t.sides));
    const kept = new Set(vals.map((_, i) => i));
    if (keep) {
      // при равенстве оставляем выпавший раньше
      const order = vals.map((v, i) => i).sort((a, b) => (keep.hi ? vals[b] - vals[a] : vals[a] - vals[b]) || a - b);
      kept.clear();
      for (const i of order.slice(0, keep.k)) kept.add(i);
    }
    vals.forEach((v, i) => {
      const d = { sides: t.sides, v };
      if (!kept.has(i)) d.drop = true;
      else total += t.sign * v;
      if (t.sign < 0) d.neg = true;
      dice.push(d);
    });
  }
  total += mod;
  const left20 = dice.filter((d) => d.sides === 20 && !d.drop);
  const crit = left20.length === 1 ? (left20[0].v === 20 ? 'success' : left20[0].v === 1 ? 'fail' : null) : null;
  return { expr, mode: useMode, dice, mod, total, crit };
}
