// «Remote Play» — интерфейс (логика и проверки — voice/remote-play.js, docs/REMOTE-PLAY.md).
// Стример: ненавязчивое окно запроса, панель «Управляют: …» с «Отключить»/«Отключить всех», подсказки
// про горячую клавишу и драйвер ViGEmBus. Гость: бейдж «Вы управляете (…)» и «Вернуть управление».
// На плитке трансляции: «🎮 Имя играет» (всем), у гостя — «Попросить управление» и состояние захвата.
// Всё, что гостю нужно в полноэкранном просмотре, — на самой плитке (вне неё в fullscreen ничего не видно).
import { h, icon } from '../util.js';
import { state, subscribe } from '../state.js';
import {
  host, guest, grant, deny, revoke, revokeAll, requestControl, returnControl, memberName, mouseMode, setMouseMode,
  endCapture, MODE_LABEL,
} from '../voice/remote-play.js';

let dock = null;
let dockSig = '';

const myChannelMembers = () => (state.myVoice ? state.voice[state.myVoice.channelId] || [] : []);

/** Кто управляет игрой стримера hostSocketId: имена гостей по слотам */
function playersOf(hostSocketId, members) {
  return members.filter((m) => m.playing?.host === hostSocketId)
    .sort((a, b) => (a.playing.slot ?? 0) - (b.playing.slot ?? 0))
    .map((m) => memberName(m.socketId));
}

function card(cls, ...children) {
  return h('div', { class: `rp-card ${cls}`, role: 'region' }, ...children);
}

function requestCard(id) {
  const name = memberName(id);
  const busy = (on) => el.querySelectorAll('button').forEach((b) => { b.disabled = on; });
  const act = async (mode) => {
    busy(true);
    const ok = await grant(id, mode);
    if (!ok && el.isConnected) busy(false);
  };
  const el = card('rp-ask',
    h('div', { class: 'rp-card__title' }, icon('i-gamepad', 'icon--sm'), h('span', null, `${name} просит управление вашей игрой`)),
    h('div', { class: 'rp-ask__actions' },
      h('button', { type: 'button', class: 'btn btn--primary btn--sm rp-ask__pad', onclick: () => act('gamepad') }, 'Только геймпад'),
      h('button', { type: 'button', class: 'btn btn--sm rp-ask__full', onclick: () => act('full') }, 'Геймпад + клавиатура и мышь'),
      h('button', { type: 'button', class: 'btn btn--ghost btn--sm rp-ask__deny', onclick: () => deny(id) }, 'Отказать')),
    h('p', { class: 'rp-card__hint rp-card__hint--warn' }, '«Клавиатура и мышь»: гость сможет нажимать клавиши и двигать мышь на вашем компьютере.'));
  el.dataset.socketId = id;
  el.setAttribute('aria-label', `Запрос управления от ${name}`);
  return el;
}

