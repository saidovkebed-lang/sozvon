// «Стол» → «Игра»: кубики (d4…d100, преимущество/помеха, своё выражение /r 2d6+3, скрытый бросок мастера)
// и журнал бросков. Бросает сервер (table:roll), здесь только показываем результат и разбор.
import { h, icon, fmtClock } from '../util.js';
import { toastError } from '../ui/toasts.js';
import { userName, heroById, myHeroes, isMaster, plural } from './common.js';

const DICE = [4, 6, 8, 10, 12, 20, 100];
const MODES = [['', 'Обычный'], ['adv', 'Преимущество'], ['dis', 'Помеха']];
const LOG_MAX = 30;
const MODE_TEXT = { adv: 'с преимуществом', dis: 'с помехой' };

/** '/r 2d6+3' → '2d6+3' (можно и без /r) */
export function cleanExpr(text) {
  return String(text || '').trim().replace(/^\/(r|roll|к|бросок)\b\s*/i, '').trim();
}
const hasD20 = (expr) => /(^|[^0-9])(\d*)[dDкКдД]20(?!\d)/.test(expr);

/** Кубики броска: [{sides, v, drop?, neg?}] → элементы-«кости» (neg — вычитается: 1d20−1d4) */
function diceChips(roll, { big = false } = {}) {
  const single20 = (roll.dice || []).filter((d) => d.sides === 20 && !d.drop).length === 1;
  return (roll.dice || []).map((d) => {
    let cls = 'tdie' + (big ? ' tdie--big' : '');
    if (d.drop) cls += ' is-drop';
    else if (single20 && d.sides === 20 && d.v === 20) cls += ' is-crit';
    else if (single20 && d.sides === 20 && d.v === 1) cls += ' is-fail';
    const label = `d${d.sides}: ${d.neg ? '−' : ''}${d.v}${d.drop ? ' (отброшен)' : ''}`;
    return h(d.drop ? 's' : 'span', { class: cls, title: label, 'aria-label': label, dataset: { sides: String(d.sides) } }, `${d.neg ? '−' : ''}${d.v}`);
  });
}

function modText(m) {
  const n = Number(m) || 0;
  if (!n) return null;
  return n > 0 ? `+${n}` : `−${Math.abs(n)}`;
}

/** Кто бросил: «Аня · Лира» */
function whoText(st, roll) {
  const hero = roll.heroId ? heroById(st, roll.heroId) : null;
  return [userName(roll.by), hero?.name].filter(Boolean).join(' · ');
}

/** Что бросили: «Скрытность · d20+8 с преимуществом» */
function whatText(roll) {
  const parts = [];
  if (roll.label && roll.label !== roll.expr) parts.push(roll.label);
  if (roll.expr) parts.push(roll.expr + (MODE_TEXT[roll.mode] ? ` ${MODE_TEXT[roll.mode]}` : ''));
  return parts.join(' · ');
}

const isHiddenForMe = (roll) => roll.hidden && !Array.isArray(roll.dice);

