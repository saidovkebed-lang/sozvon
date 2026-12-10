// «Стол»: вид голосового канала с table: true (секция #table-view). Шапка с названием кампании и мастером,
// вкладки «Игра / Герои / Кампания / Мастерская / Видео», значок боя, нижняя панель голоса.
// «Игра» — game.js; «Герои», «Кампания», «Мастерская» — отдельные модули (подключаются при первом открытии):
//   mount(container, ctx) → { update(state, opts?), destroy() }
//   ctx = { channelId, state, tabOpts, cmd(name, payload), openTab(name, opts?) }
// «Видео» — обычная сцена голосового канала (#voice-view переносится внутрь вкладки), чтобы ничего из голоса не потерялось.
import { $, h, icon, setIcon, displayName, lsGet, lsSet } from '../util.js';
import { state, subscribe, notify, getChannel, getServer, findUser } from '../state.js';
import { can } from '../perms.js';
import { joinVoice, leaveVoice, toggleMute, toggleDeafen } from '../voice/voice.js';
import { toast } from '../ui/toasts.js';
import { openTable, closeTable, getTable, onTable, tableCmd } from './store.js';
import * as gameTab from './game.js';
import { myHeroes } from './common.js';

const TABS = [
  { id: 'game', title: 'Игра' },
  { id: 'heroes', title: 'Герои', load: () => import('./heroes.js') },
  { id: 'campaign', title: 'Кампания', load: () => import('./campaign.js') },
  { id: 'master', title: 'Мастерская', load: () => import('./master.js'), masterOnly: true },
  { id: 'video', title: 'Видео' },
];
const TAB_IDS = TABS.map((t) => t.id);
const TAB_KEY = 'sozvon.table.tab';

const el = {};
let cur = null; // { channelId, state, tab, panes: Map(id → {el, inst, loading, opts}), offs, error }
let lastSidebarSig = '';

/** Открытый сейчас стол (для других модулей): channelId или null */
export const currentTableId = () => cur?.channelId || null;

const isTableChannel = (ch) => ch?.type === 'voice' && ch.table === true;
const inMyVoice = () => !!cur && state.myVoice?.channelId === cur.channelId;

function rememberedTab(channelId) {
  try {
    const v = JSON.parse(lsGet(TAB_KEY, '{}'))?.[channelId];
    return TAB_IDS.includes(v) ? v : 'game';
  } catch { return 'game'; }
}
function rememberTab(channelId, tab) {
  let all = {};
  try { all = JSON.parse(lsGet(TAB_KEY, '{}')) || {}; } catch { /* */ }
  all[channelId] = tab;
  const keys = Object.keys(all);
  if (keys.length > 30) delete all[keys[0]];
  lsSet(TAB_KEY, JSON.stringify(all));
}

