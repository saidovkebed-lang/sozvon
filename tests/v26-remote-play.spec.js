// v26: «Remote Play» — гость из голосового канала управляет игрой стримера (docs/REMOTE-PLAY.md).
// Стримеру подставлен фейковый мост приложения для ПК (window.sozvonDesktop.remoteInput записывает send() в массив),
// гостю — фейковый navigator.getGamepads. Проверяется: запрос → окно → выдача → вводы доходят с подстановкой слота;
// режим «только геймпад» режет клавиатуру/мышь; полный режим; отзыв/выход/конец трансляции → unplug+reset;
// запасной путь через сервер; чужие вводы не проходят; максимум 4 гостя; мобильная ширина.
import {
  test, expect, loginViaToken, createServerUI, inviteCode, joinServerUI, joinVoiceUI, watchScreen, noHorizontalScroll, channel,
} from './fixtures/ui.js';
import { registerApi, uniqueName, connectUser, ack, waitEvent, sleep } from './fixtures/api.js';

const XUSB = { A: 0x1000, B: 0x2000, X: 0x4000, Y: 0x8000, LB: 0x0100, START: 0x0010, UP: 0x0001, RIGHT: 0x0008, GUIDE: 0x0400 };

/** Фейковый мост приложения Astra для Windows 1.8+ (как desktop/preload) */
function fakeBridge({ gamepad = true } = {}) {
  const log = []; const sent = []; const panic = []; const states = [];
  window.__rpFake = { log, sent, fire: { panic: () => panic.forEach((f) => f()), state: (s) => states.forEach((f) => f(s)) } };
  window.sozvonDesktop = {
    isDesktop: true, platform: 'win32', version: '1.8.0',
    remoteInput: {
      supported: true,
      vigemUrl: 'https://github.com/nefarius/ViGEmBus/releases/latest',
      start: async () => {
        log.push('start');
        return gamepad ? { ok: true, gamepad: true, panicKey: 'Ctrl+Shift+F12' } : { ok: true, gamepad: false, reason: 'no-vigem', panicKey: 'Ctrl+Shift+F12' };
      },
      send: (batch) => { for (const m of batch) sent.push(m); },
      stop: () => { log.push('stop'); },
      onPanic: (cb) => { panic.push(cb); },
      onState: (cb) => { states.push(cb); },
    },
  };
}

/** Фейковый геймпад (стандартная раскладка); window.__setPad({index: value}, axes) / __setPad(null) — отключить */
function fakeGamepad() {
  let pad = null;
  window.__setPad = (buttons, axes = [0, 0, 0, 0]) => {
    if (buttons === null) { pad = null; return; }
    const b = new Array(17).fill(0);
    for (const [i, v] of Object.entries(buttons || {})) b[i] = v;
    pad = { b, axes };
  };
  Object.defineProperty(navigator, 'getGamepads', {
    configurable: true,
    value: () => [pad ? {
      id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)', index: 0, connected: true, mapping: 'standard', timestamp: performance.now(),
      buttons: pad.b.map((v) => ({ pressed: v > 0.5, touched: v > 0, value: v })), axes: pad.axes.slice(),
    } : null, null, null, null],
  });
}

const rp = (p) => p.evaluate(() => window.__sozvon.remotePlay.debug());
const myId = (p) => p.evaluate(() => window.__sozvon.socket.id);
const sent = (p) => p.evaluate(() => window.__rpFake.sent.slice());
const bridgeLog = (p) => p.evaluate(() => window.__rpFake.log.slice());
const lastOf = async (p, t) => (await sent(p)).filter((m) => m.t === t).at(-1) || null;
const startStream = (p) => p.evaluate(() => import('/js/voice/voice.js').then((m) => m.startScreen({ quality: '720p30', audio: false })));
const stopStream = (p) => p.evaluate(() => import('/js/voice/voice.js').then((m) => m.stopScreen()));
/** emit с ack из браузера (сырой Socket.IO — как это сделал бы чужой клиент) */
const wsAck = (p, ev, payload) => p.evaluate(([e, d]) => new Promise((res) => window.__sozvon.socket.timeout(8000).emit(e, d, (err, r) => res(err ? { ok: false, error: 'timeout' } : r))), [ev, payload]);

/** Стример A (фейковый мост) + гости в одном голосовом канале; A транслирует, гости смотрят */
async function setup(makePage, { guests = ['B'], gamepad = true, name = 'Remote Play' } = {}) {
  const pa = await makePage({ name: 'A' });
  await pa.addInitScript(fakeBridge, { gamepad });
  const ua = await loginViaToken(pa, 'rpa');
  await createServerUI(pa, name);
  const code = await inviteCode(pa);
  const out = { pa, ua, code, guests: [] };
  for (const n of guests) {
    const p = await makePage({ name: n });
    await p.addInitScript(fakeGamepad);
    const u = await loginViaToken(p, `rp${n.toLowerCase()}`);
    await joinServerUI(p, code, name);
    out.guests.push({ p, u });
  }
  await joinVoiceUI(pa);
  for (const g of out.guests) await joinVoiceUI(g.p);
  for (const g of out.guests) await expect(g.p.locator('.tile[data-connected="true"]')).toHaveCount(guests.length, { timeout: 20000 });
  await startStream(pa);
  for (const g of out.guests) await watchScreen(g.p);
  out.aId = await myId(pa);
  return out;
}

