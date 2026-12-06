// «Remote Play»: гость из голосового канала управляет игрой стримера (как Steam Remote Play Together).
// docs/REMOTE-PLAY.md. Сервер только сигнализирует и проверяет разрешения: вводы гостя идут напрямую
// по DataChannel голосового пира, через сервер — лишь запасной путь (rp:input), и только при активной сессии.
//
// Сокет (ack {ok, error?}):
//   rp:request {hostSocketId}                 гость → хосту rp:requested {fromSocketId, userId}
//   rp:grant   {viewerSocketId, mode}         хост: mode 'gamepad'|'full' → гостю rp:granted {hostSocketId, mode, slot}; ack {slot}
//   rp:deny    {viewerSocketId}               хост → гостю rp:denied {hostSocketId}
//   rp:revoke  {viewerSocketId} | {all:true}  хост отключает гостя (или всех)
//   rp:leave   {}                             гость возвращает управление
//   rp:input   {hostSocketId, batch}          запасной путь ввода → хосту rp:input {fromSocketId, batch} (ack необязателен)
// Конец сессии (любой): хосту rp:ended {viewerSocketId, slot, reason}, гостю rp:revoked {hostSocketId, reason}.
// Запрос снят (гость ушёл): хосту rp:request-cancelled {fromSocketId}.
// «Кто чьей игрой управляет» — в карточке голосового участника: member.playing = {host, mode, slot} | null;
// поддержка у стримера (приложение для Windows с мостом remoteInput) — member.remotePlay (сообщает сам клиент).
import { Limiter } from './rate-limit.js';
import { RP_MAX_GUESTS, RP_MODES, RP_MAX_BATCH, cleanBatch, RateWindow } from '../public/js/voice/rp-proto.js';

const REQUEST_TTL_MS = 60_000;          // столько ждём ответа стримера
const INPUT_RATE = 200;                 // пачек в секунду на гостя через сервер (кадры 144 Гц + клавиши)
const NO_SUPPORT = 'У стримера нет поддержки управления — нужно приложение Astra для Windows 1.8+';

