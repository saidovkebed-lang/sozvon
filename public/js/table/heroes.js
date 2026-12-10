// «Стол»: вкладка «Герои» (макет Hero). Лист героя — клик по характеристике, спасброску, навыку или атаке
// бросает кубики на сервере (table:roll); хиты, состояния, редактирование (table:hero:*). Список героев группы,
// свои — сверху. Нет своего героя — сразу мастер создания (wizard.js).
import { h, icon } from '../util.js';
import { can } from '../perms.js';
import {
  STATS, STAT_SHORT, SKILLS, CONDITIONS, CONDITION_BY_KEY, mod, fmtMod, heroProf, skillBonus, saveBonus, initBonus,
} from './rules.js';
import { CLASSES, RACES, HERO_COLORS } from './classes.js';
import { onRoll } from './store.js';
import { createWizard } from './wizard.js';
import {
  uid, field, input, textarea, select, num, clamp, hpBar, portrait, userName, myId, serverOf, pickImage, uploadImage,
  rollDetails, critText, d20, lastRoll, keepFocus, card, empty, localId,
} from './page-kit.js';
import { toastError, toastOk } from '../ui/toasts.js';
import { confirmDialog } from '../ui/modals.js';

const MODES = [[null, 'Обычный'], ['adv', 'Преимущество'], ['dis', 'Помеха']];
const MAX_OWN = 3;

/** Навык с учётом эксперта (×2 мастерства) — общий расчёт из rules.js */
const skillTotal = skillBonus;

/** «Эльф · плут 4 уровня · игрок Аня» */
function heroLine(hero, { player = true } = {}) {
  const parts = [];
  if (hero.race) parts.push(hero.race);
  const cls = hero.cls ? hero.cls.toLowerCase() : 'герой';
  parts.push(`${cls} ${hero.level || 1} уровня`);
  if (player && hero.ownerId) parts.push(`игрок ${userName(hero.ownerId)}`);
  return parts.join(' · ');
}

/** Текст «Название. Описание» → абзацы с жирным заголовком */
function richLines(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.map((l) => {
    const m = l.match(/^(.{2,60}?)([.:])\s+(.+)$/);
    if (!m) return h('p', { class: 'tp-feature' }, l);
    return h('p', { class: 'tp-feature' }, h('b', null, m[1]), m[2] === ':' ? ': ' : '. ', m[3]);
  });
}