/* ---------------------------------------------------------------- кубики -- */
export function createDice(ctx) {
  let st = ctx.state;
  let mode = '';
  let busy = false;
  const hidden = h('input', { type: 'checkbox', id: 'tdice-hidden', class: 'tdice__hidden-box' });
  const hiddenWrap = h('label', { class: 'tdice__hidden', for: 'tdice-hidden', title: 'Результат увидит только мастер' }, hidden, icon('i-eye-off', 'icon--sm'), 'Скрыто');
  const heroSel = h('select', { class: 'input tdice__hero', id: 'tdice-hero', 'aria-label': 'От чьего имени бросок' });
  const heroWrap = h('label', { class: 'tdice__as', hidden: true }, h('span', null, 'За'), heroSel);
  const btns = DICE.map((s) => h('button', {
    type: 'button', class: 'tdice__btn', dataset: { sides: String(s) },
    'aria-label': `Бросить d${s}`, title: `Бросить d${s}`,
  }, `d${s}`));
  const modeBtns = MODES.map(([v, t]) => h('button', {
    type: 'button', class: 'tdice__mode' + (v === mode ? ' is-on' : ''), role: 'radio', 'aria-checked': String(v === mode),
    dataset: { mode: v }, title: v ? `${t}: d20 бросается дважды, ${v === 'adv' ? 'берётся больший' : 'берётся меньший'}` : 'Обычный бросок d20',
  }, t));
  const modeBox = h('div', { class: 'tdice__modes', role: 'radiogroup', 'aria-label': 'Как бросать d20' }, modeBtns);
  const input = h('input', {
    class: 'input tdice__input', id: 'tdice-expr', type: 'text', autocomplete: 'off', spellcheck: 'false',
    maxlength: '64', placeholder: '/r 2d6+3', 'aria-describedby': 'tdice-help',
  });
  const form = h('form', { class: 'tdice__form', autocomplete: 'off' },
    h('label', { class: 'tdice__label', for: 'tdice-expr' }, 'Свой бросок'),
    input,
    h('button', { type: 'submit', class: 'btn btn--primary btn--sm tdice__go' }, 'Бросить'));
  const help = h('p', { class: 'tdice__help', id: 'tdice-help' }, 'Например: 2d6+3, d20+5, 4d6kh3');
  const result = h('div', { class: 'tdice__result', id: 'tdice-result', 'aria-live': 'polite', hidden: true });
  const el = h('section', { class: 'tcard tdice', 'aria-labelledby': 'tdice-title' },
    h('div', { class: 'tcard__head' }, h('h3', { class: 'tcard__title', id: 'tdice-title' }, 'Кубики'), hiddenWrap),
    h('div', { class: 'tdice__grid' }, btns),
    modeBox, heroWrap, form, help, result);

  const setMode = (v) => {
    mode = v;
    for (const b of modeBtns) { const on = b.dataset.mode === v; b.classList.toggle('is-on', on); b.setAttribute('aria-checked', String(on)); }
  };
  modeBox.addEventListener('click', (e) => { const b = e.target.closest('[data-mode]'); if (b) setMode(b.dataset.mode); });
  modeBox.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const i = MODES.findIndex(([v]) => v === mode);
    const j = (i + (e.key === 'ArrowRight' ? 1 : MODES.length - 1)) % MODES.length;
    setMode(MODES[j][0]);
    modeBtns[j].focus();
  });

  async function roll(expr, label) {
    if (busy) return;
    const payload = { expr, label };
    if (mode && hasD20(expr)) payload.mode = mode;
    if (isMaster(st) && hidden.checked) payload.hidden = true;
    const heroId = heroSel.value;
    if (heroId && heroById(st, heroId)) payload.heroId = heroId;
    busy = true;
    el.classList.add('is-busy');
    try {
      const res = await ctx.cmd('table:roll', payload);
      // свой скрытый бросок: table:roll может прийти раньше/позже — показать сразу из ответа
      if (res?.roll) self.onRoll(res.roll, st);
      return true;
    } catch (e) {
      toastError(e);
      return false;
    } finally {
      busy = false;
      el.classList.remove('is-busy');
    }
  }

  for (const b of btns) {
    b.addEventListener('click', () => {
      const s = Number(b.dataset.sides);
      roll(`1d${s}`, `d${s}`);
    });
  }
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const expr = cleanExpr(input.value);
    if (!expr) { input.focus(); return; }
    if (await roll(expr, expr)) input.value = '';
  });

  let shownId = null;
  const self = {
    el,
    update(next) {
      st = next || st;
      hiddenWrap.hidden = !isMaster(st);
      // за кого бросать: свои герои (у мастера — все), по умолчанию — первый свой
      const list = isMaster(st) ? (st?.heroes || []) : myHeroes(st);
      const prev = heroSel.value;
      const opts = [];
      if (isMaster(st)) opts.push(h('option', { value: '' }, 'Мастер'));
      for (const x of list) opts.push(h('option', { value: x.id }, x.name || 'Герой'));
      heroSel.replaceChildren(...opts);
      if (prev && list.some((x) => x.id === prev)) heroSel.value = prev;
      else if (!isMaster(st) && list.length) heroSel.value = list[0].id;
      heroWrap.hidden = isMaster(st) ? !list.length : list.length < 2;
    },
    /** Новый бросок (table:roll или ответ на свой): показать с разбором и лёгкой анимацией */
    onRoll(r, cur = st) {
      if (!r || r.id === shownId) return;
      shownId = r.id;
      result.hidden = false;
      result.classList.remove('is-rolling');
      if (isHiddenForMe(r)) {
        result.replaceChildren(
          h('div', { class: 'tdice__who' }, 'Мастер бросил скрыто'),
          h('div', { class: 'tdice__line' }, h('span', { class: 'tdie tdie--big is-hidden' }, '?')));
      } else {
        const crit = r.crit === 'success' ? h('span', { class: 'ttag ttag--crit' }, 'Крит!') : r.crit === 'fail' ? h('span', { class: 'ttag ttag--fail' }, 'Провал') : null;
        result.replaceChildren(
          h('div', { class: 'tdice__who' }, whoText(cur, r), r.hidden ? h('span', { class: 'ttag' }, 'скрыто') : null),
          h('div', { class: 'tdice__what' }, whatText(r)),
          h('div', { class: 'tdice__line' }, diceChips(r, { big: true }),
            modText(r.mod) ? h('span', { class: 'tdice__mod' }, modText(r.mod)) : null,
            h('span', { class: 'tdice__eq', 'aria-hidden': 'true' }, '='),
            h('span', { class: 'tdice__total' + (r.crit ? ` is-${r.crit}` : ''), dataset: { total: String(r.total) } }, String(r.total)),
            crit));
      }
      void result.offsetWidth; // перезапуск анимации
      result.classList.add('is-rolling');
    },
    destroy() {},
  };
  return self;
}

