// v26: Remote Play — сторона стримера в приложении для ПК. Гость из голосового канала управляет игрой стримера:
// страница (кнопки, разрешения, передача команд — public/, server/) зовёт window.sozvonDesktop.remoteInput,
// главный процесс ещё раз проверяет каждое сообщение и САМ строит строки помощника sozvon-capture.exe --input
// (Windows: SendInput скан-кодами, мышь, виртуальные геймпады через ViGEmBus — desktop/native/capture/capture.cpp).
// Здесь — Electron из исходников desktop/ под Xvfb с подделкой помощника (tests/fixtures/fake-capture.cjs --input
// дописывает каждую полученную строку в SOZVON_FAKE_INPUT_LOG). Настоящий помощник — desktop/scripts/capture-smoke.cjs (CI).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { test, expect, _electron as electron } from '@playwright/test';
import { ROOT, BASE_URL } from './fixtures/env.js';
import { sleep } from './fixtures/api.js';

const DESKTOP = path.join(ROOT, 'desktop');
const ELECTRON = path.join(DESKTOP, 'node_modules', 'electron', 'dist', 'electron');
const FAKE = path.join(ROOT, 'tests', 'fixtures', 'fake-capture.cjs');
const require = createRequire(import.meta.url);
const VIGEM_URL = 'https://github.com/nefarius/ViGEmBus/releases/latest';

let xvfb = null;
test.beforeAll(async () => {
  if (!process.env.DISPLAY && fs.existsSync(ELECTRON)) {
    const disp = ':' + (90 + (Number(process.env.QA_PORT || 3200) % 9));
    xvfb = spawn('Xvfb', [disp, '-screen', '0', '1440x900x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
    process.env.DISPLAY = disp;
    await sleep(800);
  }
});
test.afterAll(() => {
  if (!xvfb) return;
  process.kill(xvfb.pid, 'SIGTERM');
  delete process.env.DISPLAY;
});

/** Подписки страницы: onState/onPanic → window.__ri (после перезагрузки страницы — заново) */
async function hookPage(win) {
  await expect.poll(() => win.evaluate(() => !!window.sozvonDesktop?.remoteInput).catch(() => false), { timeout: 20_000 }).toBe(true);
  await win.evaluate(() => {
    window.__ri = { states: [], panic: 0 };
    const ri = window.sozvonDesktop.remoteInput;
    ri.onState((s) => window.__ri.states.push(s));
    ri.onPanic(() => { window.__ri.panic++; });
  });
}

async function launch(env = {}, cfg = null) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-ri-'));
  if (cfg) fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify(cfg));
  const inputLog = path.join(userData, 'input.log');
  const app = await electron.launch({
    executablePath: ELECTRON,
    args: [DESKTOP, `--server=${BASE_URL}`, `--user-data-dir=${userData}`, '--no-sandbox', '--disable-gpu'],
    env: { ...process.env, SOZVON_ALLOW_INSECURE_LOCALHOST: '1', SOZVON_CAPTURE_FAKE: FAKE, SOZVON_FAKE_INPUT_LOG: inputLog, ...env },
    timeout: 60_000,
  });
  let win;
  await expect.poll(async () => {
    for (const w of app.windows()) if (w.url().startsWith(BASE_URL)) { win = w; return true; }
    return false;
  }, { timeout: 40_000 }).toBe(true);
  await win.waitForLoadState('domcontentloaded');
  await hookPage(win);
  const lines = () => (fs.existsSync(inputLog) ? fs.readFileSync(inputLog, 'utf8').split('\n').filter(Boolean) : []);
  const pid = await app.evaluate(() => process.pid);
  // нажать глобальное сочетание под Xvfb нечем — запоминаем обработчики, которые регистрирует приложение
  await app.evaluate(({ globalShortcut }) => {
    const orig = globalShortcut.register.bind(globalShortcut);
    globalThis.__accel = {};
    globalShortcut.register = (acc, cb) => { globalThis.__accel[acc] = cb; return orig(acc, cb); };
  });
  const panicRegistered = () => app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Control+Alt+Backspace'));
  return { app, win, lines, pid, panicRegistered };
}

const ri = (win, fn, arg) => win.evaluate(fn, arg);
const start = (win) => ri(win, () => window.sozvonDesktop.remoteInput.start());
const send = (win, batch) => ri(win, (b) => window.sozvonDesktop.remoteInput.send(b), batch);

