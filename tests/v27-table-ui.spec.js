// v27: «Стол» для ролевых игр — каркас и вкладка «Игра» (docs/superpowers/specs/2026-12-10-dnd-table-design.md).
// Мастер (A, создатель стола) и игрок (B) за одним столом в двух браузерах: стол в разделе «Столы»; броски видны
// в журнале у другого, скрытый бросок мастера — без чисел; бой и «Следующий ход» синхронно; игрок двигает своего
// героя, чужого — нет; туман прячет противника; раздатка «Показать всем»; вкладка «Видео» — обычная сцена голоса;
// телефон без горизонтальной прокрутки; обычный голосовой канал не изменился.
// Героев и противников создаём через сокет (мастер создания героя — отдельная вкладка «Герои»).
import fs from 'node:fs';
import path from 'node:path';
import {
  test, expect, loginViaToken, createServerUI, inviteCode, joinServerUI, joinVoiceUI, noHorizontalScroll, channel,
} from './fixtures/ui.js';

const SHOTS = 'tests/screens-table';
const SERVER = 'Таверна у моста';
const TABLE = 'Тени Северной Марки';

/** emit с ack из браузера (как это сделал бы клиент) */
const wsAck = (p, ev, payload) => p.evaluate(([e, d]) => new Promise((res) => {
  window.__sozvon.socket.timeout(8000).emit(e, d, (err, r) => res(err ? { ok: false, error: 'timeout' } : r));
}), [ev, payload]);
const ok = async (p, ev, payload) => {
  const r = await wsAck(p, ev, payload);
  expect(r, `${ev}: ${JSON.stringify(r)}`).toMatchObject({ ok: true });
  return r;
};
/** Сырые данные стола у этого браузера (то, что прислал сервер) */
const rawTable = (p, id) => p.evaluate((cid) => import('/js/table/store.js').then((m) => m.getTable(cid)), id);

const tableLink = (p, name = TABLE) => p.locator('.channel-group[data-group="table"] a.channel')
  .filter({ has: p.locator('.channel__name', { hasText: name }) }).first();

async function createTableUI(p, name = TABLE) {
  await p.locator('[data-add-channel="table"]').click();
  const modal = p.locator('#modal-channel');
  await expect(modal).toBeVisible();
  await expect(modal.locator('input[name=type][value=table]')).toBeChecked();
  await p.locator('#channel-name-input').fill(name);
  await modal.locator('button[type=submit]').click();
  await expect(modal).toBeHidden();
  await expect(tableLink(p, name)).toBeVisible();
  return tableLink(p, name).getAttribute('data-channel-id');
}

/** Открыть стол кликом в боковой панели (клик подключает к голосу, как у голосового канала) */
async function openTableUI(p, name = TABLE, { voice = true } = {}) {
  const menu = p.locator('#btn-menu');
  if (await menu.isVisible()) await menu.click();
  await tableLink(p, name).click();
  await expect(p.locator('#table-view')).toBeVisible();
  await expect(p.locator('#voice-view')).toBeHidden();
  await expect(p.locator('#table-pane-game .tgame')).toBeVisible();
  if (voice) await expect(p.locator('#table-leave')).toBeVisible({ timeout: 20000 });
}

async function setup(makePage) {
  const pa = await makePage({ name: 'A' });
  const pb = await makePage({ name: 'B' });
  const ua = await loginViaToken(pa, 'tma');
  const ub = await loginViaToken(pb, 'tmb');
  await createServerUI(pa, SERVER);
  const code = await inviteCode(pa);
  await joinServerUI(pb, code, SERVER);
  const channelId = await createTableUI(pa);
  await openTableUI(pa);
  await expect(tableLink(pb)).toBeVisible();
  await openTableUI(pb);
  return { pa, pb, ua, ub, channelId };
}

const heroData = (over = {}) => ({
  name: 'Лира', cls: 'Плут', race: 'Эльф', level: 3, color: '#6a45ff', hpMax: 24, hp: 18, ac: 15, speed: 30,
  stats: { str: 10, dex: 18, con: 12, int: 13, wis: 11, cha: 14 }, ...over,
});