export function mount(container, ctx) {
  const v = {
    state: ctx.state || {},
    mode: 'sheet',          // 'sheet' | 'edit' | 'wizard'
    heroId: null,
    wizardDismissed: false,
    rollMode: null,         // преимущество/помеха — на один бросок d20
    hpAmount: '',
    recent: null,           // последний бросок по ответу сервера / table:roll
    pending: null,          // только что созданный герой, пока не пришло состояние
    draft: null,            // правка: копия героя
    draftDirty: false,
    sig: '',
    busy: false,
  };
  let wizard = null;
  const root = h('div', { class: 'tp-page tp-heroes' });
  container.append(root);

  const heroes = () => (Array.isArray(v.state.heroes) ? v.state.heroes : []);
  const me = () => v.state.me || {};
  const isMaster = () => !!me().isMaster;
  const mine = () => heroes().filter((x) => x.ownerId === myId());
  const canEdit = (hero) => !!hero && (hero.ownerId === myId() || isMaster());
  const canCreate = () => mine().length < MAX_OWN; // и у мастера: сервер считает созданных им героев его собственными
  const findHero = (id) => heroes().find((x) => x.id === id) || (v.pending?.id === id ? v.pending : null);
  const current = () => (v.heroId ? findHero(v.heroId) : null);

  /** Какой герой открыт и что показывать */
  function choose() {
    if (v.pending && heroes().some((x) => x.id === v.pending.id)) v.pending = null;
    if (v.mode === 'wizard') return;
    if (v.heroId && !findHero(v.heroId)) {
      if (v.mode === 'edit') toastError(new Error('Героя удалили'));
      v.heroId = null;
      v.mode = 'sheet';
    }
    if (!v.heroId) {
      const own = mine();
      if (own.length) v.heroId = own[0].id;
      else if (!isMaster() && !v.wizardDismissed && canCreate()) { startWizard(); return; }
      else if (isMaster() && heroes().length) v.heroId = heroes()[0].id;
    }
  }

  function startWizard() {
    v.mode = 'wizard';
    wizard?.destroy();
    wizard = createWizard({
      campaign: v.state.campaign?.title || '',
      onCreate: async (hero) => {
        const res = await ctx.cmd('table:hero:save', { hero });
        const created = res?.hero || null;
        wizard?.destroy(); wizard = null;
        v.mode = 'sheet';
        if (created) { v.pending = created; v.heroId = created.id; }
        toastOk(`${created?.name || hero.name} готов к приключениям!`);
        render(true);
      },
      onCancel: () => {
        wizard?.destroy(); wizard = null;
        v.wizardDismissed = true;
        v.mode = 'sheet';
        render(true);
      },
    });
  }

  /* ---------- броски ---------- */
  async function roll({ expr, label, d20roll = false, hero = current() }) {
    if (!hero || !canEdit(hero)) return;
    const payload = { expr, label, heroId: hero.id };
    if (d20roll && v.rollMode) payload.mode = v.rollMode;
    try {
      const res = await ctx.cmd('table:roll', payload);
      if (res?.roll) { v.recent = res.roll; renderRollBar(); }
      if (d20roll && v.rollMode) { v.rollMode = null; renderRollBar(); }
    } catch (e) { toastError(e); }
  }

  async function rollInit(hero) {
    const ref = `hero:${hero.id}`;
    const c = v.state.combat;
    if (c?.active && (c.order || []).some((o) => o.key === ref)) {
      try { await ctx.cmd('table:combat:init', { ref }); toastOk('Инициатива брошена — вы в очереди ходов'); } catch (e) { toastError(e); }
      return;
    }
    roll({ expr: d20(initBonus(hero)), label: 'Инициатива', d20roll: true, hero });
  }

  async function changeHp(hero, sign) {
    const n = clamp(num(v.hpAmount, 1) || 1, 1, 999);
    try {
      await ctx.cmd('table:hero:hp', { heroId: hero.id, delta: sign * n });
      v.hpAmount = '';
    } catch (e) { toastError(e); }
  }

  async function toggleCondition(hero, key, on) {
    try { await ctx.cmd('table:condition', { ref: `hero:${hero.id}`, condition: key, on }); } catch (e) { toastError(e); }
  }

  /* ---------- лист героя ---------- */
  function rollBtnProps(hero, extra = {}) {
    const ok = canEdit(hero);
    return {
      type: 'button', disabled: !ok,
      title: ok ? null : 'Бросать может игрок этого героя или мастер',
      ...extra,
    };
  }

  function headerCard(hero) {
    const edit = canEdit(hero);
    const hpMax = Math.max(1, hero.hpMax || 1);
    const amount = input({
      type: 'number', min: 1, max: 999, inputmode: 'numeric', value: v.hpAmount, placeholder: '1',
      class: 'input tp-hp__amount', 'aria-label': 'Сколько хитов', dataset: { fk: 'hp-amount' },
      oninput: (e) => { v.hpAmount = e.target.value; },
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); changeHp(hero, -1); } },
    });
    const ini = initBonus(hero);
    return h('section', { class: 'tp-hero-head', 'aria-label': 'Герой' },
      portrait(hero, 'xl'),
      h('div', { class: 'tp-hero-head__who' },
        h('h1', { class: 'tp-hero-head__name' }, hero.name || 'Без имени'),
        h('span', { class: 'tp-muted' }, heroLine(hero)),
        edit ? h('div', { class: 'tp-hero-head__actions' },
          h('button', { type: 'button', class: 'btn btn--sm', dataset: { heroEdit: hero.id, fk: 'edit' }, onclick: () => startEdit(hero) }, icon('i-pencil', 'icon--sm'), 'Изменить'),
        ) : null),
      h('div', { class: 'tp-hp' },
        h('div', { class: 'tp-hp__top' },
          h('span', { class: 'tp-hp__label' }, 'Хиты'),
          h('span', { class: 'tp-hp__now', dataset: { hp: String(hero.hp ?? 0) } }, String(hero.hp ?? 0)),
          h('span', { class: 'tp-muted' }, `/ ${hpMax}`),
          hero.tempHp ? h('span', { class: 'tp-hp__temp', title: 'Временные хиты: снимаются первыми' }, `+${hero.tempHp} врем.`) : null),
        hpBar(hero.hp ?? 0, hpMax, { label: `Хиты ${hero.name}` }),
        edit ? h('div', { class: 'tp-hp__actions' },
          amount,
          h('button', { type: 'button', class: 'tp-btn-hurt', dataset: { hpHurt: '1', fk: 'hurt' }, 'aria-label': `Урон героя ${hero.name}`, onclick: () => changeHp(hero, -1) }, 'Урон'),
          h('button', { type: 'button', class: 'tp-btn-heal', dataset: { hpHeal: '1', fk: 'heal' }, 'aria-label': `Лечение героя ${hero.name}`, onclick: () => changeHp(hero, 1) }, 'Лечение')) : null),
      h('div', { class: 'tp-hero-head__boxes' },
        h('div', { class: 'tp-box', title: 'Класс доспеха: насколько трудно по герою попасть' },
          h('span', { class: 'tp-box__value' }, String(hero.ac ?? 10)), h('span', { class: 'tp-box__label' }, 'КД')),
        h('button', rollBtnProps(hero, {
          class: 'tp-box tp-box--btn', dataset: { rollInit: '1', fk: 'init' },
          'aria-label': `Инициатива ${fmtMod(ini)}: бросить`, onclick: () => rollInit(hero),
        }), h('span', { class: 'tp-box__value' }, fmtMod(ini)), h('span', { class: 'tp-box__label' }, 'Инициатива')),
        h('div', { class: 'tp-box' }, h('span', { class: 'tp-box__value' }, String(hero.speed ?? 30)), h('span', { class: 'tp-box__label' }, 'Скорость, фт')),
        h('div', { class: 'tp-box', title: 'Бонус мастерства: добавляется к тому, чему герой обучен' },
          h('span', { class: 'tp-box__value' }, fmtMod(heroProf(hero))), h('span', { class: 'tp-box__label' }, 'Мастерство'))));
  }

  let rollBarEl = null;
  function rollBar() {
    const hero = current();
    if (!hero) return h('div');
    const fromState = lastRoll(v.state.rolls, (r) => r.heroId === hero.id);
    const r = v.recent?.heroId === hero.id && (!fromState || (v.recent.at || 0) >= (fromState.at || 0)) ? v.recent : fromState;
    const edit = canEdit(hero);
    const modes = edit ? h('div', { class: 'tp-seg', role: 'radiogroup', 'aria-label': 'Следующий бросок d20' }, MODES.map(([m, label]) => h('button', {
      type: 'button', role: 'radio', class: `tp-seg__btn${v.rollMode === m ? ' is-on' : ''}${m ? ` tp-seg__btn--${m}` : ''}`,
      'aria-checked': String(v.rollMode === m), dataset: { rollMode: m || 'normal', fk: `mode-${m || 'normal'}` },
      onclick: () => { v.rollMode = m; renderRollBar('mode-' + (m || 'normal')); },
    }, label))) : null;
    const crit = critText(r);
    return h('div', { class: `tp-rollbar${r?.crit ? ` is-${r.crit}` : ''}`, dataset: { lastRoll: r?.id || '' } },
      h('div', { class: 'tp-rollbar__main', role: 'status', 'aria-live': 'polite' },
        icon('i-d20', 'tp-rollbar__icon'),
        h('span', { class: 'tp-rollbar__text' }, r
          ? [h('b', null, r.label || 'Бросок'), ', ', rollDetails(r), crit ? h('span', { class: 'tp-rollbar__crit' }, ` · ${crit}`) : null]
          : (edit ? 'Нажмите на характеристику, навык или атаку — кубики бросятся сами.' : 'Этот герой ещё ничего не бросал.')),
        r && r.total != null ? h('span', { class: 'tp-rollbar__total', dataset: { total: String(r.total) } }, String(r.total)) : null),
      modes ? h('div', { class: 'tp-rollbar__modes' }, modes, h('span', { class: 'tp-small tp-muted' }, v.rollMode ? 'на один бросок d20' : '')) : null);
  }
  function renderRollBar(focusKey) {
    if (!rollBarEl || !rollBarEl.isConnected) return;
    const next = rollBar();
    rollBarEl.replaceWith(next);
    rollBarEl = next;
    if (focusKey) next.querySelector(`[data-fk="${CSS.escape(focusKey)}"]`)?.focus();
  }

  function statsCard(hero) {
    return card('Характеристики', { cls: 'tp-stats-card' },
      h('p', { class: 'tp-small tp-muted' }, 'Нажмите, чтобы бросить проверку: d20 плюс бонус.'),
      h('div', { class: 'tp-stat-grid' }, STATS.map((s) => {
        const val = hero.stats?.[s.key] ?? 10;
        const m = mod(val);
        return h('button', rollBtnProps(hero, {
          class: 'tp-stat', dataset: { rollStat: s.key, fk: `stat-${s.key}` },
          'aria-label': `${s.name} ${val}, бонус ${fmtMod(m)}: бросить проверку`,
          onclick: () => roll({ expr: d20(m), label: `Проверка: ${s.name}`, d20roll: true }),
        }),
        h('span', { class: 'tp-stat__short' }, s.short),
        h('span', { class: 'tp-stat__mod' }, fmtMod(m)),
        h('span', { class: 'tp-stat__val' }, String(val)));
      })),
      h('h3', { class: 'tp-card__sub' }, 'Спасброски'),
      h('div', { class: 'tp-save-grid' }, STATS.map((s) => {
        const b = saveBonus(hero, s.key);
        const prof = (hero.saves || []).includes(s.key);
        return h('button', rollBtnProps(hero, {
          class: `tp-save${prof ? ' is-prof' : ''}`, dataset: { rollSave: s.key, fk: `save-${s.key}` },
          'aria-label': `Спасбросок ${s.name} ${fmtMod(b)}${prof ? ', владеет' : ''}: бросить`,
          onclick: () => roll({ expr: d20(b), label: `Спасбросок: ${s.name}`, d20roll: true }),
        }), h('span', { class: `tp-dot${prof ? ' is-on' : ''}`, 'aria-hidden': 'true' }), h('span', { class: 'tp-save__name' }, s.short), h('b', null, fmtMod(b)));
      })));
  }

  function skillsCard(hero) {
    return card('Навыки', { cls: 'tp-skills-card' },
      h('div', { class: 'tp-skill-list' }, SKILLS.map((s) => {
        const b = skillTotal(hero, s.key);
        const exp = (hero.expertise || []).includes(s.key);
        const prof = exp || (hero.skills || []).includes(s.key);
        return h('button', rollBtnProps(hero, {
          class: `tp-skill${prof ? ' is-prof' : ''}${exp ? ' is-expert' : ''}`, dataset: { rollSkill: s.key, fk: `skill-${s.key}` },
          'aria-label': `${s.name} ${fmtMod(b)}${exp ? ', эксперт' : prof ? ', обучен' : ''}: бросить`,
          onclick: () => roll({ expr: d20(b), label: `Навык: ${s.name}`, d20roll: true }),
        }),
        h('span', { class: `tp-dot${prof ? ' is-on' : ''}${exp ? ' is-expert' : ''}`, 'aria-hidden': 'true' }),
        h('span', { class: 'tp-skill__name' }, s.name, ' ', h('span', { class: 'tp-skill__stat' }, STAT_SHORT[s.stat])),
        h('span', { class: 'tp-skill__mod' }, fmtMod(b)));
      })),
      h('p', { class: 'tp-small tp-muted tp-legend' }, 'Закрашенный кружок — герой обучен навыку. Двойная рамка — эксперт.'));
  }

  function attacksCard(hero) {
    const list = hero.attacks || [];
    return card('Атаки', { cls: 'tp-attacks-card' },
      list.length ? h('div', { class: 'tp-attack-list' }, list.map((a, i) => h('div', { class: 'tp-attack', dataset: { attack: a.id || String(i) } },
        h('div', { class: 'tp-attack__info' }, h('span', { class: 'tp-attack__name' }, a.name), a.note ? h('span', { class: 'tp-small tp-muted' }, a.note) : null),
        h('div', { class: 'tp-attack__btns' }, h('button', rollBtnProps(hero, {
          class: 'tp-attack__btn tp-attack__btn--hit', dataset: { rollAttack: String(i), fk: `atk-${i}` },
          'aria-label': `${a.name}: бросок атаки ${fmtMod(a.bonus || 0)}`,
          onclick: () => roll({ expr: d20(a.bonus || 0), label: `Атака: ${a.name}`, d20roll: true }),
        }), h('span', { class: 'tp-attack__k' }, 'Атака'), h('b', null, fmtMod(a.bonus || 0))),
        a.damage ? h('button', rollBtnProps(hero, {
          class: 'tp-attack__btn tp-attack__btn--dmg', dataset: { rollDamage: String(i), fk: `dmg-${i}` },
          'aria-label': `${a.name}: бросок урона ${a.damage}`,
          onclick: () => roll({ expr: a.damage, label: `Урон: ${a.name}` }),
        }), h('span', { class: 'tp-attack__k' }, 'Урон'), h('b', null, a.damage)) : null))))
        : empty(canEdit(hero) ? 'Атак нет. Добавьте их через «Изменить».' : 'Атак нет.'));
  }

  function conditionsCard(hero) {
    const on = (hero.conditions || []).filter((k) => CONDITION_BY_KEY[k]);
    const edit = canEdit(hero);
    const add = edit ? select([['', 'Добавить состояние…'], ...CONDITIONS.filter((c) => !on.includes(c.key)).map((c) => [c.key, c.name])], '', {
      class: 'input tp-cond-add', 'aria-label': 'Добавить состояние', dataset: { fk: 'cond-add' },
      onchange: (e) => { if (e.target.value) toggleCondition(hero, e.target.value, true); },
    }) : null;
    return card('Состояния', { cls: 'tp-cond-card' },
      on.length ? h('ul', { class: 'tp-chips' }, on.map((k) => {
        const c = CONDITION_BY_KEY[k];
        return h('li', { class: 'tp-chip tp-chip--cond', title: c.hint, dataset: { condition: k } },
          h('span', null, c.name),
          edit ? h('button', { type: 'button', class: 'tp-chip__x', 'aria-label': `Снять: ${c.name}`, dataset: { fk: `cond-${k}` }, onclick: () => toggleCondition(hero, k, false) }, icon('i-close', 'icon--sm')) : null);
      })) : h('p', { class: 'tp-small tp-muted' }, 'Ничего не мешает.'),
      on.length ? h('p', { class: 'tp-small tp-muted' }, on.map((k) => `${CONDITION_BY_KEY[k].name}: ${CONDITION_BY_KEY[k].hint}`).join(' ')) : null,
      add);
  }

  function textCard(title, text, cls, emptyText) {
    return card(title, { cls },
      String(text || '').trim() ? h('div', { class: 'tp-text' }, richLines(text)) : empty(emptyText));
  }

  function sheet(hero) {
    rollBarEl = rollBar();
    return h('div', { class: 'tp-sheet', dataset: { heroId: hero.id } },
      headerCard(hero),
      rollBarEl,
      h('div', { class: 'tp-sheet__grid' },
        h('div', { class: 'tp-col' }, statsCard(hero), conditionsCard(hero)),
        h('div', { class: 'tp-col' }, skillsCard(hero)),
        h('div', { class: 'tp-col' },
          attacksCard(hero),
          textCard('Умения', hero.features, 'tp-features-card', 'Пока пусто.'),
          textCard('Снаряжение', hero.inventory, 'tp-inventory-card', 'Рюкзак пуст.'),
          textCard('Заметки', hero.notes, 'tp-notes-card', 'Заметок нет.'))));
  }

  /* ---------- список группы ---------- */
  function groupList() {
    const list = [...heroes()];
    if (v.pending && !list.some((x) => x.id === v.pending.id)) list.push(v.pending);
    const meId = myId();
    list.sort((a, b) => (b.ownerId === meId) - (a.ownerId === meId));
    return h('aside', { class: 'tp-card tp-group', 'aria-label': 'Герои группы' },
      h('div', { class: 'tp-card__head' },
        h('h2', { class: 'tp-card__title' }, 'Группа'),
        h('span', { class: 'tp-small tp-muted' }, list.length ? `${list.length} ${list.length === 1 ? 'герой' : list.length < 5 ? 'героя' : 'героев'}` : '')),
      list.length ? h('ul', { class: 'tp-group__list' }, list.map((x) => {
        const cur = x.id === v.heroId && v.mode !== 'wizard';
        return h('li', null, h('button', {
          type: 'button', class: `tp-group__item${cur ? ' is-current' : ''}`, 'aria-current': cur ? 'true' : null,
          dataset: { heroPick: x.id, fk: `pick-${x.id}` },
          onclick: () => { if (v.mode === 'edit' && !confirmLeave()) return; wizard?.destroy(); wizard = null; v.mode = 'sheet'; v.heroId = x.id; render(true); },
        },
        portrait(x, 'sm'),
        h('span', { class: 'tp-group__text' },
          h('span', { class: 'tp-group__name' }, x.name, x.ownerId === meId ? h('span', { class: 'tp-tag' }, 'ваш') : null),
          h('span', { class: 'tp-small tp-muted' }, [x.race, x.cls ? `${x.cls.toLowerCase()} ${x.level || 1} ур.` : null].filter(Boolean).join(', ') + ` · ${userName(x.ownerId)}`),
          h('span', { class: 'tp-group__hp' }, hpBar(x.hp ?? 0, x.hpMax || 1, { label: `Хиты ${x.name}` }), h('span', { class: 'tp-small' }, `${x.hp ?? 0} / ${x.hpMax || 1}`)))));
      })) : empty('В группе пока нет героев.'),
      v.mode === 'wizard' ? null : canCreate() ? h('button', {
        type: 'button', class: 'tp-dashed', dataset: { heroCreate: '1', fk: 'create' },
        onclick: () => { if (v.mode === 'edit' && !confirmLeave()) return; startWizard(); render(true); },
      }, icon('i-plus', 'icon--sm'), 'Создать героя') : h('p', { class: 'tp-small tp-muted' }, `У вас уже ${MAX_OWN} героя — больше нельзя.`));
  }

  function confirmLeave() {
    return !v.draftDirty || window.confirm('Выйти без сохранения? Изменения пропадут.');
  }

  /* ---------- правка ---------- */
  function startEdit(hero) {
    v.draft = JSON.parse(JSON.stringify(hero));
    v.draftBase = { hp: hero.hp, tempHp: hero.tempHp ?? 0, prof: hero.prof }; // что было при открытии формы
    v.draft.attacks = (v.draft.attacks || []).map((a) => ({ ...a, _k: a.id || localId() }));
    v.draftDirty = false;
    v.mode = 'edit';
    render(true);
    root.querySelector('.tp-edit input')?.focus();
  }

  function editForm() {
    const d = v.draft;
    const dirty = () => { v.draftDirty = true; };
    const bind = (key, el, conv = (x) => x) => {
      el.addEventListener('input', () => { d[key] = conv(el.value); dirty(); });
      return el;
    };
    const numIn = (key, min, max, label) => field(label, bind(key, input({ type: 'number', min, max, value: d[key] ?? '', inputmode: 'numeric' }), (x) => (x === '' ? '' : Number(x))));
    const clsList = uid('dl');
    const raceList = uid('dl');
    const server = serverOf(ctx.channelId);

    const portraitBox = h('div', { class: 'tp-portrait-pick' },
      portrait(d, 'lg'),
      h('div', { class: 'tp-portrait-pick__actions' },
        h('button', {
          type: 'button', class: 'btn btn--sm',
          onclick: async () => {
            const file = await pickImage();
            if (!file) return;
            try { d.portrait = await uploadImage(file); dirty(); rerenderEdit(); } catch (e) { toastError(e); }
          },
        }, icon('i-image', 'icon--sm'), d.portrait ? 'Другая картинка' : 'Загрузить'),
        d.portrait ? h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => { d.portrait = null; dirty(); rerenderEdit(); } }, 'Убрать') : null));

    const colors = h('div', { class: 'tp-swatches', role: 'radiogroup', 'aria-label': 'Цвет фишки' }, HERO_COLORS.map((c, i) => h('button', {
      type: 'button', role: 'radio', class: `tp-swatch${d.color === c ? ' is-on' : ''}`, style: { '--c': c },
      'aria-checked': String(d.color === c), 'aria-label': `Цвет ${i + 1}`,
      onclick: () => { d.color = c; dirty(); rerenderEdit(); },
    })));

    const owner = isMaster() && server ? select(
      (server.members || []).filter((m) => !m.isBot && can(server, 'VIEW_CHANNEL', ctx.channelId, m.id)).map((m) => [m.id, m.displayName || m.username]), d.ownerId,
      { onchange: (e) => { d.ownerId = e.target.value; dirty(); } }) : null;

    const statsBox = h('div', { class: 'tp-edit__stats' }, STATS.map((s) => field(s.short, input({
      type: 'number', min: 1, max: 30, value: d.stats?.[s.key] ?? 10, inputmode: 'numeric', title: s.name, dataset: { editStat: s.key },
      oninput: (e) => { d.stats = { ...d.stats, [s.key]: e.target.value === '' ? '' : Number(e.target.value) }; dirty(); },
    }))));

    const savesBox = h('div', { class: 'tp-checks' }, STATS.map((s) => {
      const id = uid('sv');
      return h('label', { class: 'tp-check', for: id }, h('input', {
        type: 'checkbox', id, checked: (d.saves || []).includes(s.key),
        onchange: (e) => { d.saves = e.target.checked ? [...new Set([...(d.saves || []), s.key])] : (d.saves || []).filter((k) => k !== s.key); dirty(); },
      }), s.name);
    }));

    const skillsBox = h('div', { class: 'tp-edit__skills' }, SKILLS.map((s) => {
      const lvl = (d.expertise || []).includes(s.key) ? 'exp' : (d.skills || []).includes(s.key) ? 'prof' : '';
      return field(`${s.name} (${STAT_SHORT[s.stat]})`, select([['', 'не обучен'], ['prof', 'обучен'], ['exp', 'эксперт']], lvl, {
        dataset: { editSkill: s.key },
        onchange: (e) => {
          const val = e.target.value;
          d.skills = (d.skills || []).filter((k) => k !== s.key);
          d.expertise = (d.expertise || []).filter((k) => k !== s.key);
          if (val) d.skills.push(s.key);
          if (val === 'exp') d.expertise.push(s.key);
          dirty();
        },
      }), { cls: 'tp-field--row' });
    }));

    const attacksBox = h('div', { class: 'tp-edit__attacks' },
      d.attacks.map((a, i) => h('fieldset', { class: 'tp-edit__attack' },
        h('legend', { class: 'sr-only' }, `Атака ${i + 1}`),
        field('Название', input({ maxlength: 40, value: a.name || '', oninput: (e) => { a.name = e.target.value; dirty(); } })),
        field('Попадание', input({ type: 'number', min: -20, max: 30, value: a.bonus ?? 0, oninput: (e) => { a.bonus = e.target.value === '' ? 0 : Number(e.target.value); dirty(); } })),
        field('Урон', input({ maxlength: 60, value: a.damage || '', placeholder: '1d8+3', oninput: (e) => { a.damage = e.target.value; dirty(); } })),
        field('Пометка', input({ maxlength: 100, value: a.note || '', placeholder: 'вплотную · колющий', oninput: (e) => { a.note = e.target.value; dirty(); } })),
        h('button', {
          type: 'button', class: 'icon-btn icon-btn--danger tp-edit__attack-x', 'aria-label': `Убрать атаку ${a.name || i + 1}`,
          onclick: () => { d.attacks.splice(i, 1); dirty(); rerenderEdit(); },
        }, icon('i-trash')))),
      d.attacks.length < 20 ? h('button', {
        type: 'button', class: 'btn btn--sm', onclick: () => { d.attacks.push({ _k: localId(), name: '', bonus: 0, damage: '', note: '' }); dirty(); rerenderEdit(); },
      }, icon('i-plus', 'icon--sm'), 'Добавить атаку') : null);

    const txt = (key, label, hint) => field(label, bind(key, textarea({ rows: 5, maxlength: 4000, value: d[key] || '' })), { hint });

    const form = h('form', { class: 'tp-edit', novalidate: true, 'aria-label': `Правка: ${d.name}` },
      h('div', { class: 'tp-edit__bar' },
        h('h1', { class: 'tp-edit__title' }, `Правка: ${d.name || 'герой'}`),
        h('button', { type: 'button', class: 'btn btn--ghost', dataset: { editCancel: '1' }, onclick: () => { if (!confirmLeave()) return; v.mode = 'sheet'; v.draft = null; render(true); } }, 'Отмена'),
        h('button', { type: 'submit', class: 'btn btn--primary', dataset: { editSave: '1' } }, 'Сохранить')),
      h('div', { class: 'tp-edit__grid' },
        card('Основное', {},
          field('Имя', bind('name', input({ maxlength: 40, value: d.name || '', required: true }))),
          h('div', { class: 'tp-edit__pair' },
            field('Класс', bind('cls', input({ maxlength: 30, value: d.cls || '', list: clsList }))),
            field('Народ', bind('race', input({ maxlength: 30, value: d.race || '', list: raceList })))),
          h('datalist', { id: clsList }, CLASSES.map((c) => h('option', { value: c.name }))),
          h('datalist', { id: raceList }, RACES.map((r) => h('option', { value: r.name }))),
          numIn('level', 1, 20, 'Уровень'),
          owner ? field('Игрок', owner) : null,
          field('Цвет фишки', colors),
          field('Портрет', portraitBox, { optional: true })),
        card('Бой', {},
          h('div', { class: 'tp-edit__nums' },
            numIn('hpMax', 1, 999, 'Хиты, максимум'),
            numIn('hp', 0, 999, 'Хиты сейчас'),
            numIn('tempHp', 0, 999, 'Временные хиты'),
            numIn('ac', 0, 40, 'КД'),
            numIn('speed', 0, 200, 'Скорость, фт'),
            numIn('prof', 0, 10, 'Мастерство')),
          h('h3', { class: 'tp-card__sub' }, 'Характеристики'),
          statsBox,
          h('h3', { class: 'tp-card__sub' }, 'Спасброски — чем владеет'),
          savesBox),
        card('Навыки', {}, skillsBox),
        card('Атаки', {}, attacksBox),
        card('Тексты', {},
          txt('features', 'Умения', 'Каждое умение — с новой строки: «Название. Что делает».'),
          txt('inventory', 'Снаряжение', 'По строке на вещь.'),
          txt('notes', 'Заметки'))),
      h('div', { class: 'tp-edit__foot' },
        h('button', { type: 'button', class: 'btn btn--danger', dataset: { heroDelete: d.id }, onclick: () => removeHero(d) }, icon('i-trash', 'icon--sm'), 'Удалить героя'),
        h('span', { class: 'tp-edit__error form__error', role: 'alert' })));
    form.addEventListener('submit', (e) => { e.preventDefault(); saveEdit(form); });
    return form;
  }

  function rerenderEdit() {
    const old = root.querySelector('.tp-edit');
    if (!old) return;
    const y = window.scrollY;
    old.replaceWith(editForm());
    window.scrollTo({ top: y });
  }

  async function saveEdit(form) {
    const d = v.draft;
    const err = form.querySelector('.tp-edit__error');
    err.textContent = '';
    const name = String(d.name || '').trim();
    if (!name) { err.textContent = 'Введите имя героя'; form.querySelector('input')?.focus(); return; }
    const n = (x, lo, hi, def) => clamp(num(x, def), lo, hi);
    const hpMax = n(d.hpMax, 1, 999, 1);
    const hero = {
      id: d.id, name, cls: String(d.cls || '').trim(), race: String(d.race || '').trim(),
      level: n(d.level, 1, 20, 1), color: d.color, portrait: d.portrait || null,
      hpMax,
      ac: n(d.ac, 0, 40, 10), speed: n(d.speed, 0, 200, 30),
      stats: Object.fromEntries(STATS.map((s) => [s.key, n(d.stats?.[s.key], 1, 30, 10)])),
      saves: d.saves || [], skills: d.skills || [], expertise: d.expertise || [],
      attacks: d.attacks.filter((a) => String(a.name || '').trim()).map((a) => {
        const o = { name: String(a.name).trim(), bonus: n(a.bonus, -20, 30, 0), damage: String(a.damage || '').trim(), note: String(a.note || '').trim() };
        if (a.id) o.id = a.id;
        return o;
      }),
      features: d.features || '', inventory: d.inventory || '', notes: d.notes || '',
    };
    // Хиты и мастерство шлём, только если их правили в форме: пока форма открыта, мастер мог нанести урон
    // (сохранение старых хитов отменило бы его), а без prof сервер сам пересчитает мастерство при смене уровня.
    const base = v.draftBase || {};
    const hp = n(d.hp, 0, hpMax, hpMax), tempHp = n(d.tempHp, 0, 999, 0), prof = n(d.prof, 0, 10, 2);
    if (hp !== base.hp) hero.hp = hp;
    if (tempHp !== base.tempHp) hero.tempHp = tempHp;
    if (prof !== base.prof) hero.prof = prof;
    if (isMaster() && d.ownerId) hero.ownerId = d.ownerId;
    const btn = form.querySelector('[data-edit-save]');
    btn.disabled = true;
    try {
      const res = await ctx.cmd('table:hero:save', { hero });
      if (res?.hero) v.pending = res.hero;
      v.mode = 'sheet'; v.draft = null; v.draftDirty = false;
      toastOk('Сохранено');
      render(true);
    } catch (e) {
      err.textContent = e.message;
      btn.disabled = false;
    }
  }

  async function removeHero(hero) {
    const yes = await confirmDialog({ title: 'Удалить героя?', text: `«${hero.name}» исчезнет со стола у всех. Вернуть нельзя.`, ok: 'Удалить' });
    if (!yes) return;
    try {
      await ctx.cmd('table:hero:delete', { heroId: hero.id });
      v.heroId = null; v.mode = 'sheet'; v.draft = null; v.draftDirty = false;
      if (v.pending?.id === hero.id) v.pending = null;
      v.state = { ...v.state, heroes: heroes().filter((x) => x.id !== hero.id) };
      v.wizardDismissed = true;
      toastOk('Герой удалён');
      render(true);
    } catch (e) { toastError(e); }
  }

  /* ---------- отрисовка ---------- */
  function noHero() {
    return h('section', { class: 'tp-card tp-nohero' },
      h('h1', { class: 'tp-nohero__title' }, isMaster() ? 'Героев пока нет' : 'У вас пока нет героя'),
      h('p', { class: 'tp-muted' }, isMaster()
        ? 'Игроки создают героев сами — на этой вкладке. Можно создать героя и самому: потом отдайте его игроку в «Изменить».'
        : 'Соберите героя по шагам: класс, народ, характеристики, навыки, снаряжение и имя. Это займёт пару минут.'),
      canCreate() ? h('button', { type: 'button', class: 'btn btn--primary', dataset: { heroCreate: '1' }, onclick: () => { startWizard(); render(true); } }, icon('i-plus', 'icon--sm'), 'Создать героя') : null);
  }

  function signature() {
    const s = v.state;
    const c = s.combat;
    return JSON.stringify([s.heroes, s.me, s.campaign?.title, c ? [c.active, (c.order || []).map((o) => o.key)] : null, myId()]);
  }

  function render(force = false) {
    if (!Array.isArray(v.state.heroes)) { root.replaceChildren(h('p', { class: 'tp-empty' }, 'Загружаю стол…')); v.sig = ''; return; }
    choose();
    const sig = signature() + v.mode + v.heroId;
    if (!force && sig === v.sig) { renderRollBar(); return; }
    v.sig = sig;
    if (v.mode === 'wizard') {
      if (!wizard) startWizard();
      const group = heroes().length ? groupList() : null;
      if (!root.contains(wizard.el)) root.replaceChildren(h('div', { class: 'tp-heroes__layout is-wizard' }, wizard.el, group));
      else if (group) { const old = root.querySelector('.tp-group'); if (old) old.replaceWith(group); else wizard.el.after(group); }
      return;
    }
    if (v.mode === 'edit') {
      if (!root.querySelector('.tp-edit')) root.replaceChildren(h('div', { class: 'tp-heroes__layout is-edit' }, editForm()));
      return;
    }
    const hero = current();
    keepFocus(root, () => root.replaceChildren(h('div', { class: 'tp-heroes__layout' },
      h('div', { class: 'tp-heroes__main' }, hero ? sheet(hero) : noHero()),
      groupList())));
  }

  function apply(opts) {
    if (!opts) return;
    if (opts.create) {
      if (v.mode === 'edit' && !confirmLeave()) return;
      if (!canCreate()) { toastError(new Error(`У вас уже ${MAX_OWN} героя`)); return; }
      startWizard();
    } else if (opts.heroId) {
      if (v.mode === 'edit' && v.draft?.id === opts.heroId) return;
      wizard?.destroy(); wizard = null;
      v.mode = 'sheet';
      v.heroId = opts.heroId;
    }
  }

  const offRoll = onRoll(ctx.channelId, (r) => {
    if (r?.heroId && r.heroId === v.heroId) { v.recent = r; renderRollBar(); }
  });

  apply(ctx.tabOpts);
  render(true);

  return {
    update(state, opts) {
      if (state) v.state = state;
      if (opts) { apply(opts); render(true); return; }
      render();
    },
    destroy() {
      offRoll?.();
      wizard?.destroy();
      root.remove();
    },
  };
}