/* ---------------------------------------------------------------- журнал -- */
export function createLog(ctx) {
  let st = ctx.state;
  let fresh = null; // id броска, только что пришедшего (подсветить)
  const list = h('ol', { class: 'tlog__list', id: 'tlog-list', 'aria-label': 'Последние броски' });
  const count = h('span', { class: 'tcard__meta' });
  const el = h('section', { class: 'tcard tlog', 'aria-labelledby': 'tlog-title' },
    h('div', { class: 'tcard__head' }, h('h3', { class: 'tcard__title', id: 'tlog-title' }, 'Броски'), count),
    list);

  const row = (r) => {
    const when = r.at ? fmtClock(r.at) : '';
    if (isHiddenForMe(r)) {
      return h('li', { class: 'tlog__row is-hidden' + (r.id === fresh ? ' is-new' : ''), dataset: { rollId: r.id } },
        h('div', { class: 'tlog__text' },
          h('span', { class: 'tlog__who' }, 'Мастер бросил скрыто'),
          h('span', { class: 'tlog__what' }, [r.label && r.label !== 'Скрытый бросок' ? r.label : 'видит только мастер', when].filter(Boolean).join(' · '))),
        h('span', { class: 'tlog__total is-hidden', 'aria-label': 'Результат скрыт' }, '?'));
    }
    const detail = h('span', { class: 'tlog__dice' }, diceChips(r), modText(r.mod) ? h('span', { class: 'tlog__mod' }, modText(r.mod)) : null);
    return h('li', { class: 'tlog__row' + (r.id === fresh ? ' is-new' : '') + (r.crit ? ` is-${r.crit}` : ''), dataset: { rollId: r.id }, title: when },
      h('div', { class: 'tlog__text' },
        h('span', { class: 'tlog__who' }, whoText(st, r), r.hidden ? h('span', { class: 'ttag' }, 'скрыто') : null),
        h('span', { class: 'tlog__what' }, whatText(r)),
        detail),
      h('span', { class: 'tlog__total' + (r.crit ? ` is-${r.crit}` : ''), title: r.crit === 'success' ? 'Критический успех' : r.crit === 'fail' ? 'Критический провал' : null },
        String(r.total ?? '')));
  };

  const paint = () => {
    const rolls = [...(st?.rolls || [])].sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, LOG_MAX);
    list.replaceChildren(...(rolls.length ? rolls.map(row) : [h('li', { class: 'tlog__empty' }, 'Бросков пока не было. Нажми на кубик!')]));
    const n = (st?.rolls || []).length;
    count.textContent = n ? `${n} ${plural(n, ['бросок', 'броска', 'бросков'])}` : '';
  };

  return {
    el,
    update(next) { st = next || st; paint(); },
    onRoll(r) { fresh = r?.id || null; },
  };
}
