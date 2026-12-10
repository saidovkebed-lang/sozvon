// «Стол»: вкладка «Мастерская» (макет Master) — видна только мастеру. План сессии, заметки с автосохранением,
// противники (хиты, ± урон, «На карту», «В бой»), скрытый бросок, раздатки («Показать всем»), генераторы,
// передача роли мастера. Каждый блок перерисовывается отдельно, чтобы не сбивать набор текста.
import { h, icon, safeColor } from '../util.js';
import { can } from '../perms.js';
import { toastError, toastOk } from '../ui/toasts.js';
import { confirmDialog } from '../ui/modals.js';
import { fmtMod } from './rules.js';
import {
  field, input, textarea, select, num, clamp, formDialog, fail, hpBar, userName, serverOf, myId,
  pickImage, uploadImage, rollDetails, critText, keepFocus, card, empty, localId,
} from './page-kit.js';

const NOTES_DELAY = 800;
const ENEMY_COLORS = ['#d2303f', '#b5642b', '#c7a23a', '#2f9e6a', '#2a8fd6', '#8b6bff', '#c2409a', '#5d6474'];
const DICE = [4, 6, 8, 10, 12, 20, 100];

/** Заготовки частых противников (по SRD 5.1): быстрое заполнение, не бестиарий */
const PRESETS = [
  { name: 'Гоблин', hpMax: 7, ac: 15, initBonus: 2, attacks: [['Скимитар', 4, '1d6+2', 'вплотную'], ['Короткий лук', 4, '1d6+2', '80 / 320 фт']] },
  { name: 'Кобольд', hpMax: 5, ac: 12, initBonus: 2, attacks: [['Кинжал', 4, '1d4+2', 'вплотную'], ['Праща', 4, '1d4+2', '30 / 120 фт']] },
  { name: 'Разбойник', hpMax: 11, ac: 12, initBonus: 1, attacks: [['Скимитар', 3, '1d6+1', 'вплотную'], ['Лёгкий арбалет', 3, '1d8+1', '80 / 320 фт']] },
  { name: 'Культист', hpMax: 9, ac: 12, initBonus: 1, attacks: [['Скимитар', 3, '1d6+1', 'вплотную']] },
  { name: 'Волк', hpMax: 11, ac: 13, initBonus: 2, attacks: [['Укус', 4, '2d4+2', 'может сбить с ног']] },
  { name: 'Гигантская крыса', hpMax: 7, ac: 12, initBonus: 2, attacks: [['Укус', 4, '1d4+2', '']] },
  { name: 'Скелет', hpMax: 13, ac: 13, initBonus: 2, attacks: [['Короткий меч', 4, '1d6+2', 'вплотную'], ['Короткий лук', 4, '1d6+2', '80 / 320 фт']] },
  { name: 'Зомби', hpMax: 22, ac: 8, initBonus: -2, attacks: [['Удар', 3, '1d6+1', 'не падает с первого раза']] },
  { name: 'Орк', hpMax: 15, ac: 13, initBonus: 1, attacks: [['Секира', 5, '1d12+3', 'вплотную'], ['Метательное копьё', 5, '1d6+3', '30 / 120 фт']] },
  { name: 'Бурый медведь', hpMax: 34, ac: 11, initBonus: 0, attacks: [['Когти', 6, '2d6+4', ''], ['Укус', 6, '1d8+4', '']] },
  { name: 'Огр', hpMax: 59, ac: 11, initBonus: -1, attacks: [['Палица', 6, '2d8+4', 'вплотную']] },
  { name: 'Главарь разбойников', hpMax: 65, ac: 15, initBonus: 3, attacks: [['Скимитар', 5, '1d6+3', 'три атаки за ход'], ['Кинжал', 5, '1d4+3', '']] },
];

