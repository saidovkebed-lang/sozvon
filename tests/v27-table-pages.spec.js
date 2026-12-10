// v27: «Стол» — вкладки «Герои» (лист и мастер создания), «Кампания», «Мастерская» (public/js/table/heroes.js,
// wizard.js, campaign.js, master.js; docs/superpowers/specs/2026-12-10-dnd-table-design.md).
// Проверяется в настоящем приложении двумя браузерами (мастер = владелец сервера, игрок — по приглашению):
// новичок проходит мастер создания → герой виден второму; навык → бросок с верным модификатором в журнале;
// урон и лечение; права игрока; противник и запись мира; заметки мастера не уходят игроку;
// «Назначить игру» → карточка и «Иду»; телефон 390 без горизонтальной прокрутки.
// Скриншоты для глаз: SCREENS=1 → tests/screens-table-pages/ (не коммитятся).
import fs from 'node:fs';
import path from 'node:path';
import {
  test, expect, loginViaToken, createServerUI, inviteCode, joinServerUI, noHorizontalScroll,
} from './fixtures/ui.js';

const SHOTS = process.env.SCREENS ? 'tests/screens-table-pages' : null;
const TABLE = 'Подземелье';
const SRV = 'Стол QA';

/** emit с ack из браузера (сокет приложения) */
const wsAck = (p, ev, payload) => p.evaluate(([e, d]) => new Promise((res) => {
  window.__sozvon.socket.timeout(8000).emit(e, d, (err, r) => res(err ? { ok: false, error: 'timeout' } : r));
}), [ev, payload]);
const ok = (r) => { expect(r.ok, r.error).toBe(true); return r; };

/** Состояние стола, как его видит этот браузер (store.js) */
const tableState = (p, cid) => p.evaluate((id) => import('/js/table/store.js').then((m) => JSON.parse(JSON.stringify(m.getTable(id) || null))), cid);

/** Дождаться, что последний бросок в store — с этой подписью, и вернуть его */
async function lastRollOf(p, cid, label) {
  await expect.poll(async () => (await tableState(p, cid))?.rolls?.at(-1)?.label, { message: `бросок «${label}»` }).toBe(label);
  return (await tableState(p, cid)).rolls.at(-1);
}

const tableLink = (p) => p.locator('a.channel[data-table="1"]').filter({ has: p.locator('.channel__name', { hasText: TABLE }) }).first();

async function openTableUI(p) {
  await tableLink(p).click();
  await expect(p.locator('#table-view')).toBeVisible();
  await expect(p.locator('#table-tab-heroes')).toBeVisible();
}

async function tab(p, name) {
  await p.locator(`#table-tab-${name}`).click();
  const pane = p.locator(`#table-pane-${name}`);
  await expect(pane).toBeVisible();
  return pane;
}

/** Мастер A (владелец сервера, создаёт стол) + игрок B; стол открыт у обоих */
async function setup(makePage) {
  const pa = await makePage({ name: 'Мастер' });
  const ua = await loginViaToken(pa, 'tpm');
  await createServerUI(pa, SRV);
  const code = await inviteCode(pa);
  const pb = await makePage({ name: 'Игрок' });
  const ub = await loginViaToken(pb, 'tpp');
  await joinServerUI(pb, code, SRV);
  const serverId = await pa.evaluate(() => window.__sozvon.state.currentServerId);
  const c = ok(await wsAck(pa, 'channel:create', { serverId, name: TABLE, type: 'voice', table: true }));
  const cid = c.channel.id;
  await openTableUI(pa);
  await openTableUI(pb);
  const M = (ev, data = {}) => wsAck(pa, ev, { channelId: cid, ...data });
  const P = (ev, data = {}) => wsAck(pb, ev, { channelId: cid, ...data });
  return { pa, pb, ua, ub, cid, serverId, M, P };
}