/* ---------------------------------------------------------------- каркас -- */
function build() {
  const root = $('#table-view');
  el.root = root;
  el.name = h('h2', { class: 'tview__name', id: 'table-name' }, 'Стол');
  el.sub = h('span', { class: 'tview__sub', id: 'table-sub' });
  el.tabs = h('div', { class: 'tview__tabs', role: 'tablist', 'aria-label': 'Разделы стола' },
    TABS.map((t) => h('button', {
      type: 'button', class: 'tview__tab', role: 'tab', id: `table-tab-${t.id}`,
      'aria-selected': 'false', 'aria-controls': `table-pane-${t.id}`, tabindex: '-1',
      dataset: { tab: t.id }, hidden: !!t.masterOnly,
    }, t.title)));
  el.combat = h('span', { class: 'tview__combat', id: 'table-combat', hidden: true });
  // мастер ушёл с сервера — участник с правом «Управлять каналами» может взять роль себе, иначе стол без мастера
  el.takeMaster = h('button', { type: 'button', class: 'btn btn--ghost btn--sm tview__take', id: 'table-take-master', hidden: true }, 'Стать мастером');
  el.takeMaster.addEventListener('click', async () => {
    if (!cur || !state.user) return;
    el.takeMaster.disabled = true;
    try { await tableCmd('table:master:set', { channelId: cur.channelId, userId: state.user.id }); toast('Теперь вы мастер этого стола', '', 3000); }
    catch (e) { toast(e.message || 'Не получилось'); }
    finally { el.takeMaster.disabled = false; }
  });
  el.head = h('header', { class: 'tview__head' },
    h('div', { class: 'tview__title' }, el.name, el.sub, el.takeMaster),
    h('nav', { class: 'tview__nav', 'aria-label': 'Разделы стола' }, el.tabs),
    el.combat);
  el.body = h('div', { class: 'tview__body', id: 'table-body' });
  el.panes = {};
  for (const t of TABS) {
    el.panes[t.id] = h('div', {
      class: `tview__pane tview__pane--${t.id}`, id: `table-pane-${t.id}`, role: 'tabpanel',
      'aria-labelledby': `table-tab-${t.id}`, hidden: true, dataset: { pane: t.id },
    });
    el.body.append(el.panes[t.id]);
  }
  el.status = h('div', { class: 'tview__status', role: 'status', hidden: true });
  el.body.append(el.status);

  // нижняя панель: микрофон, звук, «Мой герой», выйти / сесть за стол
  const ctl = (id, ic, label) => h('button', { type: 'button', class: 'ctrl tview__ctrl', id, 'aria-label': label, title: label, 'aria-pressed': 'false' }, icon(ic));
  el.mute = ctl('table-mute', 'i-mic', 'Выключить микрофон');
  el.deafen = ctl('table-deafen', 'i-headphones', 'Выключить звук');
  el.myHero = h('button', { type: 'button', class: 'btn tview__pill', id: 'table-my-hero' }, icon('i-user'), 'Мой герой');
  el.leave = h('button', { type: 'button', class: 'btn btn--danger tview__pill', id: 'table-leave' }, icon('i-phone-off'), 'Выйти из-за стола');
  el.sit = h('button', { type: 'button', class: 'btn btn--primary tview__pill', id: 'table-sit' }, icon('i-volume'), 'Сесть за стол');
  el.bar = h('footer', { class: 'tview__bar', id: 'table-bar' },
    el.mute, el.deafen, el.myHero, h('span', { class: 'tview__spacer' }), el.sit, el.leave);

  root.replaceChildren(el.head, el.body, el.bar);

  el.tabs.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (b) showTab(b.dataset.tab);
  });
  el.tabs.addEventListener('keydown', (e) => {
    const list = [...el.tabs.querySelectorAll('[data-tab]:not([hidden])')];
    const i = list.indexOf(document.activeElement);
    if (i < 0) return;
    let j = null;
    if (e.key === 'ArrowRight') j = (i + 1) % list.length;
    else if (e.key === 'ArrowLeft') j = (i - 1 + list.length) % list.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = list.length - 1;
    if (j == null) return;
    e.preventDefault();
    list[j].focus();
    showTab(list[j].dataset.tab);
  });
  el.mute.addEventListener('click', toggleMute);
  el.deafen.addEventListener('click', toggleDeafen);
  el.myHero.addEventListener('click', () => {
    const mine = myHeroes(cur?.state);
    showTab('heroes', mine.length ? { heroId: mine[0].id } : undefined);
  });
  el.leave.addEventListener('click', () => leaveVoice());
  el.sit.addEventListener('click', () => {
    if (!cur) return;
    const ch = getChannel(cur.channelId);
    const srv = ch && getServer(ch.serverId);
    if (srv && !can(srv, 'CONNECT', ch.id)) { toast('Нет права подключаться к этому каналу', '', 3000); return; }
    joinVoice(cur.channelId);
  });
}

/* ---------------------------------------------------------------- вход / выход -- */
function sync() {
  const ch = getChannel();
  const want = isTableChannel(ch) ? ch.id : null;
  if (cur && (cur.channelId !== want || cur.closed)) leave(); // сервер закрыл стол (пометку сняли и вернули) — открыть заново
  if (want && !cur) enter(want);
  if (cur) { paintHead(); paintBar(); }
}

