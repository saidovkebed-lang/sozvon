// «Стол»: мастер создания героя для новичка (макет Wizard). 6 шагов: класс, происхождение, характеристики,
// навыки, снаряжение, имя и вид. Справа — «Что это значит» и превью героя. В конце — готовый Hero для table:hero:save.
import { h, icon } from '../util.js';
import { STATS, STAT_KEYS, STAT_NAMES, STAT_SHORT, SKILLS, SKILL_BY_KEY, mod, fmtMod } from './rules.js';
import {
  CLASSES, RACES, LEVELS, STANDARD_ARRAY, STAT_HINTS, SKILL_HINTS, HERO_COLORS, CLASS_BY_KEY, RACE_BY_KEY,
  suggestedBase, suggestedChoice, raceBonus, finalStats, startHp, startAc, startAttacks, suggestedSkills,
  raceSkills, suggestedExpertise, buildHero,
} from './classes.js';
import { uid, field, input, textarea, portrait, pickImage, uploadImage } from './page-kit.js';
import { toastError } from '../ui/toasts.js';

const STEPS = [
  { key: 'class', name: 'Класс' },
  { key: 'race', name: 'Происхождение' },
  { key: 'stats', name: 'Характеристики' },
  { key: 'skills', name: 'Навыки' },
  { key: 'gear', name: 'Снаряжение' },
  { key: 'look', name: 'Имя и вид' },
];

const sign = (n) => fmtMod(n);
const bonusText = (b) => STAT_KEYS.filter((k) => b[k]).map((k) => `+${b[k]} ${STAT_SHORT[k]}`).join(', ');

/**
 * Мастер создания. opts: { campaign (название), onCreate(hero) → Promise, onCancel() }.
 * Возвращает { el, destroy }.
 */