/** Новичок проходит мастер создания: Плут, Полурослик, всё предложенное, имя */
async function wizardRogue(p, name) {
  const pane = await tab(p, 'heroes');
  const wiz = pane.locator('.tp-wizard');
  await expect(wiz, 'нет своего героя → сразу мастер создания').toBeVisible();
  await expect(wiz.locator('[aria-label="Что это значит"]')).toBeVisible();
  // 1. класс
  await wiz.locator('[data-cls="rogue"]').click();
  await expect(wiz.locator('.tp-wizard__aside')).toContainText('Плут');
  await wiz.locator('[data-wizard-next]').click();
  // 2. происхождение
  await wiz.locator('[data-race="halfling"]').click();
  await wiz.locator('[data-wizard-next]').click();
  // 3. характеристики — предложено по классу: ЛОВ 15 (+2 полурослик = 17, мод +3)
  await expect(wiz.locator('[data-base="dex"]')).toHaveValue('15');
  await wiz.locator('[data-wizard-next]').click();
  // 4. навыки — 4 предложено (Скрытность, Ловкость рук, Внимательность, Обман)
  await expect(wiz.locator('.tp-skill-pick[data-skill] input:checked')).toHaveCount(4);
  await wiz.locator('[data-wizard-next]').click();
  // 5. снаряжение
  await expect(wiz).toContainText('Рапира');
  await wiz.locator('[data-wizard-next]').click();
  // 6. имя и вид: без имени не пускает
  await wiz.locator('[data-wizard-create]').click();
  await expect(wiz.locator('.tp-wizard__pos')).toContainText('имя');
  await wiz.locator('input[data-fk="name"]').fill(name);
  await wiz.locator('[data-wizard-create]').click();
  await expect(pane.locator('.tp-hero-head__name')).toHaveText(name);
  return pane;
}