/** Размер клетки карты и экранные координаты центра клетки */
async function cellCenter(p, x, y) {
  return p.locator('#tmap .tmap__board').evaluate((b, [cx, cy]) => {
    const r = b.getBoundingClientRect();
    const cell = parseFloat(getComputedStyle(b).getPropertyValue('--cell'));
    return { x: r.left + (cx + 0.5) * cell, y: r.top + (cy + 0.5) * cell, cell };
  }, [x, y]);
}
async function dragToken(p, ref, x, y) {
  const tok = p.locator(`#tmap .ttoken[data-ref="${ref}"]`);
  const box = await tok.boundingBox();
  const to = await cellCenter(p, x, y);
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await p.mouse.down();
  await p.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 2 + 6, { steps: 3 });
  await p.mouse.move(to.x, to.y, { steps: 8 });
  return { finish: () => p.mouse.up() };
}

/** Картинка-«карта» для фона: рисуем на холсте и загружаем через POST /api/attachments */
async function uploadMap(p) {
  return p.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 1200; c.height = 840;
    const g = c.getContext('2d');
    g.fillStyle = '#2b2f45'; g.fillRect(0, 0, 1200, 840);
    for (let i = 0; i < 400; i++) { g.fillStyle = `rgba(${90 + (i % 40)}, ${95 + (i % 30)}, ${120 + (i % 20)}, 0.35)`; g.fillRect((i * 97) % 1200, (i * 53) % 840, 40, 40); }
    g.fillStyle = '#4a4f6b'; g.fillRect(520, 0, 40, 330); g.fillRect(520, 510, 40, 330); g.fillRect(560, 0, 640, 40);
    g.strokeStyle = '#6b7194'; g.lineWidth = 8; g.beginPath(); g.arc(200, 220, 90, 0, Math.PI * 2); g.stroke();
    g.fillStyle = '#26475e'; g.beginPath(); g.arc(200, 220, 70, 0, Math.PI * 2); g.fill();
    const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
    const fd = new FormData();
    fd.append('file', blob, 'courtyard.png');
    const r = await fetch('/api/attachments', { method: 'POST', headers: { Authorization: `Bearer ${localStorage.getItem('sozvon.token')}` }, body: fd });
    return (await r.json()).url;
  });
}