test.describe('v26: Remote Play — ввод гостей у стримера (приложение для ПК)', () => {
  test.skip(!fs.existsSync(ELECTRON), 'нет desktop/node_modules (npm ci в desktop/)');
  test.setTimeout(120_000);

  test('проверка сообщений в главном процессе: строки строятся только из известных полей', () => {
    const { toLine, targetLine } = require('../desktop/src/remote-input.js');
    expect(toLine({ t: 'k', code: 'KeyW', d: true })).toBe('k 87 d');
    expect(toLine({ t: 'k', code: 'ArrowUp', d: false })).toBe('k 38 u');
    expect(toLine({ t: 'k', code: 'Space', d: true })).toBe('k 32 d');
    expect(toLine({ t: 'k', code: 'NumpadEnter', d: true })).toBe('k 269 d');
    expect(toLine({ t: 'k', code: 'ShiftLeft', d: true })).toBe('k 160 d');
    for (const code of ['MetaLeft', 'MetaRight', 'OSLeft', 'ContextMenu', 'Unknown', '', 'k 1 d\nreset', 'KeyW\n'])
      expect(toLine({ t: 'k', code, d: true })).toBeNull();
    expect(toLine({ t: 'k', code: 'KeyW', d: 'd' })).toBeNull();
    expect(toLine({ t: 'mm', x: 0, y: 1 })).toBe('m 0 65535');
    for (const [x, y] of [[5, 0.5], [-0.1, 0], [0.5, NaN], ['0.5', 0.5], [0.5, Infinity]]) expect(toLine({ t: 'mm', x, y })).toBeNull();
    expect(toLine({ t: 'mr', dx: -99999, dy: 0.4 })).toBe('r -2000 0');
    expect(toLine({ t: 'mr', dx: 0.2, dy: -0.4 })).toBeNull();
    expect(toLine({ t: 'mb', b: 2, d: false })).toBe('b 2 u');
    for (const b of [9, -1, 1.5, '1', 5]) expect(toLine({ t: 'mb', b, d: true })).toBeNull();
    expect(toLine({ t: 'mw', dy: 100 })).toBe('w -120 0');
    expect(toLine({ t: 'mw', dx: 10, dy: -5000 })).toBe('w 1200 12');
    expect(toLine({ t: 'gp', slot: 3, b: 0xffff, lt: 255.4, rt: 0, lx: -1e9, ly: 1e9, rx: NaN, ry: -0.6 })).toBe('p 3 63487 255 0 -32768 32767 0 -1');
    for (const m of [{ t: 'gp', slot: 4, b: 0 }, { t: 'gp', slot: 0, b: -1 }, { t: 'gp', slot: 0, b: 0x10000 }, { t: 'unplug', slot: 7 }])
      expect(toLine(m)).toBeNull();
    for (const m of [null, 'reset', 42, [], {}, { t: 'k 1 d\nreset' }, { t: 'pos' }, { t: 'target' }]) expect(toLine(m)).toBeNull();
    expect(targetLine(['--monitor', '-1920,0,1920,1080'])).toBe('target monitor -1920,0,1920,1080');
    expect(targetLine(['--hwnd', '1234'])).toBe('target hwnd 1234');
    expect(targetLine(['--hwnd', '12\nreset'])).toBeNull();
  });

  test('start/send/stop: главный процесс сам строит строки помощника, мусор и инъекции отброшены', async () => {
    const { app, win, lines, pid, panicRegistered } = await launch();
    try {
      const api = await ri(win, () => {
        const r = window.sozvonDesktop.remoteInput;
        return { supported: r.supported, vigemUrl: r.vigemUrl, keys: Object.keys(r).sort(), frozen: Object.isFrozen(r) };
      });
      expect(api).toEqual({ supported: true, vigemUrl: VIGEM_URL, keys: ['onPanic', 'onState', 'send', 'start', 'stop', 'supported', 'vigemUrl'], frozen: true });
      // до start() — ничего не отправляется и помощник не запущен
      await send(win, [{ t: 'k', code: 'KeyQ', d: true }]);
      await sleep(300);
      expect(lines()).toEqual([]);

      expect(await start(win)).toEqual({ ok: true, gamepad: true, panicKey: 'Ctrl+Alt+Backspace' });
      expect(lines()[0]).toBe(`start --input --protect-pid ${pid}`);
      expect(await panicRegistered()).toBe(true);
      await expect.poll(() => ri(win, () => window.__ri.states)).toEqual([{ active: true, gamepad: true }]);
      // повторный start — тот же помощник
      expect(await start(win)).toEqual({ ok: true, gamepad: true, panicKey: 'Ctrl+Alt+Backspace' });

      await send(win, [
        { t: 'k', code: 'KeyW', d: true }, { t: 'k', code: 'KeyW', d: false },
        { t: 'k', code: 'ArrowUp', d: true }, { t: 'k', code: 'Space', d: true },
        { t: 'mm', x: 0.5, y: 0.25 }, { t: 'mm', x: 1, y: 0 },
        { t: 'mr', dx: 5000, dy: -3.4 },
        { t: 'mb', b: 0, d: true }, { t: 'mb', b: 0, d: false }, { t: 'mb', b: 4, d: true },
        { t: 'mw', dx: 0, dy: 100 }, { t: 'mw', dx: -50, dy: -200 },
        { t: 'gp', slot: 1, b: 0x1001, lt: 300, rt: -5, lx: 40000, ly: -40000, rx: 1.6, ry: 'x' },
        { t: 'gp', slot: 1, b: 0, lt: 0, rt: 0, lx: 0, ly: 0, rx: 0, ry: 0 },
        { t: 'unplug', slot: 1 },
      ]);
      // мусор, опасное и попытки инъекции строк протокола
      await send(win, [
        { t: 'k', code: 'MetaLeft', d: true }, { t: 'k', code: 'OSRight', d: true }, { t: 'k', code: 'ContextMenu', d: true },
        { t: 'mb', b: 9, d: true }, { t: 'mm', x: 5, y: 0.5 }, { t: 'mm', x: '0.5', y: 0.5 },
        { t: 'k', code: 'k 1 d\nreset', d: true }, { t: 'k', code: 'KeyA', d: 'd' }, { t: 'k\nreset' }, 'k 1 d\nreset',
        { t: 'gp', slot: 4, b: 1 }, { t: 'gp', slot: 0, b: 'k 1 d' }, { t: 'pos' }, { t: 'target', x: 'monitor 0,0,1,1' },
        null, 42, [], { t: 'mw', dx: '1', dy: 2 }, { t: 'mr', dx: { n: 5 }, dy: 1 }, { t: 'mm', x: [0.5], y: 0.5 },
      ]);
      await ri(win, () => {
        const r = window.sozvonDesktop.remoteInput;
        r.send('k 1 d\nreset'); // не массив
        r.send({ 0: { t: 'reset' }, length: 1 });
      });
      await send(win, [{ t: 'k', code: 'KeyA', d: false }]); // метка конца: всё, что выше, уже обработано
      await expect.poll(() => lines().at(-1)).toBe('k 65 u');
      expect(lines().slice(1)).toEqual([
        'k 87 d', 'k 87 u', 'k 38 d', 'k 32 d',
        'm 32768 16384', 'm 65535 0',
        'r 2000 -3',
        'b 0 d', 'b 0 u', 'b 4 d',
        'w -120 0', 'w 240 -60',
        'p 1 4097 255 0 32767 -32768 2 0', 'p 1 0 0 0 0 0 0 0',
        'unplug 1',
        'k 65 u',
      ]);

      // stop() → reset и выход помощника; горячая клавиша снята; страница узнаёт
      await ri(win, () => window.sozvonDesktop.remoteInput.stop());
      await expect.poll(() => lines().slice(-2)).toEqual(['reset', 'exit']);
      expect(await panicRegistered()).toBe(false);
      await expect.poll(() => ri(win, () => window.__ri.states.at(-1))).toEqual({ active: false, gamepad: false });
      await send(win, [{ t: 'k', code: 'KeyQ', d: true }]);
      await sleep(500);
      expect(lines().at(-1)).toBe('exit');
    } finally {
      await app.close().catch(() => {});
    }
  });

  test('перезагрузка, падение страницы и горячая клавиша отключения: reset и выход помощника', async () => {
    const { app, win, lines, panicRegistered } = await launch();
    try {
      const starts = () => lines().filter((l) => l.startsWith('start ')).length;
      // 1) перезагрузка страницы
      expect((await start(win)).ok).toBe(true);
      await send(win, [{ t: 'k', code: 'KeyW', d: true }]);
      await expect.poll(() => lines().at(-1)).toBe('k 87 d');
      await win.reload();
      await expect.poll(() => lines().slice(-2)).toEqual(['reset', 'exit']);
      expect(await panicRegistered()).toBe(false);

      // 2) экстренное отключение (Ctrl+Alt+Backspace)
      await hookPage(win);
      expect(await start(win)).toEqual({ ok: true, gamepad: true, panicKey: 'Ctrl+Alt+Backspace' });
      expect(starts()).toBe(2);
      await send(win, [{ t: 'k', code: 'Space', d: true }, { t: 'mb', b: 2, d: true }]);
      await expect.poll(() => lines().at(-1)).toBe('b 2 d');
      expect(await app.evaluate(() => typeof globalThis.__accel['Control+Alt+Backspace'])).toBe('function');
      await app.evaluate(() => globalThis.__accel['Control+Alt+Backspace']());
      await expect.poll(() => ri(win, () => window.__ri.panic)).toBe(1);
      await expect.poll(() => lines().slice(-2)).toEqual(['reset', 'exit']);
      expect(await panicRegistered()).toBe(false);
      expect(await ri(win, () => window.__ri.states.at(-1))).toEqual({ active: false, gamepad: false });
      // после отключения ввод не доходит, пока страница снова не вызовет start()
      await send(win, [{ t: 'k', code: 'KeyQ', d: true }]);
      await sleep(400);
      expect(lines().at(-1)).toBe('exit');

      // 3) процесс страницы упал → reset и выход
      expect((await start(win)).ok).toBe(true);
      expect(starts()).toBe(3);
      await app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows().find((x) => /^https?:/.test(x.webContents.getURL()));
        w.webContents.forcefullyCrashRenderer();
      });
      await expect.poll(() => lines().slice(-2)).toEqual(['reset', 'exit']);
      expect(await panicRegistered()).toBe(false);
    } finally {
      await app.close().catch(() => {});
    }
  });

  test('цель мыши — транслируемый источник: свой захват и обработчик демонстрации', async () => {
    const { app, win, lines, pid } = await launch({}, { ownCapture: true });
    try {
      const disp = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().bounds);
      const mon = `${disp.x},${disp.y},${disp.width},${disp.height}`;
      // свой захват экрана запущен до Remote Play → помощник ввода стартует с его монитором
      const nc = await ri(win, async () => {
        const d = window.sozvonDesktop;
        const [src] = await d.getScreenSources({ types: ['screen'] });
        const r = await d.startNativeCapture({ sourceId: src.id });
        if (r.ok) await d.nativeCaptureControl(r.token, 'stop');
        return r.ok;
      });
      expect(nc).toBe(true);
      expect(await start(win)).toMatchObject({ ok: true });
      expect(lines()[0]).toBe(`start --input --monitor ${mon} --protect-pid ${pid}`);
      await ri(win, () => window.sozvonDesktop.remoteInput.stop());
      await expect.poll(() => lines().at(-1)).toBe('exit');
    } finally {
      await app.close().catch(() => {});
    }

    // штатный захват (getDisplayMedia): Remote Play уже идёт — помощнику уходит "target …"
    const B = await launch();
    try {
      expect(await start(B.win)).toMatchObject({ ok: true });
      expect(B.lines()[0]).toBe(`start --input --protect-pid ${B.pid}`);
      const disp = await B.app.evaluate(({ screen }) => screen.getPrimaryDisplay().bounds);
      // getDisplayMedia требует жеста пользователя — кнопка на странице
      await B.win.evaluate(() => {
        const btn = document.createElement('button');
        btn.id = 'ri-share';
        btn.textContent = 'share';
        btn.style.cssText = 'position:fixed;left:10px;top:10px;z-index:99999;width:80px;height:40px';
        btn.onclick = async () => {
          const d = window.sozvonDesktop;
          const [src] = await d.getScreenSources({ types: ['screen'] });
          await d.selectScreenSource(src.id, { audio: false });
          try {
            const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
            s.getTracks().forEach((t) => t.stop());
            window.__shared = 'ok';
          } catch (e) { window.__shared = String(e); }
        };
        document.body.appendChild(btn);
      });
      await B.win.click('#ri-share');
      await expect.poll(() => B.win.evaluate(() => window.__shared), { timeout: 30_000 }).toBe('ok'); // под Xvfb ~7 с
      await expect.poll(() => B.lines().at(-1)).toBe(`target monitor ${disp.x},${disp.y},${disp.width},${disp.height}`);
      // тот же источник ещё раз — строка не повторяется
      await B.win.evaluate(() => { window.__shared = null; });
      await B.win.click('#ri-share');
      await expect.poll(() => B.win.evaluate(() => window.__shared), { timeout: 30_000 }).toBe('ok');
      await send(B.win, [{ t: 'mm', x: 0.5, y: 0.5 }]);
      await expect.poll(() => B.lines().at(-1)).toBe('m 32768 32768');
      expect(B.lines().filter((l) => l.startsWith('target ')).length).toBe(1);
      // окна под Xvfb без оконного менеджера desktopCapturer не показывает — сопоставление источника и цели напрямую
      const NC = path.join(DESKTOP, 'src', 'native-capture.js');
      const targets = await B.app.evaluate((_e, nc) => {
        const { sourceTargetArgs } = process.mainModule.require(nc);
        return [sourceTargetArgs({ id: 'window:1234:0' }), sourceTargetArgs({ id: 'window:abc:0' }), sourceTargetArgs({ id: 'screen:0:0', display_id: '' })];
      }, NC);
      expect(targets).toEqual([['--hwnd', '1234'], null, ['--monitor', `${disp.x},${disp.y},${disp.width},${disp.height}`]]);
    } finally {
      await B.app.close().catch(() => {});
    }
  });

  test('помощник упал — перезапуск; клавиши, которые он держал, отпускаются заново', async () => {
    const { app, win, lines } = await launch({ SOZVON_CAPTURE_FAKE_INPUT: 'crash' });
    try {
      expect((await start(win)).ok).toBe(true);
      await send(win, [{ t: 'k', code: 'KeyW', d: true }]); // подделка «падает» на первой нажатой клавише
      await expect.poll(() => lines().filter((l) => l.startsWith('start ')).length, { timeout: 15_000 }).toBe(2);
      await expect.poll(() => lines().slice(1)).toEqual(['k 87 d', 'crash', lines()[0], 'k 87 u']);
      await expect.poll(() => ri(win, () => window.__ri.states)).toEqual([
        { active: true, gamepad: true },
        { active: false, gamepad: true, reason: 'restarting' },
        { active: true, gamepad: true },
      ]);
      await send(win, [{ t: 'k', code: 'KeyA', d: true }]);
      await expect.poll(() => lines().at(-1)).toBe('k 65 d');
      await ri(win, () => window.sozvonDesktop.remoteInput.stop());
      await expect.poll(() => lines().slice(-2)).toEqual(['reset', 'exit']);
    } finally {
      await app.close().catch(() => {});
    }
  });

  test('нет драйвера ViGEmBus: клавиатура и мышь работают, ссылка на драйвер открывается в браузере', async () => {
    const { app, win, lines } = await launch({ SOZVON_CAPTURE_FAKE_GAMEPAD: '0' });
    try {
      expect(await start(win)).toEqual({ ok: true, gamepad: false, reason: 'no-vigem', panicKey: 'Ctrl+Alt+Backspace' });
      await expect.poll(() => ri(win, () => window.__ri.states)).toEqual([{ active: true, gamepad: false, reason: 'no-vigem' }]);
      await send(win, [{ t: 'k', code: 'KeyD', d: true }, { t: 'mm', x: 0, y: 0 }]);
      await expect.poll(() => lines().slice(1)).toEqual(['k 68 d', 'm 0 0']);
      // подсказка «установите драйвер»: ссылка уходит в системный браузер (окно Astra её не открывает)
      await app.evaluate(({ shell }) => {
        globalThis.__opened = [];
        shell.openExternal = async (u) => { globalThis.__opened.push(u); };
      });
      await ri(win, () => window.open(window.sozvonDesktop.remoteInput.vigemUrl, '_blank'));
      await ri(win, () => {
        const a = document.createElement('a');
        a.href = window.sozvonDesktop.remoteInput.vigemUrl;
        a.textContent = 'ViGEmBus';
        document.body.appendChild(a);
        a.click();
      });
      await expect.poll(() => app.evaluate(() => globalThis.__opened)).toEqual([VIGEM_URL, VIGEM_URL]);
      expect(win.url().startsWith(BASE_URL)).toBe(true);
    } finally {
      await app.close().catch(() => {});
    }
  });

  test('без помощника (Linux без подделки): supported=false, start() честно отказывает', async () => {
    const { app, win, lines } = await launch({ SOZVON_CAPTURE_FAKE: '' });
    try {
      expect(await ri(win, () => window.sozvonDesktop.remoteInput.supported)).toBe(false);
      expect(await start(win)).toEqual({ ok: false, gamepad: false, reason: 'unavailable', panicKey: '' });
      await send(win, [{ t: 'k', code: 'KeyW', d: true }]);
      await sleep(300);
      expect(lines()).toEqual([]);
    } finally {
      await app.close().catch(() => {});
    }
  });
});
