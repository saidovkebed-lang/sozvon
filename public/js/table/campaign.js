// «Стол»: вкладка «Кампания» (макет Campaign). Название и описание, ближайшая игра из «Событий сервера»
// с этим каналом (Иду / Не смогу, мастер — «Назначить игру»), «В прошлой серии», группа, мир кампании, все сессии.
// Править может только мастер (table:campaign:save, table:world:*, table:session:*); игрокам — только чтение.
import { h, icon, avatar, displayName } from '../util.js';
import { state as app, subscribe, notify, findUser } from '../state.js';
import { emitAck } from '../socket.js';
import { fmtRel } from '../ui/events.js';
import { toastError, toastOk } from '../ui/toasts.js';
import { confirmDialog } from '../ui/modals.js';
import {
  field, input, textarea, select, num, clamp, formDialog, fail, portrait, userName, serverOf, myId,
  shortDate, dateInputValue, keepFocus, card, empty,
} from './page-kit.js';

const LIVE_MS = 2 * 3600_000; // игра «идёт», как в событиях сервера
const TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch { return undefined; } })();
const KINDS = [
  ['villain', 'Злодеи', 'злодей'],
  ['ally', 'Союзники', 'союзник'],
  ['npc', 'Персонажи', 'персонаж'],
  ['place', 'Места', 'место'],
  ['item', 'Предметы', 'предмет'],
];
const KIND_ONE = Object.fromEntries(KINDS.map(([k, , one]) => [k, one]));
const SESSIONS_SHOWN = 5;

/* события сервера меняются в state.js: одна подписка на модуль, вкладки — в наборе */
const watchers = new Set();
let watching = false;
function watchEvents(fn) {
  watchers.add(fn);
  if (!watching) {
    watching = true;
    subscribe(['events', 'servers', 'presence', 'profile'], () => watchers.forEach((f) => { try { f(); } catch (e) { console.warn('[table]', e); } }));
  }
  return () => watchers.delete(fn);
}

/** Ближайшая (или идущая сейчас) игра этого стола */
function nextGame(channelId, now = Date.now()) {
  return Object.values(app.scheduledEvents || {})
    .filter((e) => e.channelId === channelId && e.startAt > now - LIVE_MS)
    .sort((a, b) => a.startAt - b.startAt)[0] || null;
}