function hostPanel() {
  const rows = [...host.guests].sort((a, b) => a[1].slot - b[1].slot).map(([id, g]) => h('li', { class: 'rp-host__guest', dataset: { socketId: id, slot: String(g.slot) } },
    h('span', { class: 'rp-host__who' },
      h('span', { class: 'rp-host__name' }, memberName(id)),
      h('span', { class: 'rp-host__mode' }, ` (${MODE_LABEL[g.mode]})`)),
    h('button', { type: 'button', class: 'btn btn--ghost btn--sm rp-host__revoke', onclick: () => revoke(id) }, 'Отключить')));
  const info = host.info || {};
  return card('rp-host',
    h('div', { class: 'rp-card__title' }, icon('i-gamepad', 'icon--sm'), h('span', null, 'Управляют вашей игрой:'),
      h('span', { class: 'rp-card__count' }, `${host.guests.size} из 4`)),
    h('ul', { class: 'rp-host__list' }, rows),
    info.gamepad === false ? h('p', { class: 'rp-card__hint rp-card__hint--warn rp-host__vigem' },
      'Для геймпада гостей установите драйвер ViGEmBus (один раз). Клавиатура и мышь работают и без него. ',
      info.vigemUrl ? h('a', { href: info.vigemUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Скачать ViGEmBus') : null) : null,
    h('div', { class: 'rp-card__foot' },
      h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm', id: 'rp-revoke-all', onclick: () => revokeAll() }, 'Отключить всех'),
      info.panicKey ? h('span', { class: 'rp-card__hint rp-host__panic' }, 'Экстренно, даже из игры: ', h('kbd', { class: 'kbd' }, info.panicKey)) : null));
}

function guestBadge() {
  const s = guest.session;
  if (!s) {
    const p = guest.pending;
    return card('rp-guest rp-guest--pending',
      h('div', { class: 'rp-card__title' }, icon('i-gamepad', 'icon--sm'), h('span', null, `Ждём ответа ${memberName(p.hostSocketId)}…`)),
      h('div', { class: 'rp-card__foot' },
        h('button', { type: 'button', class: 'btn btn--ghost btn--sm rp-guest__leave', onclick: returnControl }, 'Отменить запрос')));
  }
  // компактно: карточка не должна закрывать трансляцию, в которую гость играет (особенно на телефоне)
  const cap = guest.capture;
  const full = s.mode === 'full';
  const el = card('rp-guest',
    h('div', { class: 'rp-card__row' },
      h('div', { class: 'rp-card__title' }, icon('i-gamepad', 'icon--sm'), h('span', null, `Вы управляете (${MODE_LABEL[s.mode]})`)),
      h('button', { type: 'button', class: 'btn btn--sm rp-guest__leave', onclick: returnControl }, 'Вернуть управление')),
    guest.padSeen ? null : h('p', { class: 'rp-card__hint rp-guest__pad-hint' }, 'Нажмите любую кнопку на геймпаде'),
    full ? h('p', { class: 'rp-card__hint rp-guest__kbm' },
      cap ? 'Клавиатура и мышь — в игре · Esc (удерживать) — выйти ' : 'Щёлкните по трансляции — клавиатура и мышь уйдут в игру ',
      h('button', {
        type: 'button', class: 'rp-link rp-guest__mouse',
        title: 'Как в играх — курсор захватывается (движения мыши); курсор — позиция на кадре (меню, стратегии)',
        onclick: () => setMouseMode(mouseMode() === 'absolute' ? 'relative' : 'absolute'),
      }, mouseMode() === 'absolute' ? '· мышь: курсор' : '· мышь: как в играх')) : null);
  el.title = `Игра: ${memberName(s.hostSocketId)}`;
  return el;
}

function renderDock() {
  if (!dock) return;
  const reqs = [...host.requests.keys()];
  const sig = JSON.stringify([
    reqs.map((id) => [id, memberName(id)]),
    [...host.guests].map(([id, g]) => [id, g.mode, g.slot, memberName(id)]), host.info,
    guest.session, guest.pending?.hostSocketId, guest.padSeen, !!guest.capture, mouseMode(),
    guest.session || guest.pending ? memberName((guest.session || guest.pending).hostSocketId) : '',
  ]);
  if (sig === dockSig) return;
  dockSig = sig;
  const parts = reqs.map(requestCard);
  if (host.guests.size) parts.push(hostPanel());
  if (guest.session || guest.pending) parts.push(guestBadge());
  dock.replaceChildren(...parts);
  dock.hidden = !parts.length;
}

/** Подпись состояния Remote Play для плитки (voice-stage.js сравнивает подписи, чтобы не перерисовывать зря) */
export function tileSig(m) {
  const members = myChannelMembers();
  return [
    m.remotePlay ? 1 : 0, playersOf(m.socketId, members).join(','),
    guest.session?.hostSocketId === m.socketId ? `${guest.session.mode}${guest.capture ? '+' : ''}${guest.padSeen ? 'p' : ''}` : '',
    guest.pending?.hostSocketId === m.socketId ? 'w' : '', guest.session ? 's' : '',
  ].join('|');
}

/**
 * Элементы Remote Play на плитке трансляции m (вызывается из fillTile, после очистки бейджей).
 * self — своя трансляция; watching — я смотрю её (видео идёт).
 */
export function decorateScreenTile(el, m, { self, watching, inThis }) {
  const players = playersOf(m.socketId, myChannelMembers());
  if (players.length) {
    el.append(h('span', { class: 'tile__rp tile__rp-cap', title: 'Управляют игрой' },
      `🎮 ${players.join(', ')} ${players.length > 1 ? 'играют' : 'играет'}`));
  }
  if (self || !inThis || !m.streaming || !m.remotePlay) return;
  const s = guest.session;
  const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
  if (s?.hostSocketId === m.socketId) {
    const full = s.mode === 'full';
    el.append(h('div', { class: 'tile__rp tile__rp-me' },
      h('span', { class: 'tile__rp-me-text' }, icon('i-gamepad', 'icon--sm'),
        full ? (guest.capture ? 'Управляете · Esc (удерживать) — выход' : 'Щёлкните по видео, чтобы управлять') : 'Вы управляете (геймпад)'),
      guest.capture ? h('button', { type: 'button', class: 'btn btn--ghost btn--sm tile__rp-release', onclick: stop(endCapture) }, 'Отпустить') : null,
      h('button', { type: 'button', class: 'btn btn--ghost btn--sm tile__rp-leave', onclick: stop(returnControl) }, 'Вернуть управление')));
    return;
  }
  if (s || !watching) return; // уже управляет другой игрой; без просмотра управлять незачем
  const waiting = guest.pending?.hostSocketId === m.socketId;
  el.append(h('button', {
    type: 'button', class: 'btn btn--sm tile__action tile__rp tile__rp-ask', disabled: waiting,
    title: waiting ? 'Запрос отправлен — ждём ответа стримера' : 'Попросить стримера дать вам управление игрой (геймпад, клавиатура и мышь)',
    onclick: stop(() => requestControl(m.socketId)),
  }, icon('i-gamepad', 'icon--sm'), waiting ? 'Ждём ответа…' : 'Попросить управление'));
}

export function initRemotePlayUi() {
  dock = h('div', { class: 'rp-dock', id: 'rp-dock', hidden: true, 'aria-live': 'polite' });
  document.body.append(dock);
  subscribe(['remotePlay', 'voice', 'me', 'profile'], renderDock);
  renderDock();
}