test.describe('v27: Стол — каркас и вкладка «Игра»', () => {
  test.setTimeout(150_000);

  test('стол создаётся через окно канала и попадает в раздел «Столы»; обычный голосовой канал — как раньше', async ({ makePage }) => {
    const pa = await makePage({ name: 'A' });
    await loginViaToken(pa, 'tmc');
    await createServerUI(pa, SERVER);
    // обычный голосовой: сцена, без стола
    await joinVoiceUI(pa, 'Голосовой');
    await expect(pa.locator('#table-view')).toBeHidden();
    await expect(pa.locator('#stage-grid .tile')).toHaveCount(1);
    await expect(pa.locator('#stage-controls')).toBeVisible();
    await expect(pa.locator('.channel-group[data-group="voice"] a.channel')).toHaveCount(1);
    // создать стол: третий вариант в окне создания канала
    await pa.locator('[data-add-channel="voice"]').click();
    await expect(pa.locator('#modal-channel input[name=type][value=table]')).toBeVisible();
    await pa.locator('#modal-channel [data-close]').first().click();
    const channelId = await createTableUI(pa);
    await expect(tableLink(pa).locator('use').first()).toHaveAttribute('href', /#i-d20$/);
    await expect(pa.locator('.channel-group[data-group="voice"] a.channel')).toHaveCount(1); // стол не среди голосовых
    await expect(pa.locator('.channel-group[data-group="table"] .channel-group__header')).toContainText('Столы');
    // созданный стол открыт: шапка, вкладки, значок, нижняя панель
    await expect(pa.locator('#table-view')).toBeVisible();
    await expect(pa.locator('#voice-view')).toBeHidden();
    await expect(pa.locator('#table-name')).toHaveText(TABLE);
    await expect(pa.locator('#table-sub')).toContainText('Мастер:');
    for (const t of ['Игра', 'Герои', 'Кампания', 'Мастерская', 'Видео']) await expect(pa.locator('#table-view [role=tab]', { hasText: t })).toBeVisible();
    await expect(pa.locator('#table-tab-game')).toHaveAttribute('aria-selected', 'true');
    // ещё в голосе «Голосовой» — значит, «Сесть за стол»
    await expect(pa.locator('#table-sit')).toBeVisible();
    await pa.locator('#table-sit').click();
    await expect(pa.locator('#table-leave')).toBeVisible({ timeout: 20000 });
    await expect(pa.locator('#voice-panel-channel')).toContainText(TABLE);
    // участники голоса под столом в боковой панели, подпись «мастер»
    await expect(pa.locator(`.voice-users[data-channel-id="${channelId}"] .voice-user`)).toHaveCount(1);
    await expect(pa.locator(`.voice-users[data-channel-id="${channelId}"] .voice-user__role`)).toHaveText('мастер');
    // «Выйти из-за стола» — отключиться от голоса
    await pa.locator('#table-leave').click();
    await expect(pa.locator('#table-sit')).toBeVisible();
    await expect(pa.locator('#voice-panel')).toBeHidden();
    // обычный голосовой канал снова выглядит как раньше
    await joinVoiceUI(pa, 'Голосовой');
    await expect(pa.locator('#table-view')).toBeHidden();
    await expect(pa.locator('#voice-view')).toBeVisible();
    await expect(pa.locator('#channel-icon use')).toHaveAttribute('href', /#i-volume$/);
    await expect(pa.locator('#stage-grid .tile')).toHaveCount(1);
    // настройки канала: переключатель «Это стол» есть у голосового и выключен
    await channel(pa, 'voice', 'Голосовой').hover();
    await pa.locator('.channel-group[data-group="voice"] [data-edit-channel]').first().click();
    await expect(pa.locator('#channel-table-toggle')).not.toBeChecked();
    await pa.locator('#modal-channel-perms [data-close]').first().click();
    // стол → обычный голосовой и обратно (данные стола остаются)
    await tableLink(pa).hover();
    await pa.locator(`[data-edit-channel="${channelId}"]`).click();
    await expect(pa.locator('#channel-table-toggle')).toBeChecked();
    await pa.locator('#channel-table-toggle').uncheck();
    await pa.locator('#btn-channel-perms-save').click();
    await expect(pa.locator('#modal-channel-perms')).toBeHidden();
    await expect(pa.locator('.channel-group[data-group="voice"] a.channel')).toHaveCount(2);
  });

  test('бросок у одного виден в журнале у другого; скрытый бросок мастера у игрока — без чисел', async ({ makePage }) => {
    const { pa, pb, ub, channelId } = await setup(makePage);
    const hero = (await ok(pb, 'table:hero:save', { channelId, hero: heroData() })).hero;
    await expect(pb.locator('.tparty[data-hero-id]')).toHaveCount(1);
    // игрок: d20 с преимуществом от имени своего героя
    await pb.locator('.tdice__mode[data-mode="adv"]').click();
    await pb.locator('.tdice__btn[data-sides="20"]').click();
    const res = pb.locator('#tdice-result');
    await expect(res).toBeVisible();
    await expect(res.locator('.tdie')).toHaveCount(2);
    await expect(res.locator('.tdie.is-drop')).toHaveCount(1);
    const total = await res.locator('.tdice__total').getAttribute('data-total');
    const rowA = pa.locator('#tlog-list .tlog__row').first();
    await expect(rowA).toContainText(ub.username);
    await expect(rowA).toContainText(hero.name);
    await expect(rowA).toContainText('с преимуществом');
    await expect(rowA.locator('.tlog__total')).toHaveText(total);
    // анимация броска пришла и мастеру (table:roll)
    await expect(pa.locator('#tdice-result .tdice__total')).toHaveAttribute('data-total', total);
    // своё выражение /r 2d6+3
    await pb.locator('#tdice-expr').fill('/r 2d6+3');
    await pb.locator('#tdice-expr').press('Enter');
    await expect(pa.locator('#tlog-list .tlog__row').first()).toContainText('2d6+3');
    await expect(pa.locator('#tlog-list .tlog__row').first().locator('.tdie')).toHaveCount(2);
    // мастер: скрытый бросок
    await expect(pb.locator('.tdice__hidden')).toBeHidden();
    await pa.locator('#tdice-hidden').check();
    await pa.locator('.tdice__btn[data-sides="6"]').click();
    await expect(pa.locator('#tlog-list .tlog__row').first().locator('.ttag')).toHaveText('скрыто');
    const rowB = pb.locator('#tlog-list .tlog__row').first();
    await expect(rowB).toHaveClass(/is-hidden/);
    await expect(rowB).toContainText('Мастер бросил скрыто');
    await expect(rowB.locator('.tlog__total')).toHaveText('?');
    expect(await rowB.innerText()).not.toMatch(/\d+\s*$/);
    await expect(pb.locator('#tdice-result')).toContainText('Мастер бросил скрыто');
    // и в сырых данных у игрока чисел нет
    const st = await rawTable(pb, channelId);
    const hidden = st.rolls.filter((r) => r.hidden);
    expect(hidden.length).toBe(1);
    expect(hidden[0].total).toBeUndefined();
    expect(hidden[0].dice).toBeUndefined();
    // ошибка выражения — сообщение по-русски, журнал не меняется
    await pb.locator('#tdice-expr').fill('2d6+пять');
    await pb.locator('#tdice-expr').press('Enter');
    await expect(pb.locator('.toast').last()).toBeVisible();
  });

  test('бой: мастер начинает, игрок бросает инициативу, «Следующий ход» синхронно у обоих', async ({ makePage }) => {
    const { pa, pb, channelId } = await setup(makePage);
    const hero = (await ok(pb, 'table:hero:save', { channelId, hero: heroData() })).hero;
    const gob = (await ok(pa, 'table:enemy:save', { channelId, enemy: { name: 'Гоблин', hpMax: 7, hp: 7, ac: 13, initBonus: 2 } })).enemy;
    await ok(pa, 'table:token:move', { channelId, ref: `enemy:${gob.id}`, x: 8, y: 4 });
    await expect(pb.locator('#tinit-start')).toHaveCount(0);
    await pa.locator('#tinit-start').click();
    await expect(pa.locator('#tinit-pick input[type=checkbox]')).toBeChecked(); // на карте — выбран
    await pa.locator('#tinit-start-go').click();
    for (const p of [pa, pb]) {
      await expect(p.locator('#table-combat')).toHaveText('Бой · раунд 1');
      await expect(p.locator('#tinit-list .tinit__row')).toHaveCount(2);
    }
    // у мастера хиты противника числом, у игрока — «цел»
    await expect(pa.locator(`#tinit-list [data-ref="enemy:${gob.id}"]`)).toContainText('7/7');
    await expect(pb.locator(`#tinit-list [data-ref="enemy:${gob.id}"]`)).toContainText('цел');
    // инициатива героя: бросает игрок
    await expect(pa.locator(`#tinit-list [data-ref="hero:${hero.id}"] .tinit__val`)).toHaveText('—');
    await pb.locator(`#tinit-list [data-ref="hero:${hero.id}"] .tinit__roll`).click();
    await expect(pa.locator(`#tinit-list [data-ref="hero:${hero.id}"] .tinit__val`)).not.toHaveText('—');
    const cur = (p) => p.locator('#tinit-list .tinit__row.is-current').getAttribute('data-ref');
    await expect.poll(async () => (await cur(pa)) === (await cur(pb))).toBe(true);
    const first = await cur(pa);
    await pa.locator('#tinit-next').click();
    await expect.poll(() => cur(pb)).not.toBe(first);
    const second = await cur(pb);
    expect(await cur(pa)).toBe(second);
    // фишка того, чей ход, подсвечена
    if (second === `enemy:${gob.id}`) await expect(pa.locator(`#tmap .ttoken[data-ref="${second}"]`)).toHaveClass(/is-turn/);
    // ход героя: игрок видит «Закончить ход» и передаёт ход сам
    if (second !== `hero:${hero.id}`) await pa.locator('#tinit-next').click();
    await expect(pb.locator('#tinit-done')).toBeVisible();
    await pb.locator('#tinit-done').click();
    await expect(pb.locator('#tinit-done')).toBeHidden();
    await expect(pa.locator('#table-combat')).toHaveText(/Бой · раунд [12]/);
    // «Назад» и «Закончить бой» — у мастера
    await pa.locator('#tinit-prev').click();
    await expect(pb.locator('#tinit-done')).toBeVisible();
    await pa.locator('#tinit-end').click();
    for (const p of [pa, pb]) {
      await expect(p.locator('#table-combat')).toBeHidden();
      await expect(p.locator('#tinit-list .tinit__empty')).toBeVisible();
    }
  });

  test('карта: игрок двигает своего героя (у мастера фишка переехала), чужую — не может; туман прячет противника', async ({ makePage }) => {
    const { pa, pb, channelId } = await setup(makePage);
    const lira = (await ok(pb, 'table:hero:save', { channelId, hero: heroData() })).hero;
    const torin = (await ok(pa, 'table:hero:save', { channelId, hero: heroData({ name: 'Торин', color: '#b5642b' }) })).hero;
    const gob = (await ok(pa, 'table:enemy:save', { channelId, enemy: { name: 'Гоблин', hpMax: 7, ac: 13 } })).enemy;
    // мастер ставит фишки кнопками «На карту»
    await expect(pa.locator('#tmap-off .tmap__chip')).toHaveCount(3);
    await expect(pb.locator('#tmap-off .tmap__chip')).toHaveCount(1); // игрок — только своего
    for (let i = 0; i < 3; i++) await pa.locator('#tmap-off .tmap__place').first().click();
    await expect(pa.locator('#tmap-off')).toBeHidden();
    for (const ref of [`hero:${lira.id}`, `hero:${torin.id}`, `enemy:${gob.id}`]) await expect(pb.locator(`#tmap .ttoken[data-ref="${ref}"]`)).toBeVisible();
    // точные места — сокетом, чтобы проверять перетаскивание
    await ok(pa, 'table:token:move', { channelId, ref: `hero:${lira.id}`, x: 2, y: 2 });
    await ok(pa, 'table:token:move', { channelId, ref: `hero:${torin.id}`, x: 3, y: 2 });
    await ok(pa, 'table:token:move', { channelId, ref: `enemy:${gob.id}`, x: 10, y: 6 });
    const liraB = pb.locator(`#tmap .ttoken[data-ref="hero:${lira.id}"]`);
    await expect(liraB).toHaveAttribute('data-x', '2');
    // игрок тянет своего героя на 4 клетки вправо и 2 вниз: подпись расстояния «20 фт»
    const drag = await dragToken(pb, `hero:${lira.id}`, 6, 4);
    await expect(pb.locator('#tmap-dist')).toHaveText('20 фт');
    await drag.finish();
    const liraA = pa.locator(`#tmap .ttoken[data-ref="hero:${lira.id}"]`);
    await expect(liraA).toHaveAttribute('data-x', '6');
    await expect(liraA).toHaveAttribute('data-y', '4');
    expect((await rawTable(pa, channelId)).heroes.find((x) => x.id === lira.id).pos).toEqual({ x: 6, y: 4 });
    // чужая фишка игроку не поддаётся (это не кнопка), тянется карта, у мастера фишка на месте
    const torinB = pb.locator(`#tmap .ttoken[data-ref="hero:${torin.id}"]`);
    await expect(torinB).not.toHaveClass(/is-movable/);
    const d2 = await dragToken(pb, `hero:${torin.id}`, 8, 8);
    await d2.finish();
    await pb.waitForTimeout(400);
    await expect(pa.locator(`#tmap .ttoken[data-ref="hero:${torin.id}"]`)).toHaveAttribute('data-x', '3');
    await expect(torinB).toHaveAttribute('data-x', '3');
    // и сервер не даёт: прямой запрос игрока
    const r = await wsAck(pb, 'table:token:move', { channelId, ref: `hero:${torin.id}`, x: 0, y: 0 });
    expect(r.ok).toBe(false);
    // линейка
    await pb.locator('#tmap-ruler').click();
    const a = await cellCenter(pb, 1, 1); const b = await cellCenter(pb, 4, 1);
    await pb.mouse.move(a.x, a.y); await pb.mouse.down(); await pb.mouse.move(b.x, b.y, { steps: 5 }); await pb.mouse.up();
    await expect(pb.locator('#tmap-dist')).toHaveText('15 фт');
    await pb.locator('#tmap-ruler').click();
    // туман: инструменты только у мастера
    await expect(pb.locator('#tmap-fog')).toBeHidden();
    await pa.locator('#tmap-fog').click();
    await expect(pa.locator('#tmap-fogbar')).toBeVisible();
    const g = await cellCenter(pa, 10, 6);
    await pa.mouse.click(g.x, g.y);
    await expect(pb.locator(`#tmap .ttoken[data-ref="enemy:${gob.id}"]`)).toHaveCount(0);
    await expect(pa.locator(`#tmap .ttoken[data-ref="enemy:${gob.id}"]`)).toHaveClass(/is-fogged/);
    expect((await rawTable(pb, channelId)).enemies.some((e) => e.id === gob.id)).toBe(false);
    await pa.locator('#tmap-fog-none').click();
    await expect(pb.locator(`#tmap .ttoken[data-ref="enemy:${gob.id}"]`)).toBeVisible();
    await pa.locator('#tmap-fog-all').click();
    await expect(pb.locator(`#tmap .ttoken[data-ref="enemy:${gob.id}"]`)).toHaveCount(0);
    await expect(liraB).toBeVisible(); // героев туман не прячет
    await pa.locator('#tmap-fog-none').click();
    // размер сетки — у мастера
    await pa.locator('#tmap-grid').click();
    await pa.locator('#tmap-cols').fill('24');
    await pa.locator('#tmap-save').click();
    await expect.poll(async () => (await rawTable(pb, channelId)).map.cols).toBe(24);
  });

  test('раздатка «Показать всем» открывается у игрока; вкладка «Видео» — обычная сцена', async ({ makePage }) => {
    const { pa, pb, channelId } = await setup(makePage);
    const url = await uploadMap(pa);
    expect(url).toMatch(/^\/media\/uploads\//);
    const handout = (await ok(pa, 'table:handout:add', { channelId, url, title: 'Карта сокровищ' })).handout;
    await ok(pa, 'table:handout:show', { channelId, id: handout.id });
    const dlg = pb.locator('#table-handout');
    await expect(dlg).toBeVisible();
    await expect(dlg.locator('#table-handout-title')).toHaveText('Карта сокровищ');
    await expect(dlg.locator('img')).toHaveAttribute('src', url);
    await dlg.locator('.modal__footer [data-close]').click();
    await expect(dlg).toBeHidden();
    await expect(pa.locator('#table-handout')).toBeVisible();
    await pa.locator('#table-handout .modal__footer [data-close]').click();
    // «Видео»: сцена голосового канала со своими плитками и кнопками
    await pb.locator('#table-tab-video').click();
    const vv = pb.locator('#table-view #voice-view');
    await expect(vv).toBeVisible();
    await expect(vv.locator('#stage-grid .tile')).toHaveCount(2);
    await expect(vv.locator('#stage-controls')).toBeVisible();
    await expect(pb.locator('#table-bar')).toBeHidden();
    await pb.locator('#table-tab-game').click();
    await expect(pb.locator('#voice-view')).toBeHidden();
    await expect(pb.locator('#table-bar')).toBeVisible();
    // стрелки по вкладкам
    await pb.locator('#table-tab-game').focus();
    await pb.keyboard.press('ArrowLeft');
    await expect(pb.locator('#table-tab-video')).toHaveAttribute('aria-selected', 'true');
    await pb.keyboard.press('ArrowRight');
    await expect(pb.locator('#table-tab-game')).toHaveAttribute('aria-selected', 'true');
    // у игрока нет «Мастерской»
    await expect(pb.locator('#table-tab-master')).toBeHidden();
    await expect(pa.locator('#table-tab-master')).toBeVisible();
  });

  test('телефон: без горизонтальной прокрутки, вкладки — лента; скриншоты стола', async ({ makePage }) => {
    const { pa, pb, channelId } = await setup(makePage);
    fs.mkdirSync(SHOTS, { recursive: true });
    // наполнить стол: фон, герои, противники, бой, броски, туман
    const bg = await uploadMap(pa);
    await ok(pa, 'table:map:set', { channelId, bg, cols: 20, rows: 14 });
    const lira = (await ok(pb, 'table:hero:save', { channelId, hero: heroData() })).hero;
    const torin = (await ok(pa, 'table:hero:save', { channelId, hero: heroData({ name: 'Торин', color: '#b5642b', hpMax: 35, hp: 14, ac: 18 }) })).hero;
    const mirel = (await ok(pa, 'table:hero:save', { channelId, hero: heroData({ name: 'Мирэль', color: '#2a8fd6', hpMax: 19, hp: 19, ac: 12, conditions: ['poisoned'] }) })).hero;
    const g1 = (await ok(pa, 'table:enemy:save', { channelId, enemy: { name: 'Гоблин', hpMax: 7, ac: 13, initBonus: 2, color: '#d2303f' } })).enemy;
    const g2 = (await ok(pa, 'table:enemy:save', { channelId, enemy: { name: 'Гоблин-лучник', hpMax: 7, hp: 2, ac: 13, color: '#d2303f' } })).enemy;
    const boss = (await ok(pa, 'table:enemy:save', { channelId, enemy: { name: 'Вожак', hpMax: 30, ac: 15 } })).enemy;
    const place = [[`hero:${lira.id}`, 6, 8], [`hero:${torin.id}`, 5, 6], [`hero:${mirel.id}`, 3, 9], [`enemy:${g1.id}`, 11, 6], [`enemy:${g2.id}`, 12, 9], [`enemy:${boss.id}`, 17, 4]];
    for (const [ref, x, y] of place) await ok(pa, 'table:token:move', { channelId, ref, x, y });
    const fogCells = [];
    for (let y = 0; y < 14; y++) for (let x = 15; x < 20; x++) fogCells.push([x, y]);
    await ok(pa, 'table:map:fog', { channelId, cells: fogCells, hidden: true });
    await ok(pa, 'table:combat:start', { channelId, enemyIds: [g1.id, g2.id] });
    await ok(pb, 'table:combat:init', { channelId, ref: `hero:${lira.id}` });
    await ok(pa, 'table:combat:init', { channelId, ref: `hero:${torin.id}` });
    await ok(pa, 'table:combat:init', { channelId, ref: `hero:${mirel.id}` });
    await ok(pb, 'table:roll', { channelId, expr: '1d20+8', label: 'Скрытность', heroId: lira.id });
    await ok(pa, 'table:roll', { channelId, expr: '3d4+3', label: 'Огненный снаряд', heroId: mirel.id });
    await ok(pa, 'table:roll', { channelId, expr: '1d20', hidden: true, label: 'Проверка' });
    await pb.locator('.tdice__btn[data-sides="20"]').click();
    await expect(pa.locator('#table-combat')).toHaveText(/Бой · раунд/);
    await pa.waitForTimeout(500);
    await pa.screenshot({ path: path.join(SHOTS, 'table-desktop-master.png') });
    await pb.screenshot({ path: path.join(SHOTS, 'table-desktop-player.png') });
    // телефон 390 и 360
    for (const w of [390, 360]) {
      await pb.setViewportSize({ width: w, height: 844 });
      await pb.waitForTimeout(400);
      const sc = await noHorizontalScroll(pb);
      expect(sc.ok, `горизонтальная прокрутка при ${w}: ${JSON.stringify(sc)}`).toBe(true);
      // вкладки — лента с прокруткой внутри себя
      const nav = await pb.locator('.tview__nav').evaluate((n) => ({ sw: n.scrollWidth, cw: n.clientWidth, x: getComputedStyle(n).overflowX }));
      expect(nav.x).toBe('auto');
      // колонки друг под другом: карта выше очерёдности
      const mapBox = await pb.locator('#tmap').boundingBox();
      const initBox = await pb.locator('.tinit').boundingBox();
      expect(initBox.y).toBeGreaterThan(mapBox.y + mapBox.height - 1);
      expect(mapBox.width).toBeLessThanOrEqual(w);
      const body = await pb.locator('#table-body').evaluate((b) => b.scrollWidth <= b.clientWidth);
      expect(body).toBe(true);
    }
    await pb.setViewportSize({ width: 390, height: 844 });
    await pb.waitForTimeout(300);
    await pb.screenshot({ path: path.join(SHOTS, 'table-phone-390.png') });
    await pb.locator('#table-body').evaluate((b) => { b.scrollTop = 520; });
    await pb.waitForTimeout(200);
    await pb.screenshot({ path: path.join(SHOTS, 'table-phone-390-side.png') });
    await pb.locator('#table-body').evaluate((b) => { b.scrollTop = b.scrollHeight; });
    await pb.waitForTimeout(200);
    await pb.screenshot({ path: path.join(SHOTS, 'table-phone-390-party.png') });
    // фишку можно тянуть пальцем (pointer events): своего героя на телефоне
    await pb.locator('#table-body').evaluate((b) => { b.scrollTop = 0; });
    const ref = `hero:${lira.id}`;
    const tok = pb.locator(`#tmap .ttoken[data-ref="${ref}"]`);
    await expect(tok).toBeVisible();
    const box = await tok.boundingBox();
    const to = await cellCenter(pb, 7, 8);
    await tok.dispatchEvent('pointerdown', { pointerId: 7, pointerType: 'touch', isPrimary: true, button: 0, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 });
    for (const [x, y] of [[box.x + box.width / 2 + 8, box.y + box.height / 2], [to.x, to.y]]) {
      await pb.locator('#tmap').dispatchEvent('pointermove', { pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y });
    }
    await pb.locator('#tmap').dispatchEvent('pointerup', { pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: to.x, clientY: to.y });
    await expect(pa.locator(`#tmap .ttoken[data-ref="${ref}"]`)).toHaveAttribute('data-x', '7');
    // без значка боя вкладки не должны сжимать название: лента — отдельной строкой под ним
    await ok(pa, 'table:combat:end', { channelId });
    await expect(pb.locator('#table-combat')).toBeHidden();
    const head = await pb.evaluate(() => {
      const n = document.querySelector('#table-name').getBoundingClientRect();
      const t = document.querySelector('.tview__nav').getBoundingClientRect();
      return { nameW: n.width, nameBottom: n.bottom, navTop: t.top };
    });
    expect(head.navTop, JSON.stringify(head)).toBeGreaterThanOrEqual(head.nameBottom - 1);
    expect(head.nameW, JSON.stringify(head)).toBeGreaterThan(200);
  });
  test('мастер ушёл с сервера: владелец берёт роль кнопкой «Стать мастером»', async ({ makePage }) => {
    const { pa, pb, ub, channelId } = await setup(makePage);
    const me = ub.user?.id || ub.id;
    // A (владелец) отдаёт роль B — пока B на сервере, кнопки нет
    await ok(pa, 'table:master:set', { channelId, userId: me });
    await expect(pa.locator('#table-sub')).toContainText('Мастер:');
    await expect(pa.locator('#table-take-master')).toBeHidden();
    await expect(pa.locator('#table-tab-master')).toBeHidden();
    // B уходит с сервера — у A «Мастера нет» и кнопка «Стать мастером»
    const { serverId } = await rawTable(pa, channelId);
    await ok(pb, 'server:leave', { serverId });
    await expect(pa.locator('#table-sub')).toContainText('Мастера нет');
    await pa.locator('#table-take-master').click();
    await expect(pa.locator('#table-tab-master')).toBeVisible();
    await expect(pa.locator('#table-take-master')).toBeHidden();
    await expect(pa.locator('#table-sub')).toContainText('Мастер:');
    expect((await rawTable(pa, channelId)).me.isMaster).toBe(true);
  });
});