export function createRemotePlay(io, { voice }) {
  const sessions = new Map(); // hostSocketId -> { channelId, guests: Map(viewerSocketId -> {userId, mode, slot, since}) }
  const requests = new Map(); // hostSocketId -> Map(viewerSocketId -> until)
  const inputRates = new Map(); // viewerSocketId -> RateWindow
  const pairLimit = new Limiter({ limit: 3, windowMs: 60_000 });   // гость → этот стример
  const userLimit = new Limiter({ limit: 10, windowMs: 60_000 });  // гость → все стримеры

  const sessionOfGuest = (viewerSocketId) => {
    for (const [host, s] of sessions) {
      const g = s.guests.get(viewerSocketId);
      if (g) return { host, s, g };
    }
    return null;
  };

  function dropRequest(host, viewer, { tellHost = false } = {}) {
    const m = requests.get(host);
    if (!m?.delete(viewer)) return;
    if (!m.size) requests.delete(host);
    if (tellHost) io.to(host).emit('rp:request-cancelled', { fromSocketId: viewer });
  }

  /** Завершить сессию гостя у стримера: оба узнают, подпись на плитке у всех исчезает */
  function endGuest(host, viewer, reason) {
    const s = sessions.get(host);
    const g = s?.guests.get(viewer);
    if (!g) return false;
    s.guests.delete(viewer);
    if (!s.guests.size) sessions.delete(host);
    inputRates.delete(viewer);
    io.to(host).emit('rp:ended', { viewerSocketId: viewer, slot: g.slot, reason });
    io.to(viewer).emit('rp:revoked', { hostSocketId: host, reason });
    voice.setPlaying(viewer, null);
    return true;
  }

  function endHost(host, reason) {
    const s = sessions.get(host);
    if (s) for (const viewer of [...s.guests.keys()]) endGuest(host, viewer, reason);
    const pending = requests.get(host);
    if (pending) {
      requests.delete(host);
      for (const viewer of pending.keys()) io.to(viewer).emit('rp:denied', { hostSocketId: host, reason });
    }
  }

  /** Участник ушёл из голосового канала (вышел, отключился, сменил канал, выкинут модератором) */
  function onLeave(socketId) {
    endHost(socketId, 'host-left');
    const mine = sessionOfGuest(socketId);
    if (mine) endGuest(mine.host, socketId, 'guest-left');
    for (const host of [...requests.keys()]) dropRequest(host, socketId, { tellHost: true });
  }

  /** Сменилось состояние голоса: стример перестал транслировать или пропала поддержка → сессии закончились */
  function onVoiceState(socketId) {
    if (!sessions.has(socketId) && !requests.has(socketId)) return;
    const m = voice.member(socketId);
    if (!m) return;
    if (!m.streaming) endHost(socketId, 'stream-stopped');
    else if (!m.remotePlay) endHost(socketId, 'unsupported');
  }

  /** Хост и гость — в одном голосовом канале, хост транслирует; → {channelId, host}. fail — ошибка для ack (realtime) */
  function requirePair(fail, hostSocketId, viewerSocketId) {
    const chId = voice.channelOf(viewerSocketId);
    if (!chId) fail('Вы не в голосовом канале');
    if (typeof hostSocketId !== 'string' || hostSocketId === viewerSocketId) fail('Стример не найден');
    if (voice.channelOf(hostSocketId) !== chId) fail('Стример не в вашем голосовом канале');
    const host = voice.member(hostSocketId);
    if (!host || host.isBot) fail('Стример не найден');
    if (!host.streaming) fail('Стример сейчас не показывает экран');
    if (!host.remotePlay) fail(NO_SUPPORT);
    return { channelId: chId, host };
  }

  function attach({ socket, user, on, fail }) {
    const me = socket.id;

    on('rp:request', ({ hostSocketId }) => {
      requirePair(fail, hostSocketId, me);
      const host = voice.member(hostSocketId);
      if (host.userId === user.id) fail('Это ваша трансляция');
      const cur = sessionOfGuest(me);
      if (cur?.host === hostSocketId) fail('Вы уже управляете этой игрой');
      if (cur) fail('Сначала верните управление другой игрой');
      if ((sessions.get(hostSocketId)?.guests.size || 0) >= RP_MAX_GUESTS) fail(`Все ${RP_MAX_GUESTS} места заняты`);
      const pending = requests.get(hostSocketId);
      if (pending?.get(me) > Date.now()) return { pending: true }; // уже ждём ответа — не дёргаем стримера ещё раз
      const pairKey = `${user.id}>${host.userId}`;
      if (pairLimit.blockedFor(pairKey) || userLimit.blockedFor(user.id)) fail('Слишком часто — подождите минуту');
      pairLimit.hit(pairKey);
      userLimit.hit(user.id);
      if (!requests.has(hostSocketId)) requests.set(hostSocketId, new Map());
      requests.get(hostSocketId).set(me, Date.now() + REQUEST_TTL_MS);
      io.to(hostSocketId).emit('rp:requested', { fromSocketId: me, userId: user.id });
      return { pending: true };
    });

    on('rp:grant', ({ viewerSocketId, mode }) => {
      if (!RP_MODES.includes(mode)) fail('Неизвестный режим управления');
      if (typeof viewerSocketId !== 'string') fail('Гость не найден');
      const { channelId } = requirePair(fail, me, viewerSocketId);
      const s = sessions.get(me);
      const existing = s?.guests.get(viewerSocketId);
      if (existing) { // смена режима у уже играющего гостя
        existing.mode = mode;
      } else {
        const until = requests.get(me)?.get(viewerSocketId);
        if (!until || until < Date.now()) fail('Гость не просил управление (или запрос устарел)');
        const other = sessionOfGuest(viewerSocketId);
        if (other) fail('Гость уже управляет другой игрой');
        if ((s?.guests.size || 0) >= RP_MAX_GUESTS) fail(`Все ${RP_MAX_GUESTS} места заняты`);
        const used = new Set([...(s?.guests.values() || [])].map((g) => g.slot));
        let slot = 0;
        while (used.has(slot)) slot++;
        const viewer = voice.member(viewerSocketId);
        if (!sessions.has(me)) sessions.set(me, { channelId, guests: new Map() });
        sessions.get(me).guests.set(viewerSocketId, { userId: viewer.userId, mode, slot, since: Date.now() });
        pairLimit.clear(`${viewer.userId}>${user.id}`); // стример согласился — прошлые запросы этой пары не спам
      }
      dropRequest(me, viewerSocketId);
      const g = sessions.get(me).guests.get(viewerSocketId);
      io.to(viewerSocketId).emit('rp:granted', { hostSocketId: me, mode: g.mode, slot: g.slot });
      voice.setPlaying(viewerSocketId, { host: me, mode: g.mode, slot: g.slot });
      return { slot: g.slot, mode: g.mode };
    });

    on('rp:deny', ({ viewerSocketId }) => {
      if (typeof viewerSocketId !== 'string') fail('Гость не найден');
      if (requests.get(me)?.has(viewerSocketId)) {
        dropRequest(me, viewerSocketId);
        io.to(viewerSocketId).emit('rp:denied', { hostSocketId: me, reason: 'denied' });
      }
    });

    on('rp:revoke', ({ viewerSocketId, all, reason }) => {
      const why = reason === 'panic' ? 'panic' : 'revoked';
      if (all === true) { endHost(me, why); return {}; }
      if (typeof viewerSocketId !== 'string') fail('Гость не найден');
      endGuest(me, viewerSocketId, why);
      return {};
    });

    on('rp:leave', () => {
      const cur = sessionOfGuest(me);
      if (cur) endGuest(cur.host, me, 'returned');
      for (const host of [...requests.keys()]) dropRequest(host, me, { tellHost: true });
    });

    // Запасной путь ввода: без обёртки on (ack необязателен и ошибки не логируются — это поток данных)
    socket.on('rp:input', (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : null;
      const no = (error) => { reply?.({ ok: false, error }); };
      if (!payload || typeof payload !== 'object') return no('Некорректные данные');
      const { hostSocketId, batch } = payload;
      const s = typeof hostSocketId === 'string' ? sessions.get(hostSocketId) : null;
      const g = s?.guests.get(me);
      if (!g || voice.channelOf(me) !== s.channelId || voice.channelOf(hostSocketId) !== s.channelId) return no('Нет активной сессии управления');
      if (!Array.isArray(batch) || batch.length > RP_MAX_BATCH) return no('Слишком большая пачка');
      let rate = inputRates.get(me);
      if (!rate) inputRates.set(me, (rate = new RateWindow(INPUT_RATE, 1000)));
      if (!rate.take()) return no('Слишком часто');
      const clean = cleanBatch(batch, g);
      if (clean?.length) io.to(hostSocketId).emit('rp:input', { fromSocketId: me, batch: clean });
      reply?.({ ok: true, n: clean?.length || 0 });
    });
  }

  /** Отладка/тесты: сессии стримера */
  function debug(hostSocketId) {
    const s = sessions.get(hostSocketId);
    return s ? [...s.guests].map(([socketId, g]) => ({ socketId, ...g })) : [];
  }

  return { attach, onLeave, onVoiceState, debug };
}