/* ---------- генераторы (локальные списки) ---------- */
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const NPC_M = ['Бранд', 'Олаф', 'Тиберий', 'Горан', 'Ведомир', 'Эрик', 'Кассиан', 'Ульф', 'Родрик', 'Мирон', 'Дорн', 'Фенрис', 'Ярополк', 'Белтран', 'Гаспар', 'Корвин'];
const NPC_F = ['Илва', 'Марта', 'Сельма', 'Агата', 'Лиора', 'Ведана', 'Розалинда', 'Ирма', 'Неля', 'Ольга', 'Фрея', 'Миранда', 'Зарина', 'Эльза'];
const NPC_LAST = ['Железнобок', 'Камнелом', 'Тихоступ', 'Чернопёр', 'Медовар', 'Седоус', 'Быстроног', 'Остроглаз', 'Златорук', 'Ворон', 'из Ольховки', 'с Речной улицы', 'Полуночник', 'Сребробород'];
const NPC_ROLE = ['кузнец', 'трактирщик', 'стражник', 'травница', 'контрабандист', 'жрец', 'писарь', 'охотник', 'торговка', 'бард', 'мельник', 'нищий провидец', 'наёмник', 'алхимик'];
const TAV_M = [['Хромой', 'Пьяный', 'Золотой', 'Сонный', 'Рыжий', 'Старый', 'Весёлый', 'Одноглазый', 'Ржавый', 'Серебряный'], ['грифон', 'кабан', 'дракон', 'гусь', 'котёл', 'якорь', 'рыцарь', 'медведь', 'бочонок', 'ворон']];
const TAV_F = [['Пьяная', 'Золотая', 'Сонная', 'Рыжая', 'Старая', 'Весёлая', 'Хромая', 'Ржавая', 'Серебряная', 'Кривая'], ['кобыла', 'подкова', 'сова', 'кружка', 'русалка', 'лиса', 'наковальня', 'корона', 'бочка', 'ведьма']];
const LOOT_ITEMS = ['зелье лечения', 'серебряный кинжал', 'карта с крестиком', 'кольцо с гербом', 'свиток «Щита»', 'моток прочной верёвки', 'фонарь с маслом', 'драгоценный камень (50 зм)', 'письмо с печатью', 'ключ от неизвестной двери', 'плащ с капюшоном', 'набор отмычек', 'зелье невидимости', 'старый амулет', 'свиток «Волшебной стрелы»', 'рог для вызова', 'мешочек пряностей', 'серебряная чаша (25 зм)'];
const COUNT_WORDS = ['', '', '2 ', '3 '];

function genNpc() {
  const f = Math.random() < 0.5;
  return `${pick(f ? NPC_F : NPC_M)} ${pick(NPC_LAST)}, ${pick(NPC_ROLE)}`;
}
function genTavern() {
  const [adj, noun] = Math.random() < 0.5 ? TAV_M : TAV_F;
  return `«${pick(adj)} ${pick(noun)}»`;
}
function genLoot() {
  const n = 1 + Math.floor(Math.random() * 2);
  const items = [];
  while (items.length < n) { const it = pick(LOOT_ITEMS); if (!items.some((x) => x.endsWith(it))) items.push(it.startsWith('зелье') ? pick(COUNT_WORDS) + it : it); }
  const gold = 2 + Math.floor(Math.random() * 40);
  return `${items.join(', ')}, ${gold} зм`;
}
const GENERATORS = [
  ['npc', 'Имя NPC', genNpc],
  ['tavern', 'Таверна', genTavern],
  ['loot', 'Добыча', genLoot],
];

/** Короткая метка противника: буква + номер среди одноимённых (Г1, Г2) */
function enemyShort(enemies, e) {
  const same = enemies.filter((x) => x.name === e.name);
  const letter = (Array.from(String(e.name || '?').trim())[0] || '?').toUpperCase();
  return same.length > 1 ? `${letter}${same.indexOf(e) + 1}` : letter;
}