export function createWizard({ campaign = '', onCreate, onCancel }) {
  const w = {
    step: 0, maxStep: 0, busy: false,
    cls: CLASS_BY_KEY.fighter, race: RACE_BY_KEY.human,
    base: suggestedBase(CLASS_BY_KEY.fighter), choice: [],
    skills: suggestedSkills(CLASS_BY_KEY.fighter, RACE_BY_KEY.human), extra: [],
    name: '', color: HERO_COLORS[0], portrait: null, notes: '',
    classPicked: false, racePicked: false,
  };
  const root = h('div', { class: 'tp-wizard', role: 'region', 'aria-label': 'Создание героя' });

  /* ---------- выбор ---------- */
  function setClass(c) {
    if (w.cls === c && w.classPicked) return;
    w.cls = c; w.classPicked = true;
    w.base = suggestedBase(c);
    w.choice = suggestedChoice(c, w.race);
    w.skills = suggestedSkills(c, w.race);
    render();
  }
  function setRace(r) {
    if (w.race === r && w.racePicked) return;
    w.race = r; w.racePicked = true;
    w.choice = suggestedChoice(w.cls, r);
    const fixed = new Set(raceSkills(r));
    w.skills = w.skills.filter((k) => !fixed.has(k));
    if (w.skills.length < w.cls.skillCount) {
      for (const k of suggestedSkills(w.cls, r)) if (w.skills.length < w.cls.skillCount && !w.skills.includes(k)) w.skills.push(k);
    }
    w.extra = r.extraSkills ? w.extra.filter((k) => !fixed.has(k) && !w.skills.includes(k)).slice(0, r.extraSkills) : [];
    render();
  }
  /** Поменять базовое значение: число уходит той характеристике, у которой было новое */
  function setBase(stat, value) {
    const other = STAT_KEYS.find((k) => k !== stat && w.base[k] === value);
    if (other) w.base[other] = w.base[stat];
    w.base[stat] = value;
    render({ focus: `base-${stat}` });
  }

  const stats = () => finalStats(w.base, w.race, w.choice);
  const allSkills = () => [...new Set([...raceSkills(w.race), ...w.skills, ...w.extra])];

  /** Что не так на шаге (текст) или '' */
  function problem(step) {
    if (step === 2 && w.race.choose && w.choice.length !== w.race.choose) return `Выберите ещё ${w.race.choose - w.choice.length} характеристику для +1`;
    if (step === 3) {
      if (w.skills.length !== w.cls.skillCount) return `Отметьте навыков: ${w.cls.skillCount} (сейчас ${w.skills.length})`;
      if (w.race.extraSkills && w.extra.length !== w.race.extraSkills) return `Выберите ещё навыков от происхождения: ${w.race.extraSkills - w.extra.length}`;
    }
    if (step === 5 && !w.name.trim()) return 'Придумайте герою имя';
    return '';
  }

  function go(step) {
    for (let s = w.step; s < step; s++) {
      const p = problem(s);
      if (p) { w.step = s; render({ error: p }); return; }
    }
    w.step = Math.max(0, Math.min(STEPS.length - 1, step));
    w.maxStep = Math.max(w.maxStep, w.step);
    render({ focusHeading: true });
  }

  async function create() {
    for (let s = 0; s < STEPS.length; s++) {
      const p = problem(s);
      if (p) { w.step = s; render({ error: p }); return; }
    }
    if (w.busy) return;
    w.busy = true; render();
    try {
      const hero = buildHero({
        cls: w.cls, race: w.race, base: w.base, choice: w.choice, skills: w.skills, extra: w.extra,
        name: w.name, color: w.color, portrait: w.portrait, notes: w.notes,
      });
      await onCreate(hero);
    } catch (e) {
      toastError(e);
      w.busy = false; render();
    }
  }

  /* ---------- шаги ---------- */
  function levelBadge(lvl) {
    const l = LEVELS[lvl];
    return h('span', { class: `tp-level tp-level--${l.tone}` }, l.label);
  }

  function stepClass() {
    return [
      h('p', { class: 'tp-wizard__lead' }, 'Класс — это роль в группе: кто-то бьёт, кто-то лечит, кто-то колдует. Впервые играете? Берите вариант с пометкой «просто».'),
      h('div', { class: 'tp-choice-grid', role: 'group', 'aria-label': 'Классы' }, CLASSES.map((c) => h('button', {
        type: 'button', class: `tp-choice${w.cls === c ? ' is-on' : ''}`, 'aria-pressed': String(w.cls === c),
        dataset: { cls: c.key, fk: `cls-${c.key}` }, onclick: () => setClass(c),
      },
      h('span', { class: 'tp-choice__top' }, h('span', { class: 'tp-choice__name' }, c.name), levelBadge(c.level)),
      h('span', { class: 'tp-choice__text' }, c.short)))),
    ];
  }

  function stepRace() {
    return [
      h('p', { class: 'tp-wizard__lead' }, 'Из какого народа ваш герой? Происхождение немного поднимает характеристики и даёт пару особых умений. Не знаете, что выбрать, — берите человека.'),
      h('div', { class: 'tp-choice-grid', role: 'group', 'aria-label': 'Народы' }, RACES.map((r) => h('button', {
        type: 'button', class: `tp-choice${w.race === r ? ' is-on' : ''}`, 'aria-pressed': String(w.race === r),
        dataset: { race: r.key, fk: `race-${r.key}` }, onclick: () => setRace(r),
      },
      h('span', { class: 'tp-choice__top' }, h('span', { class: 'tp-choice__name' }, r.name), h('span', { class: 'tp-choice__meta' }, `${r.speed} фт`)),
      h('span', { class: 'tp-choice__bonus' }, bonusText(r.bonus) + (r.choose ? `, +1 к двум на выбор` : '')),
      h('span', { class: 'tp-choice__text' }, r.traits)))),
    ];
  }

  function stepStats() {
    const fin = stats();
    const rb = raceBonus(w.race, w.choice);
    const rows = STATS.map((s) => {
      const sel = h('select', {
        class: 'input tp-stat-row__select', id: uid('base'), dataset: { base: s.key, fk: `base-${s.key}` },
        'aria-label': `${s.name}: значение из набора`,
        onchange: (e) => setBase(s.key, Number(e.target.value)),
      }, STANDARD_ARRAY.map((v) => h('option', { value: String(v) }, String(v))));
      sel.value = String(w.base[s.key]);
      const isMain = w.cls.main === s.key;
      return h('div', { class: `tp-stat-row${isMain ? ' is-main' : ''}`, dataset: { stat: s.key } },
        h('div', { class: 'tp-stat-row__name' },
          h('span', { class: 'tp-stat-row__title' }, s.name, isMain ? h('span', { class: 'tp-tag' }, 'главная') : null),
          h('span', { class: 'tp-stat-row__hint' }, STAT_HINTS[s.key])),
        sel,
        h('span', { class: 'tp-stat-row__bonus', title: 'Бонус происхождения' }, rb[s.key] ? `+${rb[s.key]}` : '—'),
        h('span', { class: 'tp-stat-row__total', 'aria-label': `Итог ${fin[s.key]}` }, String(fin[s.key])),
        h('span', { class: 'tp-stat-row__mod', 'aria-label': `Модификатор ${sign(mod(fin[s.key]))}` }, sign(mod(fin[s.key]))));
    });
    const choose = w.race.choose ? h('fieldset', { class: 'tp-fieldset' },
      h('legend', null, `${w.race.name}: ещё +1 к двум характеристикам`),
      h('div', { class: 'tp-checks' }, STATS.filter((s) => !w.race.bonus[s.key]).map((s) => {
        const id = uid('ch');
        const on = w.choice.includes(s.key);
        return h('label', { class: 'tp-check', for: id },
          h('input', {
            type: 'checkbox', id, checked: on, dataset: { fk: `choice-${s.key}` },
            disabled: !on && w.choice.length >= w.race.choose,
            onchange: (e) => {
              w.choice = e.target.checked ? [...w.choice, s.key] : w.choice.filter((k) => k !== s.key);
              render({ focus: `choice-${s.key}` });
            },
          }), s.name);
      }))) : null;
    return [
      h('p', { class: 'tp-wizard__lead' }, 'Шесть чисел — 15, 14, 13, 12, 10 и 8 — мы уже разложили так, как удобнее вашему классу. Хотите иначе — выберите другое число, и характеристики поменяются местами.'),
      h('div', { class: 'tp-stat-table', role: 'group', 'aria-label': 'Характеристики' },
        h('div', { class: 'tp-stat-row tp-stat-row--head', 'aria-hidden': 'true' },
          h('span', null, 'Характеристика'), h('span', null, 'Число'), h('span', null, 'Народ'), h('span', null, 'Итог'), h('span', null, 'Бонус')),
        rows),
      choose,
      h('button', {
        type: 'button', class: 'btn btn--ghost btn--sm tp-wizard__reset',
        onclick: () => { w.base = suggestedBase(w.cls); w.choice = suggestedChoice(w.cls, w.race); render(); },
      }, icon('i-reset', 'icon--sm'), 'Вернуть как советуем'),
    ];
  }

  function skillCheck(sk, { on, disabled, note, onToggle }) {
    const id = uid('sk');
    return h('label', { class: `tp-skill-pick${on ? ' is-on' : ''}${disabled ? ' is-disabled' : ''}`, for: id, dataset: { skill: sk.key } },
      h('input', { type: 'checkbox', id, checked: on, disabled, dataset: { fk: `sk-${sk.key}` }, onchange: (e) => onToggle?.(e.target.checked) }),
      h('span', { class: 'tp-skill-pick__text' },
        h('span', { class: 'tp-skill-pick__name' }, sk.name, ' ', h('span', { class: 'tp-muted' }, STAT_SHORT[sk.stat])),
        h('span', { class: 'tp-skill-pick__hint' }, note || SKILL_HINTS[sk.key])));
  }

  function stepSkills() {
    const fixed = raceSkills(w.race);
    const n = w.cls.skillCount;
    const list = w.cls.skillFrom.filter((k) => !fixed.includes(k)).map((k) => SKILL_BY_KEY[k]);
    const toggle = (key) => (on) => {
      w.skills = on ? [...w.skills, key] : w.skills.filter((k) => k !== key);
      w.extra = w.extra.filter((k) => k !== key);
      render({ focus: `sk-${key}` });
    };
    const out = [
      h('p', { class: 'tp-wizard__lead' }, 'Навык — то, чему герой обучен. Когда мастер просит проверку навыка, к броску d20 прибавится ещё +2. Мы отметили то, что обычно берут; можно поменять.'),
      h('p', { class: 'tp-counter', role: 'status' }, `Выбрано ${w.skills.length} из ${n}`),
      h('div', { class: 'tp-skill-grid', role: 'group', 'aria-label': `Навыки класса: выберите ${n}` },
        list.map((sk) => {
          const on = w.skills.includes(sk.key);
          return skillCheck(sk, { on, disabled: !on && w.skills.length >= n, onToggle: toggle(sk.key) });
        })),
    ];
    if (fixed.length) {
      out.push(h('div', { class: 'tp-skill-grid tp-skill-grid--fixed', role: 'group', 'aria-label': 'Навыки от происхождения' },
        fixed.map((k) => skillCheck(SKILL_BY_KEY[k], { on: true, disabled: true, note: `уже есть: ${w.race.name}` }))));
    }
    if (w.race.extraSkills) {
      const taken = new Set([...fixed, ...w.skills]);
      const m = w.race.extraSkills;
      out.push(h('h3', { class: 'tp-wizard__sub' }, `${w.race.name}: ещё ${m} навыка на выбор (${w.extra.length} из ${m})`),
        h('div', { class: 'tp-skill-grid', role: 'group', 'aria-label': `Навыки происхождения: выберите ${m}` },
          SKILLS.filter((sk) => !taken.has(sk.key) || w.extra.includes(sk.key)).map((sk) => {
            const on = w.extra.includes(sk.key);
            return skillCheck(sk, {
              on, disabled: !on && w.extra.length >= m,
              onToggle: (v) => { w.extra = v ? [...w.extra, sk.key] : w.extra.filter((k) => k !== sk.key); render({ focus: `sk-${sk.key}` }); },
            });
          })));
    }
    const ex = suggestedExpertise(w.cls, allSkills());
    if (ex.length) out.push(h('p', { class: 'tp-note' }, icon('i-info', 'icon--sm'),
      `${w.cls.name} — эксперт в навыках: ${ex.map((k) => SKILL_BY_KEY[k].name).join(' и ')}. В них бонус двойной.`));
    return out;
  }

  function stepGear() {
    const st = stats();
    const atk = startAttacks(w.cls, st, 2);
    return [
      h('p', { class: 'tp-wizard__lead' }, 'Всё, что нужно на первое приключение, уже в рюкзаке — ничего покупать не надо. На листе героя оружие можно нажать, и кубики бросятся сами.'),
      h('div', { class: 'tp-gear' },
        h('div', { class: 'tp-gear__box' },
          h('h3', { class: 'tp-wizard__sub' }, 'Снаряжение'),
          h('ul', { class: 'tp-list' }, w.cls.gear.map((g) => h('li', null, g)))),
        h('div', { class: 'tp-gear__box' },
          h('h3', { class: 'tp-wizard__sub' }, 'Оружие и атаки'),
          h('ul', { class: 'tp-list tp-list--attacks' }, atk.map((a) => h('li', null,
            h('b', null, a.name), ' ', h('span', { class: 'tp-accent' }, `${sign(a.bonus)} попасть`), ' · ', `урон ${a.damage}`,
            a.note ? h('span', { class: 'tp-muted' }, ` · ${a.note}`) : null))),
          h('p', { class: 'tp-muted' }, `${w.cls.armor.name}: КД ${startAc(w.cls, st)}.`)),
        h('div', { class: 'tp-gear__box tp-gear__box--wide' },
          h('h3', { class: 'tp-wizard__sub' }, 'Что умеет ваш герой'),
          h('ul', { class: 'tp-list' }, w.cls.features.map(([t, d]) => h('li', null, h('b', null, t), ' — ', d)),
            h('li', null, h('b', null, w.race.name), ' — ', w.race.traits)))),
    ];
  }

  function stepLook() {
    const name = input({
      maxlength: 40, value: w.name, placeholder: 'Например, Лира Вэйн', dataset: { fk: 'name' }, 'aria-required': 'true',
      oninput: (e) => {
        w.name = e.target.value;
        updatePreview();
        // буква на портрете и снятая ошибка «Придумайте имя»
        const pic = root.querySelector('.tp-portrait-pick .tp-portrait');
        if (pic) pic.replaceWith(portrait({ name: w.name || '?', color: w.color, portrait: w.portrait }, 'lg'));
        const pos = root.querySelector('.tp-wizard__pos.is-error');
        if (pos && w.name.trim()) { pos.classList.remove('is-error'); pos.setAttribute('role', 'status'); pos.textContent = `Шаг ${w.step + 1} из ${STEPS.length}`; }
      },
    });
    const colors = h('div', { class: 'tp-swatches', role: 'radiogroup', 'aria-label': 'Цвет фишки' }, HERO_COLORS.map((c, i) => {
      const on = w.color === c;
      return h('button', {
        type: 'button', role: 'radio', class: `tp-swatch${on ? ' is-on' : ''}`, style: { '--c': c },
        'aria-checked': String(on), 'aria-label': `Цвет ${i + 1}`, tabindex: on ? '0' : '-1', dataset: { fk: `color-${i}` },
        onclick: () => { w.color = c; render({ focus: `color-${i}` }); },
        onkeydown: (e) => {
          const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
          if (!d) return;
          e.preventDefault();
          const j = (i + d + HERO_COLORS.length) % HERO_COLORS.length;
          w.color = HERO_COLORS[j]; render({ focus: `color-${j}` });
        },
      });
    }));
    const pic = h('div', { class: 'tp-portrait-pick' },
      portrait({ name: w.name || '?', color: w.color, portrait: w.portrait }, 'lg'),
      h('div', { class: 'tp-portrait-pick__actions' },
        h('button', {
          type: 'button', class: 'btn btn--sm', dataset: { fk: 'portrait' },
          onclick: async () => {
            const file = await pickImage();
            if (!file) return;
            try { w.portrait = await uploadImage(file); render({ focus: 'portrait' }); } catch (e) { toastError(e); }
          },
        }, icon('i-image', 'icon--sm'), w.portrait ? 'Другая картинка' : 'Загрузить картинку'),
        w.portrait ? h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => { w.portrait = null; render(); } }, 'Убрать') : null,
        h('span', { class: 'field__hint' }, 'По желанию. Без картинки будет первая буква имени.')));
    const notes = textarea({
      rows: 3, maxlength: 4000, value: w.notes, placeholder: 'Бывшая воровка из портового города, ищет брата…', dataset: { fk: 'notes' },
      oninput: (e) => { w.notes = e.target.value; },
    });
    return [
      h('p', { class: 'tp-wizard__lead' }, 'Последний шаг: как зовут героя и как он выглядит на карте.'),
      field('Имя героя', name),
      field('Цвет фишки', colors),
      field('Портрет', pic, { optional: true }),
      field('Пара слов о герое', notes, { optional: true, hint: 'Кто он, откуда, чего хочет. Мастер вплетёт это в историю.' }),
    ];
  }

  /* ---------- «Что это значит» ---------- */
  function explain() {
    const st = stats();
    switch (STEPS[w.step].key) {
      case 'class': {
        const c = w.cls;
        return [
          h('h3', { class: 'tp-explain__title' }, c.name),
          h('div', { class: 'tp-explain__row' }, h('span', { class: 'tp-explain__label' }, 'Подходит, если хочется'), h('span', null, c.want)),
          h('div', { class: 'tp-explain__row' }, h('span', { class: 'tp-explain__label' }, 'В бою'), h('span', null, c.fight)),
          h('div', { class: 'tp-explain__facts' },
            h('div', { class: 'tp-fact' }, h('span', { class: 'tp-fact__label' }, 'Главное'), h('span', { class: 'tp-fact__value' }, STAT_NAMES[c.main])),
            h('div', { class: 'tp-fact' }, h('span', { class: 'tp-fact__label' }, 'Хиты на старте'), h('span', { class: 'tp-fact__value' }, `${c.hitDie} + Тел.`))),
        ];
      }
      case 'race': {
        const r = w.race;
        return [
          h('h3', { class: 'tp-explain__title' }, r.name),
          h('p', { class: 'tp-explain__text' }, r.about),
          h('div', { class: 'tp-explain__facts' },
            h('div', { class: 'tp-fact' }, h('span', { class: 'tp-fact__label' }, 'Бонусы'), h('span', { class: 'tp-fact__value' }, bonusText(r.bonus) + (r.choose ? ' и +1 к двум' : ''))),
            h('div', { class: 'tp-fact' }, h('span', { class: 'tp-fact__label' }, 'Скорость'), h('span', { class: 'tp-fact__value' }, `${r.speed} фт за ход`))),
        ];
      }
      case 'stats':
        return [
          h('h3', { class: 'tp-explain__title' }, 'Характеристики'),
          h('p', { class: 'tp-explain__text' }, 'Чем больше число, тем лучше герою даётся дело. В игре важен «бонус»: его прибавляют к броску d20. 10 — обычный человек (бонус +0), 16 — заметно лучше (+3), 8 — слабое место (−1).'),
          h('p', { class: 'tp-explain__text' }, `Для класса «${w.cls.name}» главное — ${STAT_NAMES[w.cls.main]}. Туда стоит отдать 15.`),
        ];
      case 'skills':
        return [
          h('h3', { class: 'tp-explain__title' }, 'Навыки'),
          h('p', { class: 'tp-explain__text' }, 'Мастер говорит: «Проверь Скрытность». Вы нажимаете навык на листе — бросается d20 и прибавляется бонус. Если герой обучен навыку, бонус больше на 2.'),
          h('p', { class: 'tp-explain__text' }, 'Выберите то, чем ваш герой будет заниматься чаще всего.'),
        ];
      case 'gear':
        return [
          h('h3', { class: 'tp-explain__title' }, 'Атака и урон'),
          h('p', { class: 'tp-explain__text' }, 'Атака — бросок d20 плюс бонус попадания. Если вышло не меньше КД врага, вы попали и бросаете урон.'),
          h('p', { class: 'tp-explain__text' }, 'КД (класс доспеха) — то же самое для вас: насколько трудно по вам попасть.'),
        ];
      default:
        return [
          h('h3', { class: 'tp-explain__title' }, 'Почти готово'),
          h('p', { class: 'tp-explain__text' }, 'Имя можно любое. Цвет — это цвет вашей фишки на карте и в списке ходов.'),
          h('p', { class: 'tp-explain__text' }, `Хиты: ${startHp(w.cls, w.race, st)}. Когда они кончаются, герой падает без сознания — друзья могут его вылечить.`),
        ];
    }
  }

  /* ---------- превью ---------- */
  let previewEl = null;
  function preview() {
    const st = stats();
    const hp = startHp(w.cls, w.race, st);
    const showStats = w.maxStep >= 2;
    return h('section', { class: 'tp-card tp-wizard__preview', 'aria-label': 'Ваш герой' },
      h('div', { class: 'tp-wizard__who' },
        portrait({ name: w.name || '?', color: w.color, portrait: w.portrait }, 'md'),
        h('div', { class: 'tp-wizard__who-text' },
          h('span', { class: 'tp-muted tp-small' }, w.name.trim() ? 'Ваш герой' : 'Ваш герой пока'),
          h('b', { class: 'tp-wizard__who-name' }, w.name.trim() || `${w.race.name} · ${w.cls.name} · 1 уровень`),
          w.name.trim() ? h('span', { class: 'tp-small' }, `${w.race.name} · ${w.cls.name} · 1 уровень`) : null)),
      h('div', { class: 'tp-wizard__facts' },
        h('span', { class: 'tp-fact tp-fact--sm' }, h('span', { class: 'tp-fact__value' }, String(hp)), h('span', { class: 'tp-fact__label' }, 'Хиты')),
        h('span', { class: 'tp-fact tp-fact--sm' }, h('span', { class: 'tp-fact__value' }, String(startAc(w.cls, st))), h('span', { class: 'tp-fact__label' }, 'КД')),
        h('span', { class: 'tp-fact tp-fact--sm' }, h('span', { class: 'tp-fact__value' }, String(w.race.speed)), h('span', { class: 'tp-fact__label' }, 'Скорость'))),
      showStats ? h('div', { class: 'tp-wizard__stats' }, STATS.map((s) => h('span', { class: 'tp-mini-stat' },
        h('span', { class: 'tp-mini-stat__k' }, s.short), h('b', null, sign(mod(st[s.key]))), h('span', { class: 'tp-mini-stat__v' }, String(st[s.key]))))) : null,
      w.maxStep >= 3 ? h('p', { class: 'tp-small tp-muted' }, 'Навыки: ', allSkills().map((k) => SKILL_BY_KEY[k].name).join(', ')) : null);
  }
  function updatePreview() {
    const next = preview();
    previewEl?.replaceWith(next);
    previewEl = next;
  }

  /* ---------- отрисовка ---------- */
  function stepsNav() {
    return h('ol', { class: 'tp-steps', 'aria-label': 'Шаги' }, STEPS.map((s, i) => {
      const done = i < w.step || (i <= w.maxStep && i !== w.step);
      const cur = i === w.step;
      let label = `${i + 1} · ${s.name}`;
      if (done && s.key === 'class') label += `: ${w.cls.name.toLowerCase()}`;
      if (done && s.key === 'race') label += `: ${w.race.name.toLowerCase()}`;
      return h('li', null, h('button', {
        type: 'button', class: `tp-step${cur ? ' is-current' : done ? ' is-done' : ''}`,
        'aria-current': cur ? 'step' : null, disabled: i > w.maxStep && !cur,
        dataset: { step: String(i) }, onclick: () => go(i),
      }, label));
    }));
  }

  const BODY = [stepClass, stepRace, stepStats, stepSkills, stepGear, stepLook];

  function render({ focus, focusHeading, error } = {}) {
    const a = document.activeElement;
    const keep = focus || (a && root.contains(a) ? a.dataset?.fk : null);
    const last = w.step === STEPS.length - 1;
    const headId = uid('wh');
    const err = error || '';
    previewEl = preview();
    root.replaceChildren(
      h('header', { class: 'tp-wizard__head' },
        h('div', { class: 'tp-wizard__titles' },
          h('h1', { class: 'tp-wizard__title' }, campaign ? `Новый герой для «${campaign}»` : 'Новый герой'),
          h('span', { class: 'tp-muted tp-small' }, 'Займёт пару минут. Ничего страшного, если ошибётесь: мастер поможет поправить.')),
        onCancel ? h('button', { type: 'button', class: 'btn btn--ghost btn--sm', dataset: { wizardCancel: '1' }, onclick: () => onCancel() }, 'Отложить') : null),
      stepsNav(),
      h('div', { class: 'tp-wizard__main' },
        h('section', { class: 'tp-wizard__step', 'aria-labelledby': headId, dataset: { stepKey: STEPS[w.step].key } },
          h('h2', { class: 'tp-wizard__h', id: headId, tabindex: '-1' }, [
            'Кем будет ваш герой?', 'Откуда ваш герой?', 'Сильные и слабые стороны', 'Чему герой обучен',
            'Что у героя с собой', 'Как зовут героя?'][w.step]),
          BODY[w.step]()),
        h('aside', { class: 'tp-wizard__aside' },
          h('section', { class: 'tp-card tp-explain', 'aria-label': 'Что это значит' },
            h('span', { class: 'tp-kicker' }, 'ЧТО ЭТО ЗНАЧИТ'), explain()),
          previewEl)),
      h('footer', { class: 'tp-wizard__foot' },
        h('button', { type: 'button', class: 'btn btn--ghost tp-wizard__back', disabled: w.step === 0, dataset: { wizardBack: '1' }, onclick: () => go(w.step - 1) }, 'Назад'),
        h('span', { class: `tp-wizard__pos${err ? ' is-error' : ''}`, role: err ? 'alert' : 'status' }, err || `Шаг ${w.step + 1} из ${STEPS.length}`),
        last
          ? h('button', { type: 'button', class: 'btn btn--primary tp-wizard__next', disabled: w.busy, dataset: { wizardCreate: '1' }, onclick: create }, w.busy ? 'Создаю…' : 'Создать героя')
          : h('button', { type: 'button', class: 'btn btn--primary tp-wizard__next', dataset: { wizardNext: '1' }, onclick: () => go(w.step + 1) }, `Дальше: ${STEPS[w.step + 1].name.toLowerCase()}`)));
    if (focusHeading) {
      root.querySelector('.tp-wizard__h')?.focus({ preventScroll: false });
      root.scrollIntoView?.({ block: 'start', behavior: 'instant' });
    } else if (keep) {
      root.querySelector(`[data-fk="${CSS.escape(keep)}"]`)?.focus({ preventScroll: true });
    }
  }

  render();
  return { el: root, destroy() { root.remove(); } };
}