/** Гость просит, стример отвечает кнопкой в окне запроса (mode: 'pad' | 'full' | 'deny') */
async function askAndAnswer(pa, pg, guestName, mode = 'pad') {
  const ask = pg.locator('#stage-grid .tile--screen .tile__rp-ask');
  await expect(ask, 'кнопка «Попросить управление»').toBeVisible({ timeout: 15000 });
  await ask.click();
  const card = pa.locator('#rp-dock .rp-ask').filter({ hasText: guestName });
  await expect(card).toBeVisible();
  await expect(card).toContainText('просит управление вашей игрой');
  await card.locator(`.rp-ask__${mode}`).click();
  await expect(card).toHaveCount(0);
}

/** Пользователь-сокет (node) в голосовом канале сервера по инвайту — лёгкий «гость» без WebRTC */
async function socketGuest(code, prefix = 'rpn') {
  const reg = await registerApi(uniqueName(prefix));
  const socket = await connectUser(reg.token);
  await ack(socket, 'bootstrap');
  const j = await ack(socket, 'server:join', { inviteCode: code });
  if (!j.ok) throw new Error('server:join: ' + JSON.stringify(j));
  const vc = j.server.channels.find((c) => c.type === 'voice');
  const v = await ack(socket, 'voice:join', { channelId: vc.id });
  if (!v.ok) throw new Error('voice:join: ' + JSON.stringify(v));
  return { ...reg, socket, channelId: vc.id };
}

/** Сообщения моста после отметки n (сколько было до действия) */
const sentSince = async (p, n) => (await sent(p)).slice(n);