export function mount(container, ctx) {
  const v = {
    state: ctx.state || {},
    notesTimer: null, notesSaving: false, notesDirty: false,
    selected: new Set(),      // противники для «Начать бой»
    amounts: {},              // enemyId → число в поле урона
    selHandout: null,
    hidden: [],               // свои скрытые броски по ответу сервера
    gens: Object.fromEntries(GENERATORS.map(([k, , fn]) => [k, fn()])),
    expr: '1d20', label: '',
    transferTo: '',
  };
  const root = h('div', { class: 'tp-page tp-master' });
  container.append(root);

  const isMaster = () => !!v.state.me?.isMaster;
  const M = () => v.state.master || {};
  const enemies = () => (Array.isArray(v.state.enemies) ? v.state.enemies : []);
  const combat = () => v.state.combat || {};
  const inCombat = (ref) => (combat().order || []).some((o) => o.key === ref);

  async function cmd(name, payload, okText) {
    try {
      const res = await ctx.cmd(name, payload);
      if (okText) toastOk(okText);
      return res || {};
    } catch (e) { toastError(e); return null; }
  }

  /* ---------- план ---------- */
  const planBox = h('div');
  function savePlan(plan) {
    const prev = M().plan;
    v.state = { ...v.state, master: { ...M(), plan } };
    renderPlan();
    cmd('table:master:plan', { plan: plan.map(({ id, text, done }) => ({ id, text, done: !!done })) }).then((r) => {
      if (r) return;
      // не сохранилось — вернуть, как было на сервере (если за это время не пришло свежее состояние)
      if (M().plan === plan) v.state = { ...v.state, master: { ...M(), plan: prev } };
      renderPlan();
    });
  }
  function renderPlan() {
    const plan = Array.isArray(M().plan) ? M().plan : [];
    const nowIdx = plan.findIndex((p) => !p.done);
    const add = input({ maxlength: 200, placeholder: 'Следующая сцена…', 'aria-label': 'Новый пункт плана', dataset: { fk: 'plan-new' } });
    const doAdd = () => {
      const text = add.value.trim();
      if (!text) { add.focus(); return; }
      if (plan.length >= 50) { toastError(new Error('В плане уже 50 пунктов')); return; }
      savePlan([...plan, { id: localId(), text, done: false }]);
    };
    add.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doAdd(); } });
    keepFocus(planBox, () => planBox.replaceChildren(card('План сессии', { cls: 'tp-plan' },
      plan.length ? h('ul', { class: 'tp-plan__list' }, plan.map((p, i) => h('li', {
        class: `tp-plan__item${p.done ? ' is-done' : ''}${i === nowIdx ? ' is-now' : ''}`, dataset: { planId: p.id },
      },
      h('button', {
        type: 'button', role: 'checkbox', class: 'tp-plan__check', 'aria-checked': String(!!p.done),
        'aria-label': `${p.text}: ${p.done ? 'сделано' : 'не сделано'}`, dataset: { planToggle: p.id, fk: `plan-${p.id}` },
        onclick: () => savePlan(plan.map((x) => (x.id === p.id ? { ...x, done: !x.done } : x))),
      }, p.done ? icon('i-check', 'icon--sm') : null),
      h('span', { class: 'tp-plan__text' }, p.text),
      i === nowIdx ? h('span', { class: 'tp-plan__now' }, 'сейчас') : null,
      h('button', {
        type: 'button', class: 'icon-btn tp-plan__x', 'aria-label': `Убрать из плана: ${p.text}`, dataset: { planDelete: p.id, fk: `plan-x-${p.id}` },
        onclick: () => savePlan(plan.filter((x) => x.id !== p.id)),
      }, icon('i-close', 'icon--sm'))))) : empty('Запишите сцены, которые хотите сыграть сегодня.'),
      h('div', { class: 'tp-inline-add' }, add, h('button', { type: 'button', class: 'btn btn--sm', dataset: { planAdd: '1', fk: 'plan-add' }, onclick: doAdd }, 'Добавить')))));
  }

  /* ---------- заметки ---------- */
  const notesStatus = h('span', { class: 'tp-small tp-muted tp-notes__status', role: 'status', 'aria-live': 'polite' });
  const notesArea = textarea({ rows: 8, maxlength: 20000, class: 'input tp-textarea tp-notes__area', placeholder: 'Секреты, имена, кто что знает… Игроки этого не видят.', dataset: { masterNotes: '1' } });
  notesArea.value = M().notes || '';
  async function flushNotes() {
    clearTimeout(v.notesTimer);
    v.notesTimer = null;
    if (!v.notesDirty) return;
    v.notesDirty = false;
    v.notesSaving = true;
    notesStatus.textContent = 'Сохраняю…';
    const text = notesArea.value;
    try {
      await ctx.cmd('table:master:notes', { notes: text });
      v.state = { ...v.state, master: { ...M(), notes: text } };
      if (!v.notesDirty) notesStatus.textContent = 'Сохранено';
    } catch (e) {
      v.notesDirty = true;
      notesStatus.textContent = 'Не сохранилось';
      toastError(e);
    } finally { v.notesSaving = false; }
  }
  notesArea.addEventListener('input', () => {
    v.notesDirty = true;
    notesStatus.textContent = 'Печатаете…';
    clearTimeout(v.notesTimer);
    v.notesTimer = setTimeout(flushNotes, NOTES_DELAY);
  });
  notesArea.addEventListener('blur', () => { if (v.notesDirty) flushNotes(); });
  const notesCard = card('Заметки', { cls: 'tp-notes', aside: notesStatus },
    field('Заметки мастера', notesArea, { cls: 'tp-field--bare' }));
  function syncNotes() {
    const server = M().notes || '';
    if (!v.notesDirty && !v.notesSaving && document.activeElement !== notesArea && notesArea.value !== server) notesArea.value = server;
  }

  /* ---------- генераторы ---------- */
  const gensBox = h('div');
  function appendToNotes(text) {
    notesArea.value = notesArea.value ? `${notesArea.value.replace(/\s+$/, '')}\n${text}` : text;
    v.notesDirty = true;
    flushNotes();
    toastOk('Добавлено в заметки');
  }
  function renderGens() {
    keepFocus(gensBox, () => gensBox.replaceChildren(card('Генераторы', { cls: 'tp-gens' },
      GENERATORS.map(([k, label, fn]) => h('div', { class: 'tp-gen', dataset: { gen: k } },
        h('span', { class: 'tp-gen__label' }, label),
        h('span', { class: 'tp-gen__value', 'aria-live': 'polite' }, v.gens[k]),
        h('span', { class: 'tp-gen__tools' },
          h('button', { type: 'button', class: 'btn btn--sm', 'aria-label': `${label}: ещё`, dataset: { genMore: k, fk: `gen-${k}` }, onclick: () => { v.gens[k] = fn(); renderGens(); } }, 'Ещё'),
          h('button', { type: 'button', class: 'btn btn--ghost btn--sm', 'aria-label': `${label}: записать в заметки`, dataset: { genNote: k }, onclick: () => appendToNotes(`${label}: ${v.gens[k]}`) }, 'В заметки'))))) ));
  }

  /* ---------- противники ---------- */
  const enemiesBox = h('div');

  function attackRows(list) {
    const box = h('div', { class: 'tp-edit__attacks' });
    const draw = () => {
      box.replaceChildren(
        ...list.map((a, i) => h('fieldset', { class: 'tp-edit__attack' },
          h('legend', { class: 'sr-only' }, `Атака ${i + 1}`),
          field('Атака', input({ maxlength: 40, value: a.name || '', oninput: (e) => { a.name = e.target.value; } })),
          field('Попадание', input({ type: 'number', min: -20, max: 30, value: a.bonus ?? 0, oninput: (e) => { a.bonus = e.target.value; } })),
          field('Урон', input({ maxlength: 60, value: a.damage || '', placeholder: '1d6+2', oninput: (e) => { a.damage = e.target.value; } })),
          field('Пометка', input({ maxlength: 100, value: a.note || '', oninput: (e) => { a.note = e.target.value; } })),
          h('button', { type: 'button', class: 'icon-btn icon-btn--danger tp-edit__attack-x', 'aria-label': `Убрать атаку ${a.name || i + 1}`, onclick: () => { list.splice(i, 1); draw(); } }, icon('i-trash')))),
        list.length < 20 ? h('button', { type: 'button', class: 'btn btn--sm', onclick: () => { list.push({ name: '', bonus: 0, damage: '', note: '' }); draw(); } }, icon('i-plus', 'icon--sm'), 'Добавить атаку') : null);
    };
    draw();
    return box;
  }

  function editEnemy(e = null, preset = null) {
    const src = e || preset || {};
    const name = input({ maxlength: 40, value: src.name || '' });
    const hpMax = input({ type: 'number', min: 1, max: 9999, inputmode: 'numeric', value: src.hpMax ?? 10 });
    const hp = e ? input({ type: 'number', min: 0, max: 9999, inputmode: 'numeric', value: e.hp ?? e.hpMax }) : null;
    const ac = input({ type: 'number', min: 0, max: 40, inputmode: 'numeric', value: src.ac ?? 12 });
    const ini = input({ type: 'number', min: -10, max: 20, inputmode: 'numeric', value: src.initBonus ?? 0 });
    const note = textarea({ rows: 3, maxlength: 2000, value: src.note || '', placeholder: 'Трусоват: убегает, когда теряет половину хитов.' });
    let color = src.color || ENEMY_COLORS[0];
    const attacks = (src.attacks || []).map((a) => (Array.isArray(a) ? { name: a[0], bonus: a[1], damage: a[2], note: a[3] } : { ...a }));
    const swatches = h('div', { class: 'tp-swatches', role: 'radiogroup', 'aria-label': 'Цвет фишки' });
    const drawSw = () => swatches.replaceChildren(...ENEMY_COLORS.map((c, i) => h('button', {
      type: 'button', role: 'radio', class: `tp-swatch${color === c ? ' is-on' : ''}`, style: { '--c': c },
      'aria-checked': String(color === c), 'aria-label': `Цвет ${i + 1}`, onclick: () => { color = c; drawSw(); },
    })));
    drawSw();
    return formDialog({
      title: e ? `Изменить: ${e.name}` : 'Новый противник',
      wide: true,
      body: () => [
        field('Имя', name),
        h('div', { class: 'tp-edit__nums' },
          field('Хиты, максимум', hpMax), hp ? field('Хиты сейчас', hp) : null, field('КД', ac), field('Инициатива, бонус', ini)),
        field('Цвет фишки', swatches),
        h('div', { class: 'field tp-field' }, h('span', { class: 'field__label' }, 'Атаки'), attackRows(attacks)),
        field('Заметка', note, { optional: true, hint: 'Видите только вы.' }),
      ],
      onSubmit: async () => {
        if (!name.value.trim()) fail('Введите имя противника', name);
        const max = clamp(num(hpMax.value, 1), 1, 9999);
        const enemy = {
          name: name.value.trim(), hpMax: max, ac: clamp(num(ac.value, 10), 0, 40), initBonus: clamp(num(ini.value, 0), -10, 20),
          color, note: note.value.trim(),
          attacks: attacks.filter((a) => String(a.name || '').trim()).map((a) => {
            const o = { name: String(a.name).trim(), bonus: clamp(num(a.bonus, 0), -20, 30), damage: String(a.damage || '').trim(), note: String(a.note || '').trim() };
            if (a.id) o.id = a.id;
            return o;
          }),
        };
        if (e) {
          enemy.id = e.id;
          // хиты — только если их правили: пока окно открыто, урон мог прийти кнопками «−/+»
          const now = clamp(num(hp.value, max), 0, max);
          if (now !== e.hp) enemy.hp = now;
        } else enemy.hp = max;
        await ctx.cmd('table:enemy:save', { enemy });
        return true;
      },
    });
  }

  function duplicate(e) {
    const { id, pos, hp, conditions, ...rest } = e;
    cmd('table:enemy:save', { enemy: { ...rest, attacks: (e.attacks || []).map(({ id: _i, ...a }) => a), hp: e.hpMax, conditions: [] } }, `Ещё один: ${e.name}`);
  }

  async function removeEnemy(e) {
    const yes = await confirmDialog({ title: 'Удалить противника?', text: `«${e.name}» исчезнет из заготовок, с карты и из боя.`, ok: 'Удалить' });
    if (yes) { v.selected.delete(e.id); cmd('table:enemy:delete', { id: e.id, enemyId: e.id }); }
  }

  function changeEnemyHp(e, sign) {
    const n = clamp(num(v.amounts[e.id], 1) || 1, 1, 9999);
    cmd('table:enemy:hp', { id: e.id, enemyId: e.id, delta: sign * n }).then((r) => { if (r) { v.amounts[e.id] = ''; } });
  }

  /** Свободная клетка карты: справа налево, сверху вниз (герои обычно слева) */
  function freeCell() {
    const map = v.state.map || {};
    const cols = clamp(num(map.cols, 20), 1, 60);
    const rows = clamp(num(map.rows, 15), 1, 40);
    const busy = new Set();
    for (const x of [...(v.state.heroes || []), ...enemies()]) if (x.pos && Number.isFinite(x.pos.x)) busy.add(`${x.pos.x},${x.pos.y}`);
    for (let x = cols - 1; x >= 0; x--) for (let y = 0; y < rows; y++) if (!busy.has(`${x},${y}`)) return { x, y };
    return null;
  }

  function toMap(e) {
    const c = freeCell();
    if (!c) { toastError(new Error('На карте нет свободной клетки')); return; }
    cmd('table:token:move', { ref: `enemy:${e.id}`, x: c.x, y: c.y }, `${e.name} — на карте`);
  }

  const underFog = (e) => {
    const map = v.state.map;
    if (!e.pos || !map || !Array.isArray(map.fog)) return false;
    return !!map.fog[e.pos.y * map.cols + e.pos.x];
  };

  function startCombat() {
    const ids = [...v.selected].filter((id) => enemies().some((e) => e.id === id));
    cmd('table:combat:start', { enemyIds: ids }, ids.length ? 'Бой начался: инициатива противников брошена' : 'Бой начался');
  }

  function enemyCard(e, all) {
    const ref = `enemy:${e.id}`;
    const active = !!combat().active;
    const fighting = inCombat(ref);
    const fog = underFog(e);
    const hpNow = e.hp ?? e.hpMax;
    const amount = input({
      type: 'number', min: 1, max: 9999, inputmode: 'numeric', placeholder: '1', value: v.amounts[e.id] ?? '',
      class: 'input tp-hp__amount', 'aria-label': `Сколько хитов: ${e.name}`, dataset: { fk: `amt-${e.id}` },
      oninput: (ev) => { v.amounts[e.id] = ev.target.value; },
      onkeydown: (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); changeEnemyHp(e, -1); } },
    });
    const selId = `sel-${e.id}`;
    return h('article', { class: `tp-enemy${fog ? ' is-fog' : ''}${hpNow <= 0 ? ' is-down' : ''}`, dataset: { enemyId: e.id } },
      h('div', { class: 'tp-enemy__top' },
        h('span', { class: 'tp-portrait tp-portrait--sm', style: { '--c': safeColor(e.color) }, 'aria-hidden': 'true' }, enemyShort(all, e)),
        h('span', { class: 'tp-enemy__who' },
          h('span', { class: 'tp-enemy__name' }, e.name),
          h('span', { class: 'tp-small tp-muted' }, `КД ${e.ac ?? '—'} · иниц. ${fmtMod(e.initBonus || 0)}${fog ? ' · в тумане' : ''}${e.pos ? ' · на карте' : ''}`)),
        h('span', { class: 'tp-enemy__tools' },
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Копия: ${e.name}`, title: 'Ещё такой же', dataset: { enemyCopy: e.id }, onclick: () => duplicate(e) }, icon('i-copy')),
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Изменить: ${e.name}`, title: 'Изменить', dataset: { enemyEdit: e.id }, onclick: () => editEnemy(e) }, icon('i-pencil')),
          h('button', { type: 'button', class: 'icon-btn icon-btn--danger', 'aria-label': `Удалить: ${e.name}`, title: 'Удалить', dataset: { enemyDelete: e.id }, onclick: () => removeEnemy(e) }, icon('i-trash')))),
      h('div', { class: 'tp-enemy__hp' },
        hpBar(hpNow, e.hpMax || 1, { label: `Хиты: ${e.name}` }),
        h('span', { class: 'tp-enemy__hptext', dataset: { hp: String(hpNow) } }, `${hpNow} / ${e.hpMax}`),
        h('button', { type: 'button', class: 'tp-btn-hurt tp-btn-sq', 'aria-label': `Нанести урон: ${e.name}`, dataset: { enemyHurt: e.id, fk: `hurt-${e.id}` }, onclick: () => changeEnemyHp(e, -1) }, '−'),
        amount,
        h('button', { type: 'button', class: 'tp-btn-heal tp-btn-sq', 'aria-label': `Вылечить: ${e.name}`, dataset: { enemyHeal: e.id, fk: `heal-${e.id}` }, onclick: () => changeEnemyHp(e, 1) }, '+')),
      (e.attacks || []).length ? h('p', { class: 'tp-small tp-muted tp-enemy__atk' }, e.attacks.map((a) => `${a.name} ${fmtMod(a.bonus || 0)}${a.damage ? `, ${a.damage}` : ''}`).join(' · ')) : null,
      e.note ? h('p', { class: 'tp-small tp-enemy__note' }, e.note) : null,
      h('div', { class: 'tp-enemy__actions' },
        e.pos
          ? h('button', { type: 'button', class: 'btn btn--ghost btn--sm', dataset: { enemyOffmap: e.id }, onclick: () => cmd('table:token:move', { ref, x: null, y: null }) }, 'Убрать с карты')
          : h('button', { type: 'button', class: 'btn btn--sm', dataset: { enemyMap: e.id, fk: `map-${e.id}` }, onclick: () => toMap(e) }, 'На карту'),
        active
          ? (fighting
            ? h('button', { type: 'button', class: 'btn btn--ghost btn--sm', dataset: { enemyUnfight: e.id }, onclick: () => cmd('table:combat:remove', { ref }) }, 'Из боя')
            : h('button', { type: 'button', class: 'btn btn--sm', dataset: { enemyFight: e.id }, onclick: () => cmd('table:combat:add', { ref }, `${e.name} — в бою`) }, 'В бой'))
          : h('label', { class: 'tp-check tp-check--sm', for: selId },
            h('input', { type: 'checkbox', id: selId, checked: v.selected.has(e.id), dataset: { enemySelect: e.id, fk: selId }, onchange: (ev) => { if (ev.target.checked) v.selected.add(e.id); else v.selected.delete(e.id); renderEnemies(); } }),
            'в бой'),
        fighting ? h('span', { class: 'tp-tag tp-tag--danger' }, 'в бою') : null));
  }

  function renderEnemies() {
    const all = enemies();
    const c = combat();
    const listId = 'tp-enemy-presets';
    const add = input({ maxlength: 40, placeholder: 'Добавить: гоблин, волк, скелет…', list: listId, 'aria-label': 'Имя нового противника', dataset: { fk: 'enemy-new' } });
    const doAdd = () => {
      const name = add.value.trim();
      const preset = PRESETS.find((p) => p.name.toLowerCase() === name.toLowerCase());
      editEnemy(null, preset ? { ...preset, color: ENEMY_COLORS[0] } : { name });
    };
    add.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doAdd(); } });
    const sel = [...v.selected].filter((id) => all.some((e) => e.id === id)).length;
    keepFocus(enemiesBox, () => enemiesBox.replaceChildren(card('Противники', {
      cls: 'tp-enemies',
      aside: h('span', { class: 'tp-small tp-muted' }, 'игроки не видят хиты'),
    },
    h('div', { class: 'tp-enemies__combat' }, c.active
      ? [h('span', { class: 'tp-badge tp-badge--danger' }, `Бой · раунд ${c.round || 1}`), h('span', { class: 'tp-small tp-muted' }, 'Добавляйте противников кнопкой «В бой».')]
      : [h('button', { type: 'button', class: 'btn btn--primary btn--sm', dataset: { combatStart: '1', fk: 'combat-start' }, onclick: startCombat }, `Начать бой${sel ? ` (${sel})` : ''}`),
        h('span', { class: 'tp-small tp-muted' }, sel ? 'Герои и отмеченные противники. Инициатива противников бросится сама.' : 'Отметьте «в бой» у противников — или начните только с героями.')]),
    all.length ? h('div', { class: 'tp-enemies__list' }, all.map((e) => enemyCard(e, all))) : empty('Заготовьте противников заранее: игроки увидят их, только когда вы выведете их на карту или в бой.'),
    h('datalist', { id: listId }, PRESETS.map((p) => h('option', { value: p.name }))),
    h('div', { class: 'tp-inline-add' }, add, h('button', { type: 'button', class: 'btn btn--primary btn--sm', dataset: { enemyAdd: '1', fk: 'enemy-add' }, onclick: doAdd }, 'Добавить')))));
  }

  /* ---------- скрытый бросок ---------- */
  const rollBox = h('div');
  async function hiddenRoll(expr, label) {
    const res = await cmd('table:roll', { expr, label: label || 'Скрытый бросок', hidden: true });
    if (res?.roll) { v.hidden = [res.roll, ...v.hidden.filter((r) => r.id !== res.roll.id)].slice(0, 5); renderRoll(); }
  }
  function renderRoll() {
    const mine = (v.state.rolls || []).filter((r) => r.hidden && r.by === myId() && r.total != null);
    const seen = new Set();
    const list = [...v.hidden, ...mine].filter((r) => (seen.has(r.id) ? false : seen.add(r.id))).sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 4);
    const expr = input({ maxlength: 60, value: v.expr, placeholder: '1d20+3', dataset: { fk: 'roll-expr' }, oninput: (e) => { v.expr = e.target.value; } });
    const label = input({ maxlength: 60, value: v.label, placeholder: 'Внимательность гоблина', dataset: { fk: 'roll-label' }, oninput: (e) => { v.label = e.target.value; } });
    const go = () => { if (!v.expr.trim()) { expr.focus(); return; } hiddenRoll(v.expr.trim(), v.label.trim()); };
    for (const el of [expr, label]) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    keepFocus(rollBox, () => rollBox.replaceChildren(card('Скрытый бросок', { cls: 'tp-hidden-roll' },
      h('p', { class: 'tp-small tp-muted' }, 'Игроки увидят только «Мастер бросил скрыто».'),
      h('div', { class: 'tp-dice', role: 'group', 'aria-label': 'Бросить кость скрыто' }, DICE.map((d) => h('button', {
        type: 'button', class: `tp-die-btn${v.expr === `1d${d}` ? ' is-on' : ''}`, 'aria-label': `Скрыто бросить d${d}`, dataset: { hiddenDie: String(d), fk: `die-${d}` },
        onclick: () => { v.expr = `1d${d}`; hiddenRoll(v.expr, v.label.trim()); },
      }, `d${d}`))),
      h('div', { class: 'tp-hidden-roll__form' },
        field('Что бросаем', label),
        field('Кубики', expr),
        h('button', { type: 'button', class: 'btn btn--primary', dataset: { hiddenRoll: '1', fk: 'roll-go' }, onclick: go }, icon('i-d20', 'icon--sm'), 'Бросить скрыто')),
      list.length ? h('ul', { class: 'tp-hidden-roll__list' }, list.map((r) => h('li', { class: 'tp-hidden-roll__item', dataset: { rollId: r.id } },
        h('span', { class: 'tp-hidden-roll__text' }, h('b', null, r.label || 'Скрытый бросок'), h('span', { class: 'tp-small tp-muted' }, rollDetails(r) + (critText(r) ? ` · ${critText(r)}` : ''))),
        h('span', { class: 'tp-hidden-roll__total' }, String(r.total))))) : null)));
  }

  /* ---------- раздатки ---------- */
  const handBox = h('div');
  async function uploadHandout(titleInput) {
    const file = await pickImage();
    if (!file) return;
    try {
      const url = await uploadImage(file);
      const title = (titleInput.value.trim() || file.name.replace(/\.[a-z0-9]+$/i, '')).slice(0, 80) || 'Картинка';
      const res = await ctx.cmd('table:handout:add', { url, title });
      if (res?.handout?.id) v.selHandout = res.handout.id;
      titleInput.value = '';
      toastOk('Раздатка добавлена — игроки её пока не видят');
    } catch (e) { toastError(e); }
  }
  function renderHandouts() {
    const list = Array.isArray(M().handouts) ? M().handouts : [];
    const shown = v.state.shown || null;
    if (v.selHandout && !list.some((x) => x.id === v.selHandout)) v.selHandout = null;
    if (!v.selHandout && list.length) v.selHandout = shown?.id && list.some((x) => x.id === shown.id) ? shown.id : list[list.length - 1].id;
    const sel = list.find((x) => x.id === v.selHandout) || null;
    const title = input({ maxlength: 80, placeholder: 'Подпись: «Письмо с печатью»', 'aria-label': 'Подпись к картинке', dataset: { fk: 'handout-title' } });
    keepFocus(handBox, () => handBox.replaceChildren(card('Показать игрокам', { cls: 'tp-handouts' },
      shown ? h('p', { class: 'tp-handouts__shown', role: 'status' }, icon('i-eye-off', 'icon--sm'), 'Сейчас у всех открыто: ', h('b', null, shown.title || 'картинка')) : null,
      list.length ? h('div', { class: 'tp-handouts__grid' }, list.map((x) => h('button', {
        type: 'button', class: `tp-handout${x.id === v.selHandout ? ' is-on' : ''}${shown?.id === x.id ? ' is-shown' : ''}`,
        'aria-pressed': String(x.id === v.selHandout), dataset: { handoutId: x.id, fk: `ho-${x.id}` },
        onclick: () => { v.selHandout = x.id; renderHandouts(); },
      },
      h('img', { class: 'tp-handout__img', src: x.url, alt: '', loading: 'lazy', decoding: 'async' }),
      h('span', { class: 'tp-handout__title' }, x.title || 'Без подписи'),
      shown?.id === x.id ? h('span', { class: 'tp-handout__badge' }, 'показана') : null))) : empty('Загрузите карту, письмо или портрет злодея — и покажите, когда придёт время.'),
      sel ? h('div', { class: 'tp-handouts__actions' },
        shown?.id === sel.id
          ? h('button', { type: 'button', class: 'btn', dataset: { handoutHide: '1', fk: 'ho-hide' }, onclick: () => cmd('table:handout:show', { id: null }, 'Скрыто у всех') }, 'Скрыть у всех')
          : h('button', { type: 'button', class: 'btn btn--primary', dataset: { handoutShow: sel.id, fk: 'ho-show' }, onclick: () => cmd('table:handout:show', { id: sel.id }, 'Показано всем') }, `Показать всем: «${sel.title || 'картинка'}»`),
        h('button', {
          type: 'button', class: 'icon-btn icon-btn--danger', 'aria-label': `Удалить раздатку «${sel.title}»`, title: 'Удалить', dataset: { handoutDelete: sel.id },
          onclick: async () => { if (await confirmDialog({ title: 'Удалить раздатку?', text: `«${sel.title}» пропадёт из Мастерской.`, ok: 'Удалить' })) cmd('table:handout:delete', { id: sel.id }); },
        }, icon('i-trash'))) : null,
      shown && (!sel || shown.id !== sel.id) ? h('button', { type: 'button', class: 'btn btn--ghost btn--sm', dataset: { handoutHide: '1' }, onclick: () => cmd('table:handout:show', { id: null }, 'Скрыто у всех') }, 'Скрыть у всех') : null,
      h('div', { class: 'tp-inline-add' }, title, h('button', { type: 'button', class: 'btn btn--sm', dataset: { handoutUpload: '1', fk: 'ho-upload' }, onclick: () => uploadHandout(title) }, icon('i-upload', 'icon--sm'), 'Загрузить')))));
  }

  /* ---------- передать роль мастера ---------- */
  const transferBox = h('div');
  function renderTransfer() {
    const server = serverOf(ctx.channelId);
    const members = (server?.members || []).filter((m) => !m.isBot && m.id !== myId() && can(server, 'VIEW_CHANNEL', ctx.channelId, m.id));
    const sel = select([['', 'Кому передать…'], ...members.map((m) => [m.id, m.displayName || m.username])], v.transferTo, {
      'aria-label': 'Новый мастер', dataset: { masterTo: '1', fk: 'master-to' }, onchange: (e) => { v.transferTo = e.target.value; },
    });
    keepFocus(transferBox, () => transferBox.replaceChildren(card('Роль мастера', { cls: 'tp-transfer' },
      h('p', { class: 'tp-small tp-muted' }, 'Новый мастер увидит заметки, противников и раздатки, а вы станете игроком.'),
      members.length ? h('div', { class: 'tp-inline-add' }, sel, h('button', {
        type: 'button', class: 'btn btn--sm', dataset: { masterSet: '1' },
        onclick: async () => {
          if (!v.transferTo) { sel.focus(); return; }
          const yes = await confirmDialog({ title: 'Передать роль мастера?', text: `Мастером станет ${userName(v.transferTo)}. Вернуть роль сможет только он или тот, кто управляет каналами.`, ok: 'Передать' });
          if (yes) cmd('table:master:set', { userId: v.transferTo }, 'Роль мастера передана');
        },
      }, 'Передать')) : empty('На сервере нет других участников, которые видят этот стол.'))));
  }

  /* ---------- раскладка ---------- */
  const layout = h('div', { class: 'tp-master__grid' },
    h('div', { class: 'tp-col' }, planBox, notesCard, gensBox),
    h('div', { class: 'tp-col' }, enemiesBox, rollBox),
    h('div', { class: 'tp-col' }, handBox, transferBox));
  const head = h('div', { class: 'tp-master__head' },
    h('h1', { class: 'tp-master__title' }, 'Мастерская'),
    h('span', { class: 'tp-badge tp-badge--star' }, icon('i-lock', 'icon--sm'), 'Видно только мастеру'));
  const denied = h('section', { class: 'tp-card tp-nohero' },
    h('h1', { class: 'tp-nohero__title' }, 'Мастерская — только для мастера'),
    h('p', { class: 'tp-muted' }, 'Здесь мастер готовит игру: заметки, противники и картинки для игроков.'));

  function render() {
    if (!isMaster()) { root.replaceChildren(denied); return; }
    if (!root.contains(layout)) root.replaceChildren(head, layout);
    renderPlan(); syncNotes(); renderGens(); renderEnemies(); renderRoll(); renderHandouts(); renderTransfer();
  }

  render();
  return {
    update(state) { if (state) v.state = state; render(); },
    destroy() {
      if (v.notesDirty) flushNotes();
      clearTimeout(v.notesTimer);
      root.remove();
    },
  };
}