function enter(channelId) {
  cur = { channelId, state: getTable(channelId), tab: rememberedTab(channelId), panes: new Map(), offs: [], error: null };
  const me = cur;
  cur.offs.push(onTable(channelId, (st) => { if (cur === me) applyState(st); }));
  moveVoiceBack();
  for (const t of TABS) { el.panes[t.id].replaceChildren(); el.panes[t.id].hidden = true; }
  setStatus('Открываю стол…');
  showTab(cur.tab);
  openTable(channelId)
    .then((st) => { if (cur === me) applyState(st); })
    .catch((e) => { if (cur === me) showError(e); });
}

function leave() {
  if (!cur) return;
  const c = cur;
  moveVoiceBack();
  for (const p of c.panes.values()) {
    try { p.inst?.destroy?.(); } catch (e) { console.warn('[table]', e); }
  }
  c.offs.forEach((off) => off());
  closeTable(c.channelId);
  cur = null;
  for (const t of TABS) { el.panes[t.id].replaceChildren(); el.panes[t.id].hidden = true; }
  closeHandout();
  setStatus(null);
  if (lastSidebarSig) { lastSidebarSig = ''; notify('table'); }
}

function setStatus(text, retry = false) {
  el.status.hidden = !text;
  if (!text) { el.status.replaceChildren(); return; }
  el.status.replaceChildren(h('p', null, text));
  if (retry) el.status.append(h('button', { type: 'button', class: 'btn btn--primary', onclick: retryOpen }, 'Повторить'));
}

function showError(e) {
  cur.error = e;
  setStatus(`Не удалось открыть стол: ${e?.message || 'ошибка'}`, true);
  for (const t of TABS) if (t.id !== 'video') el.panes[t.id].hidden = true;
}

function retryOpen() {
  if (!cur) return;
  const me = cur;
  cur.error = null;
  setStatus('Открываю стол…');
  openTable(me.channelId)
    .then((st) => { if (cur === me) applyState(st); })
    .catch((e) => { if (cur === me) showError(e); });
}

/* ---------------------------------------------------------------- состояние -- */
function applyState(st) {
  if (!cur) return;
  if (!st) {
    cur.closed = true;
    for (const t of TABS) if (t.id !== 'video') el.panes[t.id].hidden = true;
    setStatus('Стол сейчас недоступен');
    return;
  }
  cur.state = st;
  cur.error = null;
  setStatus(null);
  paintHead();
  paintBar();
  if (!st.me?.isMaster) {
    // роль мастера ушла: мастерскую — разобрать (в ней осталось скрытое), вкладку — сменить; остальное обновить как обычно
    const mp = cur.panes.get('master');
    if (mp) {
      try { mp.inst?.destroy(); } catch (e) { console.warn('[table] master', e); }
      cur.panes.delete('master');
      el.panes.master.replaceChildren();
    }
    if (cur.tab === 'master') showTab('game');
  }
  for (const [id, p] of cur.panes) {
    if (p.inst) { try { p.inst.update(st); } catch (e) { console.warn('[table]', id, e); } }
  }
  ensurePane(cur.tab); // открытая вкладка ждала состояния — смонтировать
  if (cur.error === null) for (const t of TABS) el.panes[t.id].hidden = t.id !== cur.tab;
  paintHandout(st);
  // подписи «мастер» / имя героя у участников голоса в боковой панели
  const sig = JSON.stringify([cur.channelId, st.masterId, (st.heroes || []).map((x) => [x.ownerId, x.name])]);
  if (sig !== lastSidebarSig) { lastSidebarSig = sig; notify('table'); }
}

function paintHead() {
  if (!cur) return;
  const st = cur.state;
  const ch = getChannel(cur.channelId);
  el.name.textContent = st?.campaign?.title || ch?.name || 'Стол';
  const master = st?.masterId ? findUser(st.masterId) : null;
  const srv = ch && getServer(ch.serverId);
  const masterHere = !!st?.masterId && !!srv?.members?.some((m) => m.id === st.masterId);
  const parts = [];
  if (master && masterHere) parts.push(`Мастер: ${displayName(master)}`);
  else if (st) parts.push('Мастера нет');
  el.takeMaster.hidden = !(st?.me?.canManage && !st.me.isMaster && !masterHere);
  if (st?.campaign?.tagline) parts.push(st.campaign.tagline);
  el.sub.textContent = parts.join(' · ');
  const isM = !!st?.me?.isMaster;
  for (const b of el.tabs.querySelectorAll('[data-tab]')) {
    const t = TABS.find((x) => x.id === b.dataset.tab);
    b.hidden = !!t.masterOnly && !isM;
  }
  const c = st?.combat;
  el.combat.hidden = !c?.active;
  el.combat.textContent = c?.active ? `Бой · раунд ${c.round || 1}` : '';
}