test.describe('v27 Стол: вкладки «Герои», «Кампания», «Мастерская»', () => {
  test('новичок создаёт героя в мастере → герой у второго игрока; бросок навыка с модификатором; урон и лечение', async ({ makePage }) => {
    const { pa, pb, cid } = await setup(makePage);
    const pane = await wizardRogue(pb, 'Тина Тихоступ');

    // сервер получил посчитанного героя: кость хитов 8 + ТЕЛ +2, КД 11 + ЛОВ +3, мастерство 2, экспертиза
    const sb = await tableState(pb, cid);
    const hero = sb.heroes.find((x) => x.name === 'Тина Тихоступ');
    expect(hero).toBeTruthy();
    expect(hero).toMatchObject({ cls: 'Плут', race: 'Полурослик', level: 1, hpMax: 10, hp: 10, ac: 14, prof: 2, speed: 25 });
    expect(hero.stats).toMatchObject({ dex: 17, con: 14, str: 8 });
    expect(hero.saves.sort()).toEqual(['dex', 'int']);
    expect(hero.skills).toEqual(expect.arrayContaining(['stealth', 'sleight', 'perception', 'deception']));
    expect(hero.expertise.sort()).toEqual(['sleight', 'stealth']);
    expect(hero.attacks.map((a) => a.name)).toContain('Рапира');

    // второй игрок (мастер) видит героя в группе
    const paneA = await tab(pa, 'heroes');
    const pick = paneA.locator(`[data-hero-pick="${hero.id}"]`);
    await expect(pick).toContainText('Тина Тихоступ');
    await expect(pick).toContainText('10');

    // навык: Скрытность = ЛОВ +3 + мастерство 2 × 2 (экспертиза) = +7
    await pane.locator('[data-roll-skill="stealth"]').click();
    await expect(pane.locator('.tp-rollbar[data-last-roll]')).toContainText('Навык: Скрытность');
    let roll = await lastRollOf(pb, cid, 'Навык: Скрытность');
    expect(roll).toMatchObject({ label: 'Навык: Скрытность', expr: '1d20+7', mod: 7, heroId: hero.id });
    await expect(pane.locator('.tp-rollbar__total')).toHaveText(String(roll.total));
    // в журнале на вкладке «Игра» у мастера
    await tab(pa, 'game');
    await expect(pa.locator('.tlog__row').first()).toContainText('Навык: Скрытность · 1d20+7');
    await expect(pa.locator('.tlog__row').first().locator('.tlog__total')).toHaveText(String(roll.total));

    // проверка характеристики: Сила 8 → −1; с помехой
    await pane.locator('[data-roll-mode="dis"]').click();
    await pane.locator('[data-roll-stat="str"]').click();
    await expect(pane.locator('.tp-rollbar[data-last-roll]')).toContainText('Проверка: Сила');
    roll = await lastRollOf(pb, cid, 'Проверка: Сила');
    expect(roll).toMatchObject({ label: 'Проверка: Сила', expr: '1d20-1', mod: -1, mode: 'dis' });
    expect(roll.dice.length).toBe(2);
    // переключатель одноразовый — следующий бросок обычный
    await pane.locator('[data-roll-save="dex"]').click();
    await expect(pane.locator('.tp-rollbar[data-last-roll]')).toContainText('Спасбросок: Ловкость');
    expect(await lastRollOf(pb, cid, 'Спасбросок: Ловкость')).toMatchObject({ expr: '1d20+5', mode: null });

    // атака: Рапира (ЛОВ +3, мастерство +2) → +5, урон 1d8+3
    await pane.locator('[data-roll-attack="0"]').click();
    await expect(pane.locator('.tp-rollbar[data-last-roll]')).toContainText('Атака: Рапира');
    expect(await lastRollOf(pb, cid, 'Атака: Рапира')).toMatchObject({ expr: '1d20+5' });
    await pane.locator('[data-roll-damage="0"]').click();
    await expect(pane.locator('.tp-rollbar[data-last-roll]')).toContainText('Урон: Рапира');
    expect(await lastRollOf(pb, cid, 'Урон: Рапира')).toMatchObject({ expr: '1d8+3' });

    // урон и лечение
    const now = pane.locator('.tp-hp__now');
    await expect(now).toHaveAttribute('data-hp', '10');
    await pane.locator('.tp-hp__amount').fill('4');
    await pane.locator('[data-hp-hurt]').click();
    await expect(now).toHaveAttribute('data-hp', '6');
    await expect(pane.locator('.tp-hp__amount')).toHaveValue('');
    await tab(pa, 'heroes');
    await expect(paneA.locator(`[data-hero-pick="${hero.id}"]`)).toContainText('6');
    await pane.locator('.tp-hp__amount').fill('2');
    await pane.locator('[data-hp-heal]').click();
    await expect(now).toHaveAttribute('data-hp', '8');
    // лечение не выше максимума; Enter в поле = урон
    await pane.locator('.tp-hp__amount').fill('50');
    await pane.locator('[data-hp-heal]').click();
    await expect(now).toHaveAttribute('data-hp', '10');
    await pane.locator('.tp-hp__amount').fill('3');
    await pane.locator('.tp-hp__amount').press('Enter');
    await expect(now).toHaveAttribute('data-hp', '7');

    // владелец правит свой лист: «Изменить» → заметки → «Сохранить»
    await pane.locator('[data-hero-edit]').click();
    await pane.locator('.tp-edit textarea').last().fill('Боится пауков.');
    await pane.locator('[data-edit-save]').click();
    await expect(pane.locator('.tp-hero-head__name')).toHaveText('Тина Тихоступ');
    await expect.poll(async () => (await tableState(pa, cid)).heroes.find((x) => x.id === hero.id)?.notes).toBe('Боится пауков.');
  });

  test('игрок: нет «Мастерской», чужого героя и кампанию не правит', async ({ makePage }) => {
    const { pa, pb, M, P } = await setup(makePage);
    // у мастера свой герой (через сокет), у игрока — нет
    const { hero } = ok(await M('table:hero:save', { hero: { name: 'Гаррет', cls: 'Воин', race: 'Человек', hpMax: 12, ac: 16 } }));
    ok(await M('table:campaign:save', { title: 'Тени над Ольховкой', tagline: 'Деревня, где пропадают дети', description: 'Ночью из леса слышен колокол.' }));

    // вкладка «Мастерская»: у мастера есть, у игрока скрыта
    await expect(pa.locator('#table-tab-master')).toBeVisible();
    await expect(pb.locator('#table-tab-master')).toBeHidden();

    // игрок открывает чужого героя: смотреть можно, править и бросать — нет
    const pane = await tab(pb, 'heroes');
    await expect(pane.locator('.tp-wizard')).toBeVisible();
    await pane.locator(`[data-hero-pick="${hero.id}"]`).click();
    await expect(pane.locator('.tp-hero-head__name')).toHaveText('Гаррет');
    await expect(pane.locator('[data-hero-edit]')).toHaveCount(0);
    await expect(pane.locator('[data-hero-delete]')).toHaveCount(0);
    await expect(pane.locator('[data-roll-skill="athletics"]')).toBeDisabled();
    await expect(pane.locator('[data-hp-hurt]')).toHaveCount(0);
    // и сервер не даст
    expect((await P('table:hero:save', { hero: { id: hero.id, name: 'Взлом' } })).ok).toBe(false);
    expect((await P('table:hero:hp', { heroId: hero.id, delta: -5 })).ok).toBe(false);

    // кампания у игрока только для чтения
    const camp = await tab(pb, 'campaign');
    await expect(camp.locator('.tp-camp-head')).toContainText('Тени над Ольховкой');
    await expect(camp).toContainText('Ночью из леса слышен колокол.');
    for (const sel of ['[data-campaign-edit]', '[data-recap-edit]', '[data-world-add]', '[data-world-edit]', '[data-session-add]', '[data-game-schedule]']) {
      await expect(camp.locator(sel), sel).toHaveCount(0);
    }
    await expect(camp.locator('[data-game]')).toContainText('Мастер ещё не назначил дату');
    expect((await P('table:campaign:save', { title: 'Моя кампания' })).ok).toBe(false);

    // мастер правит кампанию через окно — игрок видит новое название
    const campA = await tab(pa, 'campaign');
    await campA.locator('[data-campaign-edit]').click();
    const dlg = pa.locator('dialog.tp-dialog[open]');
    await expect(dlg).toBeVisible();
    await dlg.getByLabel('Название').fill('Тени над Ольховкой II');
    await dlg.locator('button[type=submit]').click();
    await expect(dlg).toHaveCount(0);
    await expect(camp.locator('.tp-camp-head')).toContainText('Тени над Ольховкой II');
    await expect(pb.locator('#table-name')).toContainText('Тени над Ольховкой II');

    // «Новый игрок? Создать героя» → мастер создания на вкладке «Герои»
    await camp.locator('[data-hero-create]').click();
    await expect(pb.locator('#table-pane-heroes .tp-wizard')).toBeVisible();
  });

  test('мастер: противник и запись мира; заметки мастера не приходят игроку', async ({ makePage }) => {
    const { pa, pb, cid } = await setup(makePage);
    // всё, что приходит игроку по сокету, — в копилку
    await pb.evaluate(() => { window.__seen = []; window.__sozvon.socket.onAny((ev, ...args) => window.__seen.push(JSON.stringify([ev, args]))); });

    const ws = await tab(pa, 'master');
    // противник: имя → «Добавить» → окно → «Сохранить»
    await ws.getByLabel('Имя нового противника').fill('Гоблин-лучник');
    await ws.locator('[data-enemy-add]').click();
    const dlg = pa.locator('dialog.tp-dialog[open]');
    await expect(dlg).toBeVisible();
    await expect(dlg.getByLabel('Имя')).toHaveValue('Гоблин-лучник');
    await dlg.getByLabel('Хиты, максимум').fill('9');
    await dlg.getByLabel('КД').fill('13');
    await dlg.getByLabel('Заметка').fill('Тайна: служит ведьме');
    await dlg.locator('button[type=submit]').click();
    await expect(dlg).toHaveCount(0);
    const card = ws.locator('.tp-enemy', { hasText: 'Гоблин-лучник' });
    await expect(card).toBeVisible();
    await expect(card.locator('.tp-enemy__hptext')).toHaveText('9 / 9');
    await expect(card).toContainText('КД 13');
    // урон противнику: 4 → 5 / 9
    await card.locator('.tp-hp__amount').fill('4');
    await card.locator('[data-enemy-hurt]').click();
    await expect(card.locator('.tp-enemy__hptext')).toHaveText('5 / 9');
    // игрок не видит противника вне карты и боя
    expect((await tableState(pb, cid)).enemies || []).toHaveLength(0);
    // «На карту» → игрок видит фишку, но без хитов и КД
    await card.locator('[data-enemy-map]').click();
    await expect(card).toContainText('на карте');
    await expect.poll(async () => ((await tableState(pb, cid)).enemies || []).length).toBe(1);
    const seenEnemy = (await tableState(pb, cid)).enemies[0];
    expect(seenEnemy.name).toBe('Гоблин-лучник');
    expect(seenEnemy.hp).toBeUndefined();
    expect(seenEnemy.ac).toBeUndefined();
    expect(seenEnemy.note).toBeUndefined();

    // запись мира
    const campA = await tab(pa, 'campaign');
    await campA.locator('[data-world-add]').first().click();
    const wdlg = pa.locator('dialog.tp-dialog[open]');
    await wdlg.getByLabel('Кто или что это').selectOption('ally');
    await wdlg.getByLabel('Название').fill('Мельник Тарас');
    await wdlg.getByLabel('Описание').fill('Добрый мельник, прячет беглецов в подвале.');
    await wdlg.locator('button[type=submit]').click();
    await expect(wdlg).toHaveCount(0);
    await expect(campA.locator('[data-world-id]', { hasText: 'Мельник Тарас' })).toBeVisible();
    const campB = await tab(pb, 'campaign');
    const entryB = campB.locator('[data-world-id]', { hasText: 'Мельник Тарас' });
    await expect(entryB).toContainText('прячет беглецов');
    await expect(entryB.locator('[data-world-edit], [data-world-delete]')).toHaveCount(0);

    // заметки мастера: автосохранение, «Сохранено»
    await tab(pa, 'master');
    const notes = ws.locator('[data-master-notes]');
    await notes.fill('Секрет: мельник — оборотень. Ключ под третьей ступенькой.');
    await expect(ws.locator('.tp-notes__status')).toHaveText(/Сохранено/, { timeout: 5000 });
    const sa = await tableState(pa, cid);
    expect(sa.master.notes).toBe('Секрет: мельник — оборотень. Ключ под третьей ступенькой.');
    // план: пункт → отметить сделанным
    await ws.getByLabel('Новый пункт плана').fill('Встреча у мельницы');
    await ws.locator('[data-plan-add]').click();
    await expect(ws.locator('.tp-plan')).toContainText('Встреча у мельницы');
    await expect.poll(async () => (await tableState(pa, cid)).master.plan.map((x) => x.text)).toContain('Встреча у мельницы');
    await ws.locator('.tp-plan__item', { hasText: 'Встреча у мельницы' }).locator('[data-plan-toggle]').click();
    await expect.poll(async () => (await tableState(pa, cid)).master.plan.find((x) => x.text === 'Встреча у мельницы')?.done).toBe(true);

    // скрытый бросок: мастер видит результат, игрок — только «Мастер бросил скрыто»
    await ws.getByLabel('Кубики').fill('1d20+3');
    await ws.getByLabel('Что бросаем').fill('Внимательность гоблина');
    await ws.locator('[data-hidden-roll]').click();
    await expect(ws.locator('.tp-hidden-roll__item').first()).toContainText('Внимательность гоблина');
    const hid = await lastRollOf(pa, cid, 'Внимательность гоблина');
    expect(hid).toMatchObject({ hidden: true, expr: '1d20+3' });
    await expect.poll(async () => (await tableState(pb, cid)).rolls?.at(-1)?.id).toBe(hid.id);
    const hidB = (await tableState(pb, cid)).rolls.at(-1);
    expect(hidB.total).toBeUndefined();
    expect(hidB.dice).toBeUndefined();
    await tab(pb, 'game');
    await expect(pb.locator('.tlog__row.is-hidden').first()).toContainText('Мастер бросил скрыто');

    // бой: отметить противника → «Начать бой»
    await card.locator('[data-enemy-select]').click();
    await ws.locator('[data-combat-start]').click();
    await expect(ws.locator('.tp-enemies__combat')).toContainText('Бой · раунд 1');
    await expect(card).toContainText('в бою');
    await expect.poll(async () => (await tableState(pb, cid)).combat?.active).toBe(true);

    // у игрока: ни заметок, ни плана, ни заметки противника — ни в состоянии, ни по сокету, ни на экране
    await pb.waitForTimeout(500);
    const sb = await tableState(pb, cid);
    expect(sb.master).toBeUndefined();
    const seen = await pb.evaluate(() => window.__seen.join('\n'));
    expect(seen).toContain('table:state');
    for (const secret of ['оборотень', 'третьей ступенькой', 'Встреча у мельницы', 'служит ведьме', 'Внимательность гоблина']) {
      expect(seen, `игрок получил «${secret}»`).not.toContain(secret);
      await expect(pb.locator('body')).not.toContainText(secret);
    }
  });

  test('«Назначить игру» → карточка ближайшей игры у всех, «Иду»; сессии кампании', async ({ makePage }) => {
    const { pa, pb, M } = await setup(makePage);
    await M('table:hero:save', { hero: { name: 'Гаррет' } });
    const campA = await tab(pa, 'campaign');
    await campA.locator('[data-game-schedule]').click();
    const dlg = pa.locator('dialog.tp-dialog[open]');
    await expect(dlg).toBeVisible();
    await expect(dlg.getByLabel('Название')).toHaveValue('Сессия 1');
    await dlg.getByLabel('Название').fill('Сессия 1: Колокол в лесу');
    await dlg.locator('button[type=submit]').click();
    await expect(dlg).toHaveCount(0);
    const cardA = campA.locator('.tp-game');
    await expect(cardA).toContainText('Колокол в лесу');
    await expect(cardA).toContainText('Следующая игра');
    await expect(cardA.locator('[data-going]')).toContainText('идёт 1');

    // игрок видит ту же карточку и отвечает «Иду»
    const campB = await tab(pb, 'campaign');
    const cardB = campB.locator('.tp-game');
    await expect(cardB).toContainText('Колокол в лесу');
    await expect(cardB.locator('[data-game-schedule], [data-game-edit]')).toHaveCount(0);
    await cardB.locator('[data-rsvp="going"]').click();
    await expect(cardB.locator('[data-rsvp="going"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(cardB.locator('[data-going]')).toContainText('идут 2');
    await expect(cardA.locator('[data-going]')).toContainText('идут 2');
    // передумал
    await cardB.locator('[data-rsvp="no"]').click();
    await expect(cardB.locator('[data-rsvp="no"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(cardA.locator('[data-going]')).toContainText('идёт 1');
    // событие сервера с каналом стола
    const ev = await pa.evaluate(() => Object.values(window.__sozvon.state.scheduledEvents || {}).find((e) => /Колокол/.test(e.title)));
    expect(ev?.channelId).toBeTruthy();

    // сессия кампании: мастер добавляет, игрок видит
    await campA.locator('[data-session-add]').click();
    const sdlg = pa.locator('dialog.tp-dialog[open]');
    await sdlg.getByLabel('Название').fill('Пропавшие дети');
    await sdlg.getByLabel(/Кратко|Что было/).fill('Нашли следы у мельницы.');
    await sdlg.locator('button[type=submit]').click();
    await expect(sdlg).toHaveCount(0);
    await expect(campB.locator('[data-session-id]', { hasText: 'Пропавшие дети' })).toBeVisible();
    await expect(campB.locator('[data-session-edit], [data-session-delete], [data-session-add]')).toHaveCount(0);
  });

  test('телефон 390: три вкладки без горизонтальной прокрутки (и мастер создания)', async ({ makePage }) => {
    const { pa, pb, M, ub } = await setup(makePage);
    // наполняем стол, чтобы проверять не пустые страницы
    ok(await M('table:campaign:save', {
      title: 'Тени над Ольховкой', tagline: 'Деревня, где пропадают дети', description: 'Ночью из леса слышен колокол. Староста просит о помощи.',
      recap: { title: 'Колокол в лесу', text: 'Группа нашла заброшенную часовню.', xp: 300, loot: ['Серебряный ключ', '12 золотых'] },
    }));
    ok(await M('table:world:save', { entry: { kind: 'villain', name: 'Ведьма Ягода', text: 'Живёт на болоте, ворует голоса.' } }));
    ok(await M('table:world:save', { entry: { kind: 'place', name: 'Заброшенная часовня с очень-очень длинным названием', text: 'Колокол без языка.' } }));
    ok(await M('table:session:save', { session: { title: 'Колокол в лесу', date: '2026-12-01', summary: 'Нашли часовню.' } }));
    ok(await M('table:hero:save', { hero: { name: 'Гаррет Длинноимённый-Сын-Бури', cls: 'Воин', race: 'Человек', hpMax: 12, ac: 16, ownerId: ub.user?.id || ub.id } }));
    ok(await M('table:enemy:save', { enemy: { name: 'Гоблин', hpMax: 7, ac: 15, attacks: [{ name: 'Скимитар', bonus: 4, damage: '1d6+2' }] } }));
    ok(await M('table:master:notes', { notes: 'Ведьма — сестра старосты.' }));
    ok(await M('table:master:plan', { plan: [{ text: 'Часовня', done: true }, { text: 'Болото', done: false }] }));

    const shot = async (p, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false }); } };

    // компьютер 1440 — для глаз
    for (const t of ['heroes', 'campaign', 'master']) {
      await tab(pa, t);
      await pa.waitForTimeout(150);
      await shot(pa, `${t}-desk`);
      if (SHOTS) {
        await pa.locator(`#table-pane-${t}`).evaluate((el) => { for (let x = el; x; x = x.parentElement) x.scrollTop = x.scrollHeight; });
        await pa.waitForTimeout(100);
        await shot(pa, `${t}-desk-end`);
      }
    }
    await pb.evaluate(() => window.scrollTo(0, 0));

    // телефон
    for (const p of [pa, pb]) await p.setViewportSize({ width: 390, height: 844 });
    for (const t of ['heroes', 'campaign', 'master']) {
      const pane = await tab(pa, t);
      await expect(pane.locator('.tp-page').first()).toBeVisible();
      await pa.waitForTimeout(150);
      const r = await noHorizontalScroll(pa);
      expect(r.ok, `вкладка ${t}: ${JSON.stringify(r)}`).toBe(true);
      const wide = await pane.evaluate((el) => {
        const w = el.getBoundingClientRect().right + 1;
        return [...el.querySelectorAll('*')].filter((x) => x.getBoundingClientRect().right > w && x.getClientRects().length && getComputedStyle(x).position !== 'fixed')
          .slice(0, 3).map((x) => `${x.tagName}.${x.className}`);
      });
      expect(wide, `вкладка ${t}: элементы шире экрана`).toEqual([]);
      await shot(pa, `${t}-mob`);
      if (SHOTS) {
        await pa.locator(`#table-pane-${t}`).evaluate((el) => { for (let x = el; x; x = x.parentElement) x.scrollTop = x.scrollHeight / 2; });
        await pa.waitForTimeout(100);
        await shot(pa, `${t}-mob-mid`);
      }
    }
    // игрок: лист героя на телефоне
    const pane = await tab(pb, 'heroes');
    await expect(pane.locator('.tp-hero-head__name')).toContainText('Гаррет');
    expect((await noHorizontalScroll(pb)).ok).toBe(true);
    // мастер создания на телефоне: превью под шагами
    await pane.locator('[data-hero-create]').click();
    const wiz = pane.locator('.tp-wizard');
    await expect(wiz).toBeVisible();
    expect((await noHorizontalScroll(pb)).ok).toBe(true);
    const [step, aside] = await Promise.all([wiz.locator('.tp-wizard__step').boundingBox(), wiz.locator('.tp-wizard__aside').boundingBox()]);
    expect(aside.y, 'превью под шагом').toBeGreaterThanOrEqual(step.y + step.height - 1);
    await shot(pb, 'wizard-mob');
    for (const c of ['bard', 'wizard']) await wiz.locator(`[data-cls="${c}"]`).click();
    await wiz.locator('[data-wizard-next]').click();
    expect((await noHorizontalScroll(pb)).ok).toBe(true);
    await pb.setViewportSize({ width: 1440, height: 900 });
    await wiz.locator('[data-wizard-back]').click();
    await shot(pb, 'wizard-desk');
  });
});
