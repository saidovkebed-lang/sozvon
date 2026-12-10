// «Стол» → вкладка «Игра»: карта (map.js), очерёдность ходов (initiative.js), кубики и журнал (dice.js),
// внизу — плитки героев игроков с полоской здоровья и подсветкой говорящего.
import { h } from '../util.js';
import { subscribe } from '../state.js';
import { onRoll } from './store.js';
import { createMap } from './map.js';
import { createInitiative } from './initiative.js';
import { createDice, createLog } from './dice.js';
import { userName, isSpeaking, hpLevel, tokenFace, isMine } from './common.js';
import { CONDITION_BY_KEY } from './rules.js';

let speakingSubscribed = false;
const live = new Set(); // смонтированные вкладки «Игра» (для подсветки говорящего)

export function mount(container, ctx) {
  let st = ctx.state;
  const map = createMap(ctx);
  const init = createInitiative(ctx);
  const dice = createDice(ctx);
  const log = createLog(ctx);
  const party = h('section', { class: 'tgame__party', 'aria-label': 'Герои за столом' });
  const root = h('div', { class: 'tgame' },
    h('div', { class: 'tgame__map' }, map.el),
    h('aside', { class: 'tgame__side', 'aria-label': 'Ход боя и кубики' }, init.el, dice.el, log.el),
    party);
  container.replaceChildren(root);

  const paintParty = () => {
    const heroes = st?.heroes || [];
    const tiles = heroes.map((hero) => {
      const { pct, level } = hpLevel(hero.hp, hero.hpMax);
      const speaking = isSpeaking(ctx.channelId, hero.ownerId);
      const conds = (hero.conditions || []).map((k) => CONDITION_BY_KEY[k]?.name).filter(Boolean);
      const hpText = `${hero.hp ?? 0} / ${hero.hpMax ?? 0}${hero.tempHp ? ` +${hero.tempHp}` : ''} хитов · КД ${hero.ac ?? '—'}`;
      return h('button', {
        type: 'button', class: 'tparty' + (speaking ? ' is-speaking' : '') + (isMine(hero) ? ' is-mine' : ''),
        dataset: { heroId: hero.id, userId: hero.ownerId || '' },
        'aria-label': `${hero.name}, ${userName(hero.ownerId)}: ${hero.hp ?? 0} из ${hero.hpMax ?? 0} хитов. Открыть лист героя`,
        onclick: () => ctx.openTab('heroes', { heroId: hero.id }),
      },
      h('span', { class: 'tparty__top' }, tokenFace(hero, 'tface tparty__face'),
        h('span', { class: 'tparty__who' },
          h('span', { class: 'tparty__name' }, hero.name || 'Герой'),
          h('span', { class: 'tparty__player' }, userName(hero.ownerId), h('span', { class: 'tparty__talk' }, ' · говорит')))),
      h('span', { class: 'tbar', 'aria-hidden': 'true' }, h('span', { class: `tbar__fill tbar__fill--${level}`, style: { width: `${Math.round(pct * 100)}%` } })),
      h('span', { class: 'tparty__hp' + (conds.length || level === 'danger' ? ' is-bad' : '') }, hpText, conds.length ? ` · ${conds.join(', ')}` : ''));
    });
    const masterId = st?.masterId;
    const masterTile = masterId ? h('div', {
      class: 'tparty tparty--master' + (isSpeaking(ctx.channelId, masterId) ? ' is-speaking' : ''), dataset: { userId: masterId },
    }, h('span', { class: 'tparty__top' },
      h('span', { class: 'tface tface--master', 'aria-hidden': 'true' }, Array.from(userName(masterId))[0]?.toUpperCase() || 'М'),
      h('span', { class: 'tparty__who' }, h('span', { class: 'tparty__name' }, 'Мастер'), h('span', { class: 'tparty__player' }, userName(masterId), h('span', { class: 'tparty__talk' }, ' · говорит')))),
    h('span', { class: 'tparty__hp' }, 'Ведёт игру, видит всё')) : null;
    const empty = heroes.length ? null : h('div', { class: 'tparty tparty--empty' },
      h('span', null, 'Героев пока нет.'),
      h('button', { type: 'button', class: 'btn btn--sm btn--primary', onclick: () => ctx.openTab('heroes', { create: true }) }, 'Создать героя'));
    party.replaceChildren(...[...tiles, empty, masterTile].filter(Boolean));
  };

  const self = {
    speaking() {
      for (const t of party.querySelectorAll('.tparty[data-user-id]')) t.classList.toggle('is-speaking', isSpeaking(ctx.channelId, t.dataset.userId));
    },
  };
  live.add(self);
  if (!speakingSubscribed) {
    speakingSubscribed = true;
    subscribe(['speaking', 'voice'], () => { for (const g of live) g.speaking(); });
  }

  const offRoll = onRoll(ctx.channelId, (roll) => { dice.onRoll(roll, st); log.onRoll(roll); });

  const update = (next) => {
    st = next || st;
    map.update(st);
    init.update(st);
    dice.update(st);
    log.update(st);
    paintParty();
  };
  update(st);

  return {
    update: (next) => update(next),
    destroy() {
      offRoll();
      live.delete(self);
      map.destroy();
      dice.destroy?.();
      init.destroy?.();
      container.replaceChildren();
    },
  };
}