function paintBar() {
  if (!cur) return;
  const inThis = inMyVoice();
  el.sit.hidden = inThis;
  el.leave.hidden = !inThis;
  const ch = getChannel(cur.channelId);
  const srv = ch && getServer(ch.serverId);
  el.sit.disabled = !!srv && !can(srv, 'CONNECT', ch.id);
  el.sit.title = el.sit.disabled ? 'Нет права подключаться к этому каналу' : 'Подключиться к голосу стола';
  const muted = state.muted || state.deafened || state.serverMuted || state.serverDeafened;
  const deaf = state.deafened || state.serverDeafened;
  el.mute.classList.toggle('is-on', !!muted);
  el.mute.setAttribute('aria-pressed', String(!!muted));
  el.mute.setAttribute('aria-label', muted ? 'Включить микрофон' : 'Выключить микрофон');
  el.mute.title = state.serverMuted ? 'Микрофон отключён модератором' : 'Микрофон';
  setIcon(el.mute.querySelector('svg'), muted ? 'i-mic-off' : 'i-mic');
  el.deafen.classList.toggle('is-on', !!deaf);
  el.deafen.setAttribute('aria-pressed', String(!!deaf));
  el.deafen.setAttribute('aria-label', deaf ? 'Включить звук' : 'Выключить звук');
  setIcon(el.deafen.querySelector('svg'), deaf ? 'i-headphones-off' : 'i-headphones');
  el.myHero.hidden = !cur.state || !!cur.state.me?.isMaster && !myHeroes(cur.state).length;
  el.bar.hidden = cur.tab === 'video';
}

/* ---------------------------------------------------------------- вкладки -- */
export function showTab(name, opts) {
  if (!cur) return;
  if (!TAB_IDS.includes(name)) name = 'game';
  if (name === 'master' && cur.state && !cur.state.me?.isMaster) name = 'game';
  cur.tab = name;
  rememberTab(cur.channelId, name);
  for (const b of el.tabs.querySelectorAll('[data-tab]')) {
    const on = b.dataset.tab === name;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
    b.classList.toggle('is-active', on);
  }
  for (const t of TABS) el.panes[t.id].hidden = t.id !== name || (!!cur.error && t.id !== 'video');
  el.root.dataset.tab = name;
  if (name === 'video') moveVoiceIn(); else moveVoiceBack();
  ensurePane(name, opts);
  paintBar();
  el.tabs.querySelector(`[data-tab="${name}"]`)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}

function makeCtx(id, opts) {
  const channelId = cur.channelId;
  return {
    channelId,
    state: cur.state,
    tabOpts: opts || null,
    cmd: (name, payload) => tableCmd(name, { ...(payload || {}), channelId }),
    openTab: (name, o) => { if (cur?.channelId === channelId) showTab(name, o); },
  };
}

