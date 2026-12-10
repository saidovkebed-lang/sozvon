// «Стол» → «Игра»: очерёдность ходов. Мастер начинает бой (с выбранными противниками), листает ходы,
// заканчивает бой; игрок бросает инициативу своему герою и заканчивает свой ход.
// Здоровье противников игрокам не приходит — у них «цел / ранен / тяжело ранен / повержен» (wound).
import { h, icon } from '../util.js';
import { toastError } from '../ui/toasts.js';
import { resolveRef, isMine, isMaster, userName, hpLevel, woundLabel, conditionChips, currentTurnRef } from './common.js';

export function createInitiative(ctx) {
  let st = ctx.state;
  let picking = false;        // мастер выбирает противников для боя
  let picked = new Set();
  const title = h('h3', { class: 'tcard__title', id: 'tinit-title' }, 'Очерёдность ходов');
  const round = h('span', { class: 'tcard__meta', id: 'tinit-round' });
  const list = h('ol', { class: 'tinit__list', id: 'tinit-list', 'aria-labelledby': 'tinit-title' });
  const actions = h('div', { class: 'tinit__actions' });
  const el = h('section', { class: 'tcard tinit', 'aria-labelledby': 'tinit-title' },
    h('div', { class: 'tcard__head' }, title, round), list, actions);

  const run = async (btn, name, payload) => {
    if (btn) btn.disabled = true;
    try { await ctx.cmd(name, payload); return true; } catch (e) { toastError(e); return false; } finally { if (btn) btn.disabled = false; }
  };

  const btn = (text, cls, onclick, extra = {}) => {
    const b = h('button', { type: 'button', class: `btn btn--sm ${cls}`, ...extra }, text);
    b.addEventListener('click', () => onclick(b));
    return b;
  };

  function row(entry, i, curRef) {
    const r = resolveRef(st, entry.key);
    const item = r.item;
    const isCur = entry.key === curRef;
    const name = item?.name || entry.name || (r.kind === 'enemy' ? 'Противник' : 'Герой');
    let sub = '';
    let badge = null;
    if (r.kind === 'hero') {
      sub = userName(item?.ownerId);
      if (item) badge = h('span', { class: 'tinit__hp' }, `${item.hp ?? 0}/${item.hpMax ?? 0}`);
    } else if (isMaster(st) && item && item.hpMax != null) {
      sub = 'противник';
      const lv = hpLevel(item.hp, item.hpMax).level;
      badge = h('span', { class: `tinit__hp tinit__hp--${lv}` }, `${item.hp ?? 0}/${item.hpMax}`);
    } else {
      sub = 'противник';
      const w = item?.wound || entry.wound;
      if (w) badge = h('span', { class: `tinit__wound tinit__wound--${w}` }, woundLabel(w));
    }
    const mine = r.kind === 'hero' && isMine(item);
    const canRoll = entry.init == null && (isMaster(st) || mine);
    const cells = [
      h('span', { class: 'tinit__val', title: 'Инициатива' }, entry.init == null ? '—' : String(entry.init)),
      h('span', { class: 'tinit__who' },
        h('span', { class: 'tinit__name' }, name),
        h('span', { class: 'tinit__sub' }, sub),
        conditionChips(item?.conditions)),
    ];
    if (canRoll) {
      cells.push(btn('Бросить', 'btn--primary tinit__roll', (b) => run(b, 'table:combat:init', { ref: entry.key }), {
        'aria-label': `Бросить инициативу: ${name}`, title: 'Бросить инициативу (d20 + ЛОВ)',
      }));
    } else {
      if (isCur) cells.push(h('span', { class: 'tinit__now' }, 'ходит'));
      if (badge) cells.push(badge);
    }
    if (isMaster(st)) {
      cells.push(h('button', {
        type: 'button', class: 'icon-btn tinit__remove', 'aria-label': `Убрать из боя: ${name}`, title: 'Убрать из боя',
        onclick: (e) => run(e.currentTarget, 'table:combat:remove', { ref: entry.key }),
      }, icon('i-close', 'icon--sm')));
    }
    return h('li', {
      class: 'tinit__row' + (isCur ? ' is-current' : '') + (mine ? ' is-mine' : '') + (r.kind === 'enemy' ? ' is-enemy' : ''),
      dataset: { ref: entry.key }, 'aria-current': isCur ? 'true' : null,
    }, cells);
  }

  function picker() {
    const enemies = st?.enemies || [];
    const box = h('div', { class: 'tinit__pick', id: 'tinit-pick' },
      h('p', { class: 'tinit__hint' }, enemies.length ? 'Кто из противников вступает в бой? Герои — все.' : 'Противников нет — добавьте их в Мастерской. Бой можно начать и с одними героями.'),
      enemies.length ? h('div', { class: 'tinit__enemies' }, enemies.map((en) => {
        const cb = h('input', { type: 'checkbox', value: en.id, checked: picked.has(en.id) });
        cb.addEventListener('change', () => { if (cb.checked) picked.add(en.id); else picked.delete(en.id); });
        return h('label', { class: 'check tinit__enemy' }, cb, h('span', null, en.name || 'Противник', en.pos ? '' : ' (не на карте)'));
      })) : null);
    return box;
  }

  function paint() {
    const c = st?.combat;
    const active = !!c?.active;
    const curRef = currentTurnRef(st);
    round.textContent = active ? `раунд ${c.round || 1}` : '';
    const order = active ? (c.order || []) : [];
    if (active) list.replaceChildren(...order.map((e, i) => row(e, i, curRef)));
    else list.replaceChildren(h('li', { class: 'tinit__empty' }, isMaster(st) ? 'Боя нет. Начните бой — герои бросят инициативу.' : 'Боя нет. Когда мастер начнёт бой, здесь появится очерёдность.'));
    if (picking && (!isMaster(st) || active)) picking = false;
    const nodes = [];
    if (isMaster(st)) {
      if (!active) {
        if (picking) {
          nodes.push(picker(),
            h('div', { class: 'tinit__row-btns' },
              btn('Отмена', 'btn--ghost', () => { picking = false; paint(); }),
              btn('Начать бой', 'btn--primary', async (b) => {
                if (await run(b, 'table:combat:start', { enemyIds: [...picked] })) { picking = false; paint(); }
              }, { id: 'tinit-start-go' })));
        } else {
          nodes.push(btn('Начать бой', 'btn--primary btn--block', () => {
            picking = true;
            picked = new Set((st?.enemies || []).filter((en) => en.pos).map((en) => en.id));
            paint();
          }, { id: 'tinit-start' }));
        }
      } else {
        nodes.push(btn('Следующий ход', 'btn--primary btn--block', (b) => run(b, 'table:combat:next', {}), { id: 'tinit-next' }),
          h('div', { class: 'tinit__row-btns' },
            btn('Назад', 'btn--ghost', (b) => run(b, 'table:combat:prev', {}), { id: 'tinit-prev', title: 'Вернуть прошлый ход' }),
            btn('Закончить бой', 'btn--ghost tinit__end', (b) => run(b, 'table:combat:end', {}), { id: 'tinit-end' })));
      }
    } else if (active) {
      const r = resolveRef(st, curRef);
      if (r.kind === 'hero' && isMine(r.item)) {
        nodes.push(btn('Закончить ход', 'btn--primary btn--block', (b) => run(b, 'table:combat:next', {}), { id: 'tinit-done' }));
      }
    }
    actions.replaceChildren(...nodes);
    actions.hidden = !nodes.length;
  }

  return {
    el,
    update(next) { st = next || st; paint(); },
  };
}