test.describe('v26: Remote Play', () => {
  test.setTimeout(150_000);

  test('запрос → окно → «Только геймпад» → геймпад гостя доходит со слотом гостя; клавиатура/мышь отброшены; подписи и панель', async ({ makePage }, testInfo) => {
    const { pa, aId, guests: [{ p: pb, u: ub }] } = await setup(makePage);
    const shot = async (p, f) => { await p.bringToFront(); await p.waitForTimeout(400); await p.screenshot({ path: testInfo.outputPath(f) }); };
    // мост ещё не запущен: стример не раздавал управление
    expect(await bridgeLog(pa)).toEqual([]);
    await shot(pb, 'rp-guest-ask.png');
    await pb.locator('#stage-grid .tile--screen .tile__rp-ask').click();
    await expect(pa.locator('#rp-dock .rp-ask')).toContainText(`${ub.username} просит управление вашей игрой`);
    await expect(pa.locator('#rp-dock .rp-ask .rp-ask__pad')).toHaveClass(/btn--primary/); // по умолчанию — «Только геймпад»
    await expect(pb.locator('#stage-grid .tile--screen .tile__rp-ask')).toHaveText('Ждём ответа…');
    await shot(pa, 'rp-host-ask.png');
    await pa.locator('#rp-dock .rp-ask__pad').click();
    expect(await bridgeLog(pa)).toEqual(['start']);
    // у гостя — бейдж, подсказка про геймпад (Gamepad API не видит его до нажатия)
    const badge = pb.locator('#rp-dock .rp-guest');
    await expect(badge).toContainText('Вы управляете (геймпад)');
    await expect(badge.locator('.rp-guest__pad-hint')).toBeVisible();
    // панель стримера и подписи на плитке у обоих
    const panel = pa.locator('#rp-dock .rp-host');
    await expect(panel).toContainText(`${ub.username}`);
    await expect(panel).toContainText('(геймпад)');
    await expect(panel.locator('.rp-host__panic')).toContainText('Ctrl+Shift+F12');
    for (const p of [pa, pb]) await expect(p.locator('.tile--screen .tile__rp-cap')).toHaveText(`🎮 ${ub.username} играет`);
    expect((await rp(pb)).guest.session).toMatchObject({ hostSocketId: aId, mode: 'gamepad', slot: 0 });
    await shot(pa, 'rp-host-panel.png');
    await shot(pb, 'rp-guest-playing.png');

    // геймпад: A + RT + Start + вверх, левый стик вправо-вверх наполовину, правый — в мёртвой зоне
    await pb.evaluate(() => window.__setPad({ 0: 1, 7: 1, 9: 1, 12: 1, 6: 0.5 }, [0.5, -0.5, 0.05, -0.03]));
    await expect(badge.locator('.rp-guest__pad-hint')).toHaveCount(0);
    await expect.poll(() => lastOf(pa, 'gp'), { timeout: 10000 }).toEqual({
      t: 'gp', slot: 0, b: XUSB.A | XUSB.START | XUSB.UP, lt: 128, rt: 255, lx: 16384, ly: 16384, rx: 0, ry: 0,
    });
    // напрямую по DataChannel голосового пира (не через сервер)
    await expect.poll(async () => (await rp(pb)).guest.direct, { timeout: 15000 }).toBe(true);
    await expect.poll(async () => (await rp(pa)).host.stats.dc, { timeout: 10000 }).toBeGreaterThan(0);
    // «пульс»: без изменений состояние всё равно приходит (раз в 250 мс)
    const n1 = (await sent(pa)).filter((m) => m.t === 'gp').length;
    await pa.waitForTimeout(1000);
    expect((await sent(pa)).filter((m) => m.t === 'gp').length - n1).toBeGreaterThanOrEqual(3);

    // гость не выбирает слот; клавиши/мышь в режиме геймпада отброшены (и по DataChannel, и через сервер)
    await pb.evaluate(() => {
      const rp2 = window.__sozvon.remotePlay;
      rp2._send([{ t: 'gp', slot: 3, b: 0x8000, lt: 0, rt: 0, lx: -32768, ly: 0, rx: 0, ry: 0 }], true);
      rp2._send([{ t: 'k', code: 'KeyW', d: true }, { t: 'mb', b: 0, d: true }, { t: 'mm', x: 0.5, y: 0.5 }, { t: 'mw', dx: 0, dy: 120 }, { t: 'reset' }]);
    });
    await expect.poll(async () => (await sent(pa)).some((m) => m.t === 'gp' && m.b === XUSB.Y), { timeout: 5000 }).toBe(true);
    const viaWs = await wsAck(pb, 'rp:input', { hostSocketId: aId, batch: [{ t: 'k', code: 'KeyS', d: true }, { t: 'gp', slot: 2, b: XUSB.X }] });
    expect(viaWs).toMatchObject({ ok: true, n: 1 }); // сервер тоже вырезал клавишу
    await expect.poll(async () => (await sent(pa)).some((m) => m.t === 'gp' && m.b === XUSB.X), { timeout: 5000 }).toBe(true);
    const all = await sent(pa);
    expect(all.filter((m) => m.t === 'gp').every((m) => m.slot === 0)).toBe(true);
    expect(all.filter((m) => !['gp', 'unplug'].includes(m.t))).toEqual([]);
    expect((await rp(pa)).host.stats.dropped).toBeGreaterThanOrEqual(5);

    // геймпад пропал → unplug слота гостя
    await pb.evaluate(() => window.__setPad(null));
    await expect.poll(() => lastOf(pa, 'unplug'), { timeout: 5000 }).toEqual({ t: 'unplug', slot: 0 });
    await expect(badge.locator('.rp-guest__pad-hint')).toBeVisible();

    // помощник ввода упал и приложение поднимает его снова ('restarting') — гости остаются
    await pa.evaluate(() => window.__rpFake.fire.state({ active: false, gamepad: false, reason: 'restarting' }));
    await pa.waitForTimeout(300);
    await expect(panel).toBeVisible();
    await expect(badge).toBeVisible();
    await pa.evaluate(() => window.__rpFake.fire.state({ active: true, gamepad: true }));

    // горячая клавиша стримера (onPanic) → все отключены
    await pb.evaluate(() => window.__setPad({ 1: 1 }));
    await expect.poll(async () => (await lastOf(pa, 'gp'))?.b, { timeout: 5000 }).toBe(XUSB.B);
    await pa.evaluate(() => window.__rpFake.fire.panic());
    await expect(badge).toHaveCount(0);
    await expect(panel).toHaveCount(0);
    expect((await sent(pa)).slice(-2)).toEqual([{ t: 'unplug', slot: 0 }, { t: 'reset' }]);
    expect(await bridgeLog(pa)).toEqual(['start', 'stop']);
    for (const p of [pa, pb]) await expect(p.locator('.tile--screen .tile__rp-cap')).toHaveCount(0);
    await expect(pb.locator('#stage-grid .tile--screen .tile__rp-ask')).toBeVisible();
  });

  test('полный режим: клик по видео — захват; клавиши, кнопки, колесо и мышь (доля кадра) доходят; в поле ввода и после выхода — нет', async ({ makePage }) => {
    const { pa, guests: [{ p: pb, u: ub }] } = await setup(makePage, { gamepad: false });
    await askAndAnswer(pa, pb, ub.username, 'full');
    await expect(pb.locator('#rp-dock .rp-guest')).toContainText('Вы управляете (геймпад, клавиатура и мышь)');
    // без драйвера ViGEmBus — подсказка со ссылкой (клавиатура и мышь работают и без него)
    const vigem = pa.locator('#rp-dock .rp-host__vigem');
    await expect(vigem).toContainText('ViGEmBus');
    await expect(vigem.locator('a')).toHaveAttribute('href', 'https://github.com/nefarius/ViGEmBus/releases/latest');
    await expect(pa.locator('#rp-dock .rp-host')).toContainText('(геймпад, клавиатура и мышь)');

    // клавиши до захвата не уходят
    await pb.keyboard.press('KeyQ');
    // абсолютная мышь (без pointer lock): координаты — доля кадра с учётом чёрных полос у <video>
    await pb.evaluate(() => window.__sozvon.remotePlay.setMouseMode('absolute'));
    const video = pb.locator('#stage-grid .tile--screen video');
    await expect.poll(() => video.evaluate((v) => v.videoWidth), { timeout: 20000 }).toBeGreaterThan(0);
    await video.click();
    await expect.poll(async () => (await rp(pb)).guest.capture).toEqual({ locked: false });
    await expect(pb.locator('.tile--screen .tile__rp-me')).toContainText('Esc');
    const box = await video.evaluate((v) => {
      const r = v.getBoundingClientRect();
      const s = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
      const cw = v.videoWidth * s; const ch = v.videoHeight * s;
      return { left: r.left + (r.width - cw) / 2, top: r.top + (r.height - ch) / 2, cw, ch };
    });
    await pb.mouse.move(box.left + box.cw * 0.25, box.top + box.ch * 0.75, { steps: 4 });
    await expect.poll(async () => {
      const m = await lastOf(pa, 'mm');
      return m && Math.abs(m.x - 0.25) < 0.01 && Math.abs(m.y - 0.75) < 0.01;
    }, { timeout: 5000 }).toBe(true);
    await pb.mouse.down();
    await pb.mouse.up({ button: 'left' });
    await pb.mouse.click(box.left + box.cw * 0.5, box.top + box.ch * 0.5, { button: 'right' });
    await pb.mouse.wheel(0, 240);
    await pb.keyboard.down('KeyW');
    await pb.keyboard.down('ShiftLeft');
    await pb.keyboard.up('ShiftLeft');
    await pb.keyboard.up('KeyW');
    await expect.poll(async () => (await sent(pa)).filter((m) => m.t === 'k').map((m) => `${m.code}${m.d ? '↓' : '↑'}`), { timeout: 5000 })
      .toEqual(['KeyW↓', 'ShiftLeft↓', 'ShiftLeft↑', 'KeyW↑']);
    const s1 = await sent(pa);
    expect(s1.filter((m) => m.t === 'mb')).toEqual([{ t: 'mb', b: 0, d: true }, { t: 'mb', b: 0, d: false }, { t: 'mb', b: 2, d: true }, { t: 'mb', b: 2, d: false }]);
    // перед правым кликом — позиция центра кадра (в той же надёжной пачке)
    const iRight = s1.findIndex((m) => m.t === 'mb' && m.b === 2);
    expect(s1[iRight - 1].t).toBe('mm');
    expect(Math.abs(s1[iRight - 1].x - 0.5)).toBeLessThan(0.01);
    await expect.poll(async () => (await sent(pa)).filter((m) => m.t === 'mw').reduce((n, m) => n + m.dy, 0), { timeout: 5000 }).toBe(240);
    // фокус в поле ввода — клавиши набираются там и в игру не уходят
    await pb.evaluate(() => { const i = document.createElement('input'); i.id = 'qa-input'; i.style.cssText = 'position:fixed;top:0;left:0;z-index:9999'; document.body.append(i); i.focus(); });
    await pb.keyboard.type('hi');
    await expect(pb.locator('#qa-input')).toHaveValue('hi');
    await pb.evaluate(() => document.getElementById('qa-input').remove());
    // Esc (удерживать) — выход из захвата → reset; дальше клавиши не уходят
    await pb.keyboard.down('Escape');
    await pb.waitForTimeout(1300);
    await pb.keyboard.up('Escape');
    await expect.poll(async () => (await rp(pb)).guest.capture).toBe(null);
    await expect.poll(async () => (await sent(pa)).at(-1), { timeout: 5000 }).toEqual({ t: 'reset' });
    await pb.keyboard.press('KeyE');
    // чат: клик по текстовому каналу (мимо видео) и набор сообщения — ни одной клавиши в игру
    await video.click();
    await expect.poll(async () => (await rp(pb)).guest.capture).toEqual({ locked: false });
    await channel(pb, 'text', 'общий').click();
    await expect(pb.locator('#composer-input')).toBeVisible();
    await expect.poll(async () => (await rp(pb)).guest.capture).toBe(null);
    await pb.locator('#composer-input').fill('');
    await pb.locator('#composer-input').type('wasd');
    await pb.waitForTimeout(500);
    const codes = (await sent(pa)).filter((m) => m.t === 'k').map((m) => m.code);
    expect(codes).toEqual(['KeyW', 'ShiftLeft', 'ShiftLeft', 'KeyW', 'Escape']);
    expect(codes).not.toContain('KeyQ');
    // гость всё ещё управляет (геймпадом) — вернуться и отдать управление
    await expect(pb.locator('#rp-dock .rp-guest')).toBeVisible();
  });

  test('полный режим с захватом мыши (pointer lock): относительная мышь mr', async ({ makePage }) => {
    const { pa, guests: [{ p: pb, u: ub }] } = await setup(makePage);
    await askAndAnswer(pa, pb, ub.username, 'full');
    const video = pb.locator('#stage-grid .tile--screen video');
    await expect.poll(() => video.evaluate((v) => v.videoWidth), { timeout: 20000 }).toBeGreaterThan(0);
    expect((await rp(pb)).guest.mouse).toBe('relative');
    await video.click();
    const locked = await expect.poll(async () => (await rp(pb)).guest.capture?.locked, { timeout: 3000 }).toBe(true).then(() => true, () => false);
    test.skip(!locked, 'pointer lock недоступен в этом браузере (headless) — проверено в абсолютном режиме');
    // headless-браузер при захвате «телепортирует» курсор в центр (свои движения), поэтому считаем прирост
    // после того, как всё улеглось, а движения шлём как от мыши напрямую
    const sum = async () => (await sent(pa)).filter((m) => m.t === 'mr').reduce((a, m) => [a[0] + m.dx, a[1] + m.dy], [0, 0]);
    await pb.waitForTimeout(500);
    const [x0, y0] = await sum();
    await pb.evaluate(() => {
      for (const [x, y] of [[15, -7], [5, 2], [-3, 0]]) window.dispatchEvent(new MouseEvent('mousemove', { movementX: x, movementY: y }));
    });
    await expect.poll(async () => { const [x, y] = await sum(); return [x - x0, y - y0]; }, { timeout: 5000 }).toEqual([17, -5]);
    expect((await sent(pa)).filter((m) => m.t === 'mm')).toEqual([]);
    // браузер снимает захват (как по Esc) → выход и reset
    await pb.evaluate(() => document.exitPointerLock());
    await expect.poll(async () => (await rp(pb)).guest.capture).toBe(null);
    await expect.poll(async () => (await sent(pa)).at(-1), { timeout: 5000 }).toEqual({ t: 'reset' });
  });

  test('отзыв, «Вернуть управление», конец трансляции, выход из голоса → unplug+reset; после отзыва вводы не проходят', async ({ makePage }) => {
    const { pa, aId, guests: [{ p: pb, u: ub }] } = await setup(makePage);
    const badge = pb.locator('#rp-dock .rp-guest');
    const panel = pa.locator('#rp-dock .rp-host');
    const playing = async () => {
      await expect(badge).toBeVisible();
      await pb.evaluate(() => window.__setPad({ 0: 1 }, [0, 0, 0, 0]));
      await expect.poll(async () => (await lastOf(pa, 'gp'))?.b, { timeout: 10000 }).toBe(XUSB.A);
    };

    // 1) стример нажимает «Отключить»
    await askAndAnswer(pa, pb, ub.username, 'pad');
    await playing();
    await expect.poll(async () => (await rp(pb)).guest.direct, { timeout: 15000 }).toBe(true);
    // «злой» гость заранее открыл свой канал к стримеру — после отзыва шлёт и по нему, и через сервер
    await pb.evaluate(async (host) => {
      const ch = window.__sozvon.rtc.peers.get(host).openChannel('rp-sure', { ordered: true });
      await new Promise((res, rej) => { ch.onopen = res; setTimeout(() => rej(new Error('dc timeout')), 10000); });
      window.__evil = ch;
    }, aId);
    await panel.locator('.rp-host__guest').filter({ hasText: ub.username }).locator('.rp-host__revoke').click();
    await expect(panel).toHaveCount(0);
    let n = (await sent(pa)).length;
    expect((await sent(pa)).slice(-2)).toEqual([{ t: 'unplug', slot: 0 }, { t: 'reset' }]);
    expect(await bridgeLog(pa)).toEqual(['start', 'stop']);
    await expect(badge).toHaveCount(0);
    const bad = [{ t: 'gp', b: XUSB.Y, lx: 1000 }];
    await pb.evaluate((b) => { for (let i = 0; i < 5; i++) window.__evil.send(JSON.stringify(b)); }, bad);
    expect(await wsAck(pb, 'rp:input', { hostSocketId: aId, batch: bad })).toMatchObject({ ok: false, error: expect.stringMatching(/Нет активной сессии/) });
    await pa.waitForTimeout(800);
    expect(await sentSince(pa, n)).toEqual([]);
    expect((await rp(pa)).host.stats.dropped).toBeGreaterThanOrEqual(5);

    // 2) гость сам возвращает управление
    await askAndAnswer(pa, pb, ub.username, 'pad');
    await playing();
    expect((await rp(pb)).guest.session.slot).toBe(0);
    await badge.locator('.rp-guest__leave').click();
    await expect(badge).toHaveCount(0);
    await expect(panel).toHaveCount(0);
    expect((await sent(pa)).slice(-2)).toEqual([{ t: 'unplug', slot: 0 }, { t: 'reset' }]);
    expect(await bridgeLog(pa)).toEqual(['start', 'stop', 'start', 'stop']);

    // 3) стример остановил трансляцию
    await askAndAnswer(pa, pb, ub.username, 'pad');
    await playing();
    n = (await sent(pa)).length;
    await stopStream(pa);
    await expect(badge).toHaveCount(0);
    await expect.poll(async () => (await sent(pa)).slice(-2)).toEqual([{ t: 'unplug', slot: 0 }, { t: 'reset' }]);
    await expect(pb.locator('#stage-grid .tile--screen')).toHaveCount(0, { timeout: 15000 });
    // без трансляции просить нечего: сервер отвечает ошибкой
    expect(await wsAck(pb, 'rp:request', { hostSocketId: aId })).toMatchObject({ ok: false, error: expect.stringMatching(/не показывает экран/) });

    // 4) гость вышел из голосового канала
    await startStream(pa);
    // зритель не выходил из трансляции — новая подхватывается сама (иначе — «Смотреть»)
    await expect(pb.locator('#stage-grid .tile--screen').locator('.tile__unwatch, .tile__watch')).toBeVisible({ timeout: 20000 });
    if (await pb.locator('#stage-grid .tile--screen .tile__watch').count()) await watchScreen(pb);
    await askAndAnswer(pa, pb, ub.username, 'pad');
    await playing();
    await pb.locator('#ctrl-leave').click();
    await expect(panel).toHaveCount(0, { timeout: 10000 });
    await expect.poll(async () => (await sent(pa)).slice(-2)).toEqual([{ t: 'unplug', slot: 0 }, { t: 'reset' }]);
    expect((await rp(pa)).host.guests).toEqual([]);
    await expect(pa.locator('.tile--screen .tile__rp-cap')).toHaveCount(0);
  });

  test('запасной путь через сервер (DataChannel выключен); без сессии сервер не пересылает; третий участник не может слать вводы', async ({ makePage }) => {
    const { pa, aId, guests: [{ p: pb, u: ub }, { p: pc }] } = await setup(makePage, { guests: ['B', 'C'] });
    await pb.evaluate(() => window.__sozvon.remotePlay.setDataChannel(false));
    // до выдачи: сервер ничего не пересылает
    expect(await wsAck(pb, 'rp:input', { hostSocketId: aId, batch: [{ t: 'gp', b: XUSB.Y }] })).toMatchObject({ ok: false, error: expect.stringMatching(/Нет активной сессии/) });
    await askAndAnswer(pa, pb, ub.username, 'pad');
    await pb.evaluate(() => window.__setPad({ 3: 1 }, [0, 0, -1, 0]));
    await expect.poll(() => lastOf(pa, 'gp'), { timeout: 10000 }).toMatchObject({ slot: 0, b: XUSB.Y, rx: -32767 });
    const st = await rp(pa);
    expect(st.host.stats.ws).toBeGreaterThan(0);
    expect(st.host.stats.dc).toBe(0);
    expect((await rp(pb)).guest.direct).toBe(false);
    expect((await rp(pb)).guest.stats.dc).toBe(0);
    // сервер тоже проверяет пачки: слишком большая — отказ; частота ограничена
    const big = Array.from({ length: 65 }, () => ({ t: 'gp', b: 0 }));
    expect(await wsAck(pb, 'rp:input', { hostSocketId: aId, batch: big })).toMatchObject({ ok: false });
    const flood = await pb.evaluate((host) => new Promise((res) => {
      const s = window.__sozvon.socket; let ok = 0; let no = 0; let left = 400;
      for (let i = 0; i < 400; i++) s.emit('rp:input', { hostSocketId: host, batch: [{ t: 'gp', b: 0x1000 }] }, (r) => { if (r?.ok) ok++; else no++; if (--left === 0) res({ ok, no }); });
    }), aId);
    expect(flood.no, 'часть пачек отброшена лимитом').toBeGreaterThan(0);
    expect(flood.ok).toBeLessThan(400);

    // C в том же канале, но управление ему не давали: ни через сервер, ни напрямую
    await pa.waitForTimeout(300);
    const n = (await sent(pa)).length;
    const evil = [{ t: 'gp', b: XUSB.GUIDE, lx: -32768 }, { t: 'k', code: 'KeyW', d: true }];
    expect(await wsAck(pc, 'rp:input', { hostSocketId: aId, batch: evil })).toMatchObject({ ok: false, error: expect.stringMatching(/Нет активной сессии/) });
    await pc.evaluate(async ([host, b]) => {
      const p = window.__sozvon.rtc.peers.get(host);
      const ch = p.openChannel('rp-fast', { ordered: false, maxRetransmits: 0 });
      const ch2 = p.openChannel('rp-sure', { ordered: true });
      await Promise.all([ch, ch2].map((c) => new Promise((res, rej) => { c.onopen = res; setTimeout(() => rej(new Error('dc timeout')), 10000); })));
      for (let i = 0; i < 5; i++) { ch.send(JSON.stringify(b)); ch2.send(JSON.stringify(b)); }
    }, [aId, evil]);
    // C не может выдать управление сам себе и отключить чужого гостя
    expect(await wsAck(pc, 'rp:grant', { viewerSocketId: await myId(pc), mode: 'full' })).toMatchObject({ ok: false });
    expect(await wsAck(pc, 'rp:revoke', { viewerSocketId: await myId(pb) })).toMatchObject({ ok: true });
    await pa.waitForTimeout(800);
    const after = await sentSince(pa, n);
    expect(after.some((m) => m.b === XUSB.GUIDE || m.t === 'k')).toBe(false);
    expect((await rp(pa)).host.guests.map((g) => g.socketId)).toEqual([await myId(pb)]);
    // B по-прежнему играет (через сервер); C видит подпись «… играет»
    await expect(pb.locator('#rp-dock .rp-guest')).toBeVisible();
    await expect(pc.locator('.tile--screen .tile__rp-cap')).toHaveText(`🎮 ${ub.username} играет`);
    await pb.evaluate(() => window.__sozvon.remotePlay.setDataChannel(true));
  });

  test('сервер: проверки запроса, лимит частоты, максимум 4 гостя, слоты гостей', async ({ makePage }) => {
    const pa = await makePage({ name: 'A' });
    await pa.addInitScript(fakeBridge, { gamepad: true });
    await loginViaToken(pa, 'rpa');
    await createServerUI(pa, 'RP четверо');
    const code = await inviteCode(pa);
    const g = [];
    for (let i = 0; i < 5; i++) g.push(await socketGuest(code));
    const outsider = await socketGuest(code);
    await ack(outsider.socket, 'voice:leave');
    await joinVoiceUI(pa);
    const aId = await myId(pa);
    expect(await ack(g[0].socket, 'rp:request', { hostSocketId: 'nope' })).toMatchObject({ ok: false });
    expect(await ack(g[0].socket, 'rp:request', { hostSocketId: aId })).toMatchObject({ ok: false, error: expect.stringMatching(/не показывает экран/) });
    // стример без моста (браузер / Linux / старое приложение): «нет поддержки»
    const noApp = await socketGuest(code);
    noApp.socket.emit('voice:state', { streaming: true }); // без ack
    await sleep(200);
    expect(await ack(g[0].socket, 'rp:request', { hostSocketId: noApp.socket.id })).toMatchObject({ ok: false, error: expect.stringMatching(/нет поддержки.*Windows 1\.8\+/) });
    await startStream(pa);
    await expect.poll(async () => (await ack(g[0].socket, 'rp:request', { hostSocketId: aId })).ok, { timeout: 10000 }).toBe(true);
    // не в голосовом канале — нельзя
    expect(await ack(outsider.socket, 'rp:request', { hostSocketId: aId })).toMatchObject({ ok: false, error: expect.stringMatching(/не в голосовом/) });
    // повтор, пока ждём ответа, стримера не дёргает
    expect(await ack(g[0].socket, 'rp:request', { hostSocketId: aId })).toMatchObject({ ok: true, pending: true });
    await expect(pa.locator('#rp-dock .rp-ask')).toHaveCount(1);
    for (const x of g.slice(1)) expect((await ack(x.socket, 'rp:request', { hostSocketId: aId })).ok).toBe(true);
    await expect(pa.locator('#rp-dock .rp-ask')).toHaveCount(5);
    // выдать нельзя тому, кто не просил
    expect(await wsAck(pa, 'rp:grant', { viewerSocketId: outsider.socket.id, mode: 'gamepad' })).toMatchObject({ ok: false });
    // 4 выдачи → слоты 0..3; пятому — «все 4 места заняты»
    const granted = g.slice(0, 4).map((x) => waitEvent(x.socket, 'rp:granted'));
    for (const x of g.slice(0, 4)) await pa.locator(`#rp-dock .rp-ask[data-socket-id="${x.socket.id}"] .rp-ask__pad`).click();
    expect((await Promise.all(granted)).map((e) => e.slot)).toEqual([0, 1, 2, 3]);
    await pa.locator(`#rp-dock .rp-ask[data-socket-id="${g[4].socket.id}"] .rp-ask__pad`).click();
    await expect(pa.locator('#toasts')).toContainText('Все 4 места заняты');
    await expect(pa.locator('#rp-dock .rp-host__guest')).toHaveCount(4);
    await expect(pa.locator('#rp-dock .rp-card__count')).toHaveText('4 из 4');
    expect(await ack(g[4].socket, 'rp:request', { hostSocketId: aId })).toMatchObject({ ok: false, error: expect.stringMatching(/Все 4 места/) });
    // слот выбирает не гость: сервер подставляет слот сессии
    for (const [i, x] of g.slice(0, 4).entries()) {
      const r = await ack(x.socket, 'rp:input', { hostSocketId: aId, batch: [{ t: 'gp', slot: 0, b: XUSB.A, lx: 100 * (i + 1) }, { t: 'unplug', slot: 3 }] });
      expect(r).toMatchObject({ ok: true, n: 2 });
    }
    await expect.poll(async () => (await sent(pa)).filter((m) => m.t === 'gp').map((m) => [m.lx, m.slot]), { timeout: 5000 })
      .toEqual([[100, 0], [200, 1], [300, 2], [400, 3]]);
    expect((await sent(pa)).filter((m) => m.t === 'unplug').map((m) => m.slot)).toEqual([0, 1, 2, 3]);
    // отзыв второго гостя → его слот освобождается и достаётся следующему
    const ended = waitEvent(g[1].socket, 'rp:revoked');
    await pa.locator(`#rp-dock .rp-host__guest[data-socket-id="${g[1].socket.id}"] .rp-host__revoke`).click();
    expect((await ended).reason).toBe('revoked');
    const g4 = waitEvent(g[4].socket, 'rp:granted');
    await expect.poll(async () => (await ack(g[4].socket, 'rp:request', { hostSocketId: aId })).ok).toBe(true);
    await pa.locator(`#rp-dock .rp-ask[data-socket-id="${g[4].socket.id}"] .rp-ask__full`).click();
    expect(await g4).toMatchObject({ hostSocketId: aId, mode: 'full', slot: 1 });
    // «Отказать»
    expect((await ack(g[1].socket, 'rp:request', { hostSocketId: aId })).ok).toBe(false); // мест снова нет
    // гость ушёл из канала → его сессия закончилась, стример вынул его геймпад
    await ack(g[0].socket, 'voice:leave');
    await expect.poll(async () => (await sent(pa)).slice(-2)).toEqual([{ t: 'unplug', slot: 0 }, { t: 'reset' }]);
    await expect(pa.locator('#rp-dock .rp-host__guest')).toHaveCount(3);
    const denied = waitEvent(g[1].socket, 'rp:denied');
    expect((await ack(g[1].socket, 'rp:request', { hostSocketId: aId })).ok).toBe(true);
    await pa.locator(`#rp-dock .rp-ask[data-socket-id="${g[1].socket.id}"] .rp-ask__deny`).click();
    expect((await denied).reason).toBe('denied');
    // лимит частоты: не больше 3 запросов в минуту к одному стримеру без согласия (выдача счётчик сбрасывает)
    for (let i = 0; i < 2; i++) {
      expect((await ack(g[1].socket, 'rp:request', { hostSocketId: aId })).ok).toBe(true);
      await pa.locator(`#rp-dock .rp-ask[data-socket-id="${g[1].socket.id}"] .rp-ask__deny`).click();
      await expect(pa.locator(`#rp-dock .rp-ask[data-socket-id="${g[1].socket.id}"]`)).toHaveCount(0);
    }
    await sleep(200);
    expect(await ack(g[1].socket, 'rp:request', { hostSocketId: aId })).toMatchObject({ ok: false, error: expect.stringMatching(/Слишком часто/) });
    // «Отключить всех»
    const revokes = [g[2], g[3], g[4]].map((x) => waitEvent(x.socket, 'rp:revoked'));
    await pa.locator('#rp-revoke-all').click();
    await Promise.all(revokes);
    await expect(pa.locator('#rp-dock .rp-host')).toHaveCount(0);
    expect(await bridgeLog(pa)).toEqual(['start', 'stop']);
    for (const x of [...g, outsider, noApp]) x.socket.disconnect();
  });

  test('мобильная ширина: окно запроса, панель стримера и бейдж гостя не ломают вёрстку', async ({ makePage }, testInfo) => {
    const viewport = { width: 390, height: 844 };
    // сервер создаётся на широком экране (хелперы — для десктопа), дальше — телефон
    const { pa, guests: [{ p: pb, u: ub }] } = await setup(makePage, { name: 'RP мобильный' });
    for (const p of [pa, pb]) await p.setViewportSize(viewport);
    await expect(pb.locator('#stage-grid .tile--screen video')).toBeVisible();
    const ask = pb.locator('#stage-grid .tile--screen .tile__rp-ask');
    await expect(ask).toBeVisible({ timeout: 15000 });
    await ask.click();
    const card = pa.locator('#rp-dock .rp-ask');
    await expect(card).toBeVisible();
    const inView = (loc) => loc.evaluate((el) => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 0.5 && r.top >= 0 && r.bottom <= innerHeight + 0.5; });
    // карточка выезжает анимацией; в headless она идёт только у страницы на переднем плане
    const settled = async (p, loc) => { await p.bringToFront(); await loc.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished))); };
    await settled(pa, card);
    expect(await inView(card)).toBe(true);
    for (const b of ['.rp-ask__pad', '.rp-ask__full', '.rp-ask__deny']) expect(await inView(card.locator(b))).toBe(true);
    expect((await noHorizontalScroll(pa)).ok).toBe(true);
    await pa.screenshot({ path: testInfo.outputPath('rp-mobile-host-ask.png') });
    await card.locator('.rp-ask__full').click();
    const panel = pa.locator('#rp-dock .rp-host');
    await expect(panel).toContainText(ub.username);
    await settled(pa, panel);
    expect(await inView(panel)).toBe(true);
    expect((await noHorizontalScroll(pa)).ok).toBe(true);
    await pa.screenshot({ path: testInfo.outputPath('rp-mobile-host-panel.png') });
    const badge = pb.locator('#rp-dock .rp-guest');
    await expect(badge).toBeVisible();
    await settled(pb, badge);
    expect(await inView(badge)).toBe(true);
    expect(await inView(badge.locator('.rp-guest__leave'))).toBe(true);
    await expect(pb.locator('.tile--screen .tile__rp-me')).toBeVisible();
    expect((await noHorizontalScroll(pb)).ok).toBe(true);
    await pb.screenshot({ path: testInfo.outputPath('rp-mobile-guest.png') });
    await badge.locator('.rp-guest__leave').click();
    await expect(badge).toHaveCount(0);
    await expect(panel).toHaveCount(0);
  });
});