function ensurePane(id, opts) {
  if (!cur || id === 'video') return;
  let p = cur.panes.get(id);
  if (p?.inst) {
    if (opts) { try { p.inst.update(cur.state, opts); } catch (e) { console.warn('[table]', id, e); } }
    return;
  }
  if (!p) { p = { el: el.panes[id], inst: null, loading: false, opts: null }; cur.panes.set(id, p); }
  if (opts) p.opts = opts;
  if (!cur.state || p.loading) return; // смонтируем, когда придёт состояние / загрузится модуль
  const def = TABS.find((t) => t.id === id);
  const me = cur;
  const mountWith = (mod) => {
    if (cur !== me || cur.panes.get(id) !== p) return;
    const o = p.opts;
    p.opts = null;
    try {
      p.inst = mod.mount(p.el, makeCtx(id, o));
    } catch (e) {
      console.warn('[table] mount', id, e);
      stub(p.el, def.title);
    }
  };
  if (!def.load) { mountWith(gameTab); return; }
  p.loading = true;
  p.el.replaceChildren(h('p', { class: 'tview__loading' }, 'Загрузка…'));
  def.load().then((mod) => {
    p.loading = false;
    if (cur !== me) return;
    p.el.replaceChildren();
    if (typeof mod?.mount !== 'function') { stub(p.el, def.title); return; }
    mountWith(mod);
  }).catch((e) => {
    p.loading = false;
    console.warn('[table] модуль вкладки не загрузился:', id, e?.message);
    if (cur === me) stub(p.el, def.title);
  });
}

function stub(box, title) {
  box.replaceChildren(h('div', { class: 'tview__stub' },
    icon('i-d20', 'icon--lg'),
    h('h3', null, `${title} — скоро`),
    h('p', null, 'Этот раздел стола ещё в работе. Пока можно играть на вкладке «Игра».')));
}

/* ---------------------------------------------------------------- «Видео» -- */
function moveVoiceIn() {
  const vv = $('#voice-view');
  const pane = el.panes.video;
  if (vv.parentElement !== pane) pane.append(vv);
  vv.hidden = false;
  notify('nav'); // сцена перерисуется (плитки, «Подключиться»)
}

function moveVoiceBack() {
  const vv = $('#voice-view');
  if (!vv || vv.parentElement === $('#main')) return;
  $('#main').insertBefore(vv, el.root);
  const ch = getChannel();
  vv.hidden = !(ch?.type === 'voice') || isTableChannel(ch);
}

/* ---------------------------------------------------------------- раздатка -- */
let handoutDlg = null;
let handoutKey = null;     // показанная сейчас
let handoutClosed = null;  // закрытая у себя (не открывать снова, пока мастер не покажет заново)

function paintHandout(st) {
  const s = st?.shown;
  if (!s?.url) { closeHandout(); handoutClosed = null; return; }
  const key = `${s.id}:${s.at || ''}`;
  if (key === handoutKey || key === handoutClosed) return;
  openHandout(s, key);
}

function openHandout(s, key) {
  if (!handoutDlg) {
    handoutDlg = h('dialog', { class: 'modal thandout', id: 'table-handout', 'aria-labelledby': 'table-handout-title' });
    handoutDlg.addEventListener('click', (e) => {
      if (e.target.closest('[data-close]')) { handoutDlg.close(); return; }
      if (e.target === handoutDlg) {
        const r = handoutDlg.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) handoutDlg.close();
      }
    });
    handoutDlg.addEventListener('close', () => { if (handoutKey) handoutClosed = handoutKey; handoutKey = null; });
    document.body.append(handoutDlg);
  }
  handoutKey = key;
  const title = s.title || 'Раздатка';
  handoutDlg.replaceChildren(
    h('div', { class: 'modal__header' },
      h('h3', { id: 'table-handout-title' }, title),
      h('button', { type: 'button', class: 'icon-btn', 'data-close': '', 'aria-label': 'Закрыть' }, icon('i-close'))),
    h('div', { class: 'thandout__body' },
      h('img', { class: 'thandout__img', src: s.url, alt: title }),
      h('p', { class: 'thandout__note' }, 'Мастер показал всем за столом')),
    h('div', { class: 'modal__footer' }, h('button', { type: 'button', class: 'btn btn--primary', 'data-close': '' }, 'Закрыть')));
  if (!handoutDlg.open) {
    try { handoutDlg.showModal(); } catch { handoutDlg.setAttribute('open', ''); }
  }
}

function closeHandout() {
  if (handoutDlg?.open) { handoutKey = null; handoutDlg.close(); }
  handoutKey = null;
}

/* ---------------------------------------------------------------- старт -- */
export function initTable() {
  build();
  subscribe(['nav', 'servers'], sync);
  subscribe(['voice', 'me', 'presence', 'profile'], () => { if (cur) { paintBar(); paintHead(); } });
  sync();
}