/** «Пятница, 12 декабря · 19:00» */
function fmtGameDate(ms) {
  const d = new Date(ms);
  const opts = { weekday: 'long', day: 'numeric', month: 'long' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  const day = d.toLocaleDateString('ru-RU', opts);
  const t = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  return `${day.charAt(0).toUpperCase()}${day.slice(1)} · ${t}`;
}

const plural = (n, one, few, many) => {
  const a = Math.abs(n) % 100; const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
};

function upsertEvent(ev) {
  if (!ev?.id) return;
  app.scheduledEvents[ev.id] = ev;
  notify('events');
}

export function mount(container, ctx) {
  const v = { state: ctx.state || {}, worldKind: 'all', allSessions: false, open: new Set() };
  const root = h('div', { class: 'tp-page tp-campaign' });
  container.append(root);

  const isMaster = () => !!v.state.me?.isMaster;
  const camp = () => v.state.campaign || {};
  const heroes = () => (Array.isArray(v.state.heroes) ? v.state.heroes : []);
  const sessions = () => (Array.isArray(v.state.sessions) ? [...v.state.sessions] : []).sort((a, b) => (b.n || 0) - (a.n || 0));
  const world = () => (Array.isArray(v.state.world) ? v.state.world : []);

  async function cmd(name, payload, okText) {
    try {
      const res = await ctx.cmd(name, payload);
      if (okText) toastOk(okText);
      return res;
    } catch (e) { toastError(e); return null; }
  }

  /* ---------- шапка кампании ---------- */
  function editCampaign() {
    const c = camp();
    const title = input({ maxlength: 60, value: c.title || '' });
    const tagline = input({ maxlength: 120, value: c.tagline || '', placeholder: 'Группа ищет того, кто натравил гоблинов на северные деревни' });
    const desc = textarea({ rows: 6, maxlength: 4000, value: c.description || '' });
    return formDialog({
      title: 'Кампания',
      body: () => [
        field('Название', title),
        field('Коротко, одной строкой', tagline, { optional: true }),
        field('Описание', desc, { optional: true, hint: 'О чём игра: мир, завязка, настроение. Видят все за столом.' }),
      ],
      onSubmit: async () => {
        if (!title.value.trim()) fail('Введите название кампании', title);
        await ctx.cmd('table:campaign:save', { title: title.value.trim(), tagline: tagline.value.trim(), description: desc.value.trim() });
        return true;
      },
    });
  }

  function headCard() {
    const c = camp();
    const ss = sessions();
    const first = ss.map((s) => Date.parse(s.date)).filter(Number.isFinite).sort((a, b) => a - b)[0];
    const meta = [];
    if (v.state.masterId) meta.push(`Мастер — ${userName(v.state.masterId)}`);
    if (ss.length) meta.push(`${ss.length} ${plural(ss.length, 'сессия', 'сессии', 'сессий')}${first ? ` с ${shortDate(first)}` : ''}`);
    return h('section', { class: 'tp-camp-head', 'aria-labelledby': 'tp-camp-title' },
      h('div', { class: 'tp-camp-head__about' },
        h('span', { class: 'tp-kicker' }, 'КАМПАНИЯ · D&D 5-Я РЕДАКЦИЯ'),
        h('h1', { class: 'tp-camp-head__title', id: 'tp-camp-title' }, c.title || 'Кампания без названия'),
        c.tagline ? h('p', { class: 'tp-camp-head__tagline' }, c.tagline) : null,
        meta.length ? h('p', { class: 'tp-muted tp-small' }, meta.join(' · ')) : null,
        c.description ? h('p', { class: 'tp-camp-head__desc' }, c.description)
          : (isMaster() ? h('p', { class: 'tp-muted' }, 'Расскажите игрокам, о чём кампания: нажмите «Изменить».') : null),
        isMaster() ? h('div', null, h('button', { type: 'button', class: 'btn btn--sm', dataset: { campaignEdit: '1', fk: 'camp-edit' }, onclick: editCampaign }, icon('i-pencil', 'icon--sm'), 'Изменить')) : null),
      gameCard());
  }

  /* ---------- ближайшая игра ---------- */
  async function rsvp(ev, status) {
    const next = ev.me === status ? null : status;
    try {
      const res = await emitAck('sevent:rsvp', { eventId: ev.id, status: next, tz: TZ });
      upsertEvent(res.event);
    } catch (e) { toastError(e); }
  }

  function scheduleGame(ev = null) {
    const server = serverOf(ctx.channelId);
    if (!server) { toastError(new Error('Сервер не найден')); return; }
    const nextN = (sessions()[0]?.n || 0) + 1;
    const start = ev ? new Date(ev.startAt) : (() => { const d = new Date(Date.now() + 86400_000); d.setHours(19, 0, 0, 0); return d; })();
    const p2 = (n) => String(n).padStart(2, '0');
    const title = input({ maxlength: 100, value: ev?.title || `Сессия ${nextN}` });
    const date = input({ type: 'date', value: dateInputValue(start.getTime()), min: dateInputValue(Date.now()) });
    const time = input({ type: 'time', value: `${p2(start.getHours())}:${p2(start.getMinutes())}` });
    const desc = textarea({ rows: 3, maxlength: 1000, value: ev?.description || '', placeholder: 'Что будет: подземелье под башней. Возьмите кубики!' });
    return formDialog({
      title: ev ? 'Изменить игру' : 'Назначить игру',
      submit: ev ? 'Сохранить' : 'Назначить',
      body: () => [
        field('Название', title),
        h('div', { class: 'tp-edit__pair' }, field('Дата', date), field('Время', time)),
        h('p', { class: 'field__hint' }, 'Игра появится в «Событиях сервера». Кто ответит «Иду», получит напоминание за 15 минут.'),
        field('Описание', desc, { optional: true }),
      ],
      onSubmit: async () => {
        if (!title.value.trim()) fail('Введите название', title);
        const startAt = date.value && time.value ? new Date(`${date.value}T${time.value}`).getTime() : NaN;
        if (!Number.isFinite(startAt)) fail('Укажите дату и время', date);
        const body = { title: title.value.trim(), description: desc.value.trim(), startAt, channelId: ctx.channelId };
        const res = ev
          ? await emitAck('sevent:update', { eventId: ev.id, ...body })
          : await emitAck('sevent:create', { serverId: server.id, tz: TZ, ...body });
        upsertEvent(res.event);
        toastOk(ev ? 'Игра изменена' : 'Игра назначена');
        return true;
      },
    });
  }

  function gameCard() {
    const ev = nextGame(ctx.channelId);
    const master = isMaster();
    if (!ev) {
      return h('section', { class: 'tp-game', 'aria-label': 'Следующая игра', dataset: { game: '' } },
        h('span', { class: 'tp-muted tp-small' }, 'Следующая игра'),
        h('span', { class: 'tp-game__when' }, 'Пока не назначена'),
        h('span', { class: 'tp-muted' }, master ? 'Выберите день и время — друзья отметят, кто придёт.' : 'Мастер ещё не назначил дату.'),
        master ? h('button', { type: 'button', class: 'btn btn--primary tp-game__btn', dataset: { gameSchedule: '1', fk: 'game-schedule' }, onclick: () => scheduleGame() }, icon('i-calendar', 'icon--sm'), 'Назначить игру') : null);
    }
    const server = serverOf(ctx.channelId);
    const going = ev.rsvp?.going || [];
    const answered = new Set([...going, ...(ev.rsvp?.maybe || []), ...(ev.rsvp?.no || [])]);
    const group = new Set([...heroes().map((x) => x.ownerId), v.state.masterId].filter(Boolean));
    const silent = [...group].filter((id) => !answered.has(id));
    let peopleText = `${plural(going.length, 'идёт', 'идут', 'идут')} ${going.length}`;
    if (group.size) peopleText += ` из ${group.size}`;
    if (silent.length) peopleText += ` · ${silent.slice(0, 3).map((id) => userName(id)).join(', ')} ${silent.length === 1 ? 'не ответил' : 'не ответили'}`;
    const live = ev.startAt <= Date.now();
    return h('section', { class: `tp-game${live ? ' is-live' : ''}`, 'aria-label': 'Следующая игра', dataset: { game: ev.id } },
      h('span', { class: 'tp-muted tp-small' }, live ? 'Игра идёт сейчас' : `Следующая игра · ${fmtRel(ev.startAt)}`),
      h('span', { class: 'tp-game__when' }, fmtGameDate(ev.startAt)),
      h('span', { class: 'tp-game__title' }, ev.title),
      ev.description ? h('span', { class: 'tp-small tp-muted tp-game__desc' }, ev.description) : null,
      h('div', { class: 'tp-game__people' },
        going.length ? h('span', { class: 'tp-avatars' }, going.slice(0, 6).map((id) => {
          const u = findUser(id, server) || { id, username: '?' };
          const a = avatar(u, 'sm');
          a.title = displayName(u);
          return a;
        })) : null,
        h('span', { class: 'tp-small tp-muted', dataset: { going: String(going.length) } }, peopleText)),
      h('div', { class: 'tp-game__rsvp', role: 'group', 'aria-label': 'Ваш ответ' },
        h('button', {
          type: 'button', class: `btn ${ev.me === 'going' ? 'btn--primary' : ''} tp-game__btn`, 'aria-pressed': String(ev.me === 'going'),
          dataset: { rsvp: 'going', fk: 'rsvp-going' }, onclick: () => rsvp(ev, 'going'),
        }, ev.me === 'going' ? icon('i-check', 'icon--sm') : null, 'Иду'),
        h('button', {
          type: 'button', class: `btn btn--ghost tp-game__btn${ev.me === 'no' ? ' is-on' : ''}`, 'aria-pressed': String(ev.me === 'no'),
          dataset: { rsvp: 'no', fk: 'rsvp-no' }, onclick: () => rsvp(ev, 'no'),
        }, 'Не смогу')),
      ev.canManage || master ? h('div', { class: 'tp-game__manage' },
        ev.canManage ? h('button', { type: 'button', class: 'btn btn--ghost btn--sm', dataset: { gameEdit: ev.id }, onclick: () => scheduleGame(ev) }, icon('i-pencil', 'icon--sm'), 'Изменить') : null,
        master ? h('button', { type: 'button', class: 'btn btn--ghost btn--sm', dataset: { gameSchedule: '1' }, onclick: () => scheduleGame() }, icon('i-plus', 'icon--sm'), 'Ещё игра') : null) : null);
  }

  /* ---------- в прошлой серии ---------- */
  function editRecap() {
    const r = camp().recap || {};
    const title = input({ maxlength: 80, value: r.title || '', placeholder: `Сессия ${sessions()[0]?.n || 1}` });
    const text = textarea({ rows: 7, maxlength: 4000, value: r.text || '', placeholder: 'Герои отбили засаду у моста и вышли к старой крепости…' });
    const xp = input({ type: 'number', min: 0, max: 1000000, inputmode: 'numeric', value: r.xp || '' });
    const loot = textarea({ rows: 3, maxlength: 2000, value: (r.loot || []).join('\n'), placeholder: 'кольцо с вороном\n120 зм' });
    return formDialog({
      title: 'В прошлой серии',
      body: () => [
        field('Заголовок', title, { optional: true }),
        field('Что было', text, { hint: 'Пара абзацев, чтобы все вспомнили, на чём остановились.' }),
        field('Опыт каждому', xp, { optional: true }),
        field('Добыча', loot, { optional: true, hint: 'По строке на находку.' }),
      ],
      onSubmit: async () => {
        const list = loot.value.split('\n').map((s) => s.trim()).filter(Boolean);
        if (list.length > 20) fail('Добычи слишком много: не больше 20 строк', loot);
        if (list.some((s) => s.length > 80)) fail('Строка добычи длиннее 80 символов', loot);
        await ctx.cmd('table:campaign:save', { recap: { title: title.value.trim(), text: text.value.trim(), xp: clamp(num(xp.value, 0), 0, 1000000), loot: list } });
        return true;
      },
    });
  }

  function recapCard() {
    const r = camp().recap || {};
    const has = r.text || r.title || r.xp || r.loot?.length;
    const aside = h('span', { class: 'tp-card__aside' },
      h('span', { class: 'tp-small tp-muted' }, 'пишет мастер'),
      isMaster() ? h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Изменить «В прошлой серии»', title: 'Изменить', dataset: { recapEdit: '1', fk: 'recap-edit' }, onclick: editRecap }, icon('i-pencil')) : null);
    return card('В прошлой серии', { cls: 'tp-recap', aside },
      has ? [
        r.title ? h('h3', { class: 'tp-card__sub' }, r.title) : null,
        r.text ? h('div', { class: 'tp-text' }, r.text.split(/\n{2,}|\n/).filter(Boolean).map((p) => h('p', null, p))) : null,
        (r.xp || r.loot?.length) ? h('div', { class: 'tp-chips' },
          r.xp ? h('span', { class: 'tp-chip tp-chip--accent' }, `Опыт: +${r.xp} каждому`) : null,
          r.loot?.length ? h('span', { class: 'tp-chip tp-chip--star' }, `Добыча: ${r.loot.join(', ')}`) : null) : null,
      ] : empty(isMaster() ? 'Напишите, что было в прошлый раз, — игрокам будет проще вспомнить.' : 'Мастер ещё не написал, что было в прошлый раз.'));
  }

  /* ---------- группа ---------- */
  function groupCard() {
    const list = heroes();
    const meId = myId();
    const sorted = [...list].sort((a, b) => (b.ownerId === meId) - (a.ownerId === meId));
    return card('Группа', { cls: 'tp-party' },
      v.state.masterId ? h('div', { class: 'tp-party__row tp-party__row--master' },
        h('span', { class: 'tp-portrait tp-portrait--sm tp-portrait--master', 'aria-hidden': 'true' }, icon('i-crown', 'icon--sm')),
        h('span', { class: 'tp-party__text' }, h('span', { class: 'tp-party__name' }, userName(v.state.masterId)), h('span', { class: 'tp-small tp-muted' }, 'мастер, ведёт игру'))) : null,
      sorted.map((x) => h('div', { class: 'tp-party__row', dataset: { heroId: x.id } },
        portrait(x, 'sm'),
        h('span', { class: 'tp-party__text' },
          h('span', { class: 'tp-party__name' }, x.name),
          h('span', { class: 'tp-small tp-muted' }, [x.race?.toLowerCase(), x.cls ? `${x.cls.toLowerCase()} ${x.level || 1} ур.` : null].filter(Boolean).join(', ') + ` · ${userName(x.ownerId)}`)),
        h('button', { type: 'button', class: 'btn btn--ghost btn--sm', 'aria-label': `Лист героя ${x.name}`, dataset: { heroOpen: x.id }, onclick: () => ctx.openTab('heroes', { heroId: x.id }) }, 'Лист'))),
      list.length ? null : empty('Героев пока нет.'),
      h('button', { type: 'button', class: 'tp-dashed', dataset: { heroCreate: '1' }, onclick: () => ctx.openTab('heroes', { create: true }) }, 'Новый игрок? Создать героя'));
  }

  /* ---------- мир кампании ---------- */
  function editWorld(entry = null) {
    const kind = select(KINDS.map(([k, , one]) => [k, one[0].toUpperCase() + one.slice(1)]), entry?.kind || (v.worldKind !== 'all' ? v.worldKind : 'npc'));
    const name = input({ maxlength: 60, value: entry?.name || '' });
    const text = textarea({ rows: 5, maxlength: 2000, value: entry?.text || '', placeholder: 'Кузнец из Ольховки, друг группы. Знает про подземный ход.' });
    return formDialog({
      title: entry ? 'Изменить запись' : 'Новая запись мира',
      body: () => [
        field('Кто или что это', kind),
        field('Название', name),
        field('Описание', text, { optional: true, hint: 'Видят все за столом — тайное держите в заметках мастера.' }),
      ],
      onSubmit: async () => {
        if (!name.value.trim()) fail('Введите название', name);
        const e = { kind: kind.value, name: name.value.trim(), text: text.value.trim() };
        if (entry) e.id = entry.id;
        await ctx.cmd('table:world:save', { entry: e });
        return true;
      },
    });
  }

  async function removeWorld(entry) {
    const yes = await confirmDialog({ title: 'Удалить запись?', text: `«${entry.name}» исчезнет из мира кампании.`, ok: 'Удалить' });
    if (yes) cmd('table:world:delete', { id: entry.id });
  }

  function worldCard() {
    const all = world();
    const counts = Object.fromEntries(KINDS.map(([k]) => [k, all.filter((e) => e.kind === k).length]));
    const kinds = KINDS.filter(([k]) => counts[k]);
    if (v.worldKind !== 'all' && !counts[v.worldKind]) v.worldKind = 'all';
    const list = v.worldKind === 'all' ? all : all.filter((e) => e.kind === v.worldKind);
    const master = isMaster();
    return card('Мир кампании', {
      cls: 'tp-world',
      aside: master ? h('button', { type: 'button', class: 'btn btn--sm', dataset: { worldAdd: '1', fk: 'world-add' }, onclick: () => editWorld() }, icon('i-plus', 'icon--sm'), 'Добавить') : null,
    },
    kinds.length > 1 ? h('div', { class: 'tp-filter', role: 'group', 'aria-label': 'Показать' },
      [['all', `Все · ${all.length}`], ...kinds.map(([k, many]) => [k, `${many} · ${counts[k]}`])].map(([k, label]) => h('button', {
        type: 'button', class: `tp-filter__btn${v.worldKind === k ? ' is-on' : ''}`, 'aria-pressed': String(v.worldKind === k),
        dataset: { worldKind: k, fk: `wk-${k}` }, onclick: () => { v.worldKind = k; render(); },
      }, label))) : null,
    list.length ? h('div', { class: 'tp-world__list' }, list.map((e) => h('article', { class: `tp-world__item tp-world__item--${e.kind}`, dataset: { worldId: e.id } },
      h('div', { class: 'tp-world__top' },
        h('span', { class: 'tp-world__name' }, e.name),
        h('span', { class: `tp-kind tp-kind--${e.kind}` }, KIND_ONE[e.kind] || e.kind),
        master ? h('span', { class: 'tp-world__tools' },
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Изменить: ${e.name}`, title: 'Изменить', dataset: { worldEdit: e.id }, onclick: () => editWorld(e) }, icon('i-pencil')),
          h('button', { type: 'button', class: 'icon-btn icon-btn--danger', 'aria-label': `Удалить: ${e.name}`, title: 'Удалить', dataset: { worldDelete: e.id }, onclick: () => removeWorld(e) }, icon('i-trash'))) : null),
      e.text ? h('p', { class: 'tp-world__text' }, e.text) : null)))
      : empty(master ? 'Добавьте злодеев, союзников, места и предметы — игроки увидят их здесь.' : 'Мастер пока ничего не рассказал о мире.'));
  }

  /* ---------- сессии ---------- */
  function editSession(s = null) {
    const n = input({ type: 'number', min: 1, max: 9999, inputmode: 'numeric', value: s?.n ?? (sessions()[0]?.n || 0) + 1 });
    const title = input({ maxlength: 80, value: s?.title || '', placeholder: 'Крепость на холме' });
    const date = input({ type: 'date', value: s?.date || dateInputValue(Date.now()) });
    const summary = textarea({ rows: 6, maxlength: 4000, value: s?.summary || '' });
    return formDialog({
      title: s ? `Сессия ${s.n}` : 'Новая сессия',
      body: () => [
        h('div', { class: 'tp-edit__pair' }, field('Номер', n), field('Дата', date, { optional: true })),
        field('Название', title),
        field('Кратко', summary, { optional: true, hint: 'Что случилось за игру.' }),
      ],
      onSubmit: async () => {
        if (!title.value.trim()) fail('Введите название сессии', title);
        const body = { n: clamp(num(n.value, 1), 1, 9999), title: title.value.trim(), date: date.value || null, summary: summary.value.trim() };
        if (s) body.id = s.id;
        await ctx.cmd('table:session:save', { session: body });
        return true;
      },
    });
  }

  async function removeSession(s) {
    const yes = await confirmDialog({ title: 'Удалить сессию?', text: `«${s.n}. ${s.title}» исчезнет из истории кампании.`, ok: 'Удалить' });
    if (yes) cmd('table:session:delete', { id: s.id });
  }

  function sessionsCard() {
    const all = sessions();
    const shown = v.allSessions ? all : all.slice(0, SESSIONS_SHOWN);
    const master = isMaster();
    return card('Все сессии', {
      cls: 'tp-sessions',
      aside: master ? h('button', { type: 'button', class: 'btn btn--sm', dataset: { sessionAdd: '1', fk: 'session-add' }, onclick: () => editSession() }, icon('i-plus', 'icon--sm'), 'Добавить') : null,
    },
    shown.length ? h('ul', { class: 'tp-sessions__list' }, shown.map((s) => {
      const det = h('details', { class: 'tp-session', dataset: { sessionId: s.id }, open: v.open.has(s.id) },
        h('summary', { class: 'tp-session__row' },
          h('span', { class: 'tp-session__n' }, String(s.n ?? '')),
          h('span', { class: 'tp-session__title' }, s.title || 'Без названия'),
          h('span', { class: 'tp-small tp-muted' }, s.date ? shortDate(s.date) : '')),
        h('div', { class: 'tp-session__body' },
          s.summary ? h('p', { class: 'tp-session__summary' }, s.summary) : h('p', { class: 'tp-small tp-muted' }, 'Кратко не записано.'),
          master ? h('div', { class: 'tp-session__tools' },
            h('button', { type: 'button', class: 'btn btn--ghost btn--sm', dataset: { sessionEdit: s.id }, onclick: () => editSession(s) }, icon('i-pencil', 'icon--sm'), 'Изменить'),
            h('button', { type: 'button', class: 'btn btn--ghost btn--sm tp-danger-text', dataset: { sessionDelete: s.id }, onclick: () => removeSession(s) }, icon('i-trash', 'icon--sm'), 'Удалить')) : null));
      det.addEventListener('toggle', () => { if (det.open) v.open.add(s.id); else v.open.delete(s.id); });
      return h('li', null, det);
    })) : empty(master ? 'Записывайте сюда каждую игру: номер, название и пару слов.' : 'Сессий пока нет.'),
    all.length > SESSIONS_SHOWN ? h('button', {
      type: 'button', class: 'btn btn--ghost tp-more', dataset: { sessionsMore: '1', fk: 'sessions-more' },
      onclick: () => { v.allSessions = !v.allSessions; render(); },
    }, v.allSessions ? 'Свернуть' : `Показать ещё ${all.length - SESSIONS_SHOWN}`) : null);
  }

  /* ---------- отрисовка ---------- */
  function render() {
    keepFocus(root, () => root.replaceChildren(
      headCard(),
      h('div', { class: 'tp-camp-grid' }, recapCard(), groupCard(), worldCard(), sessionsCard())));
  }

  const offEvents = watchEvents(() => {
    const old = root.querySelector('.tp-game');
    if (old) keepFocus(root, () => old.replaceWith(gameCard()));
  });
  // «через 2 ч» и «идёт сейчас» — раз в минуту
  const timer = setInterval(() => { const old = root.querySelector('.tp-game'); if (old && !old.contains(document.activeElement)) old.replaceWith(gameCard()); }, 60_000);

  render();
  return {
    update(state) { if (state) v.state = state; render(); },
    destroy() { offEvents(); clearInterval(timer); root.remove(); },
  };
}
