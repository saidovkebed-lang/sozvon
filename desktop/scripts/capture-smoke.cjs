'use strict';
// Проверка sozvon-capture.exe на настоящей Windows (CI): кадры в stdout и по HTTP (--listen), звук, клавиши рации,
// медиасессии и ввод Remote Play (--input). Запуск: node scripts/capture-smoke.cjs [путь к exe]
// SMOKE_ONLY=input — только Remote Play; SMOKE_GAMEPAD=1 — драйвер ViGEmBus установлен, геймпад обязателен;
// SMOKE_ONLY=vigem-open | vigem-plug — по шагам: только шина ViGEmBus / плюс подключение одного геймпада
// (SMOKE_XUSB=false — драйвера Xbox 360 в системе нет: ожидается честный отказ "pad 0 fail" без зависания).
const { spawn } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');

const EXE = process.argv[2] || path.join(__dirname, '..', 'native', 'capture', 'build', 'sozvon-capture.exe');
const MAGIC = 0x31435a53;

function parse(buf) {
  const frames = [];
  let i = 0;
  while (i + 24 <= buf.length) {
    if (buf.readUInt32LE(i) !== MAGIC) throw new Error(`плохой заголовок на ${i}`);
    const len = buf.readUInt32LE(i + 12);
    if (i + 24 + len > buf.length) break;
    frames.push({ w: buf.readUInt32LE(i + 4), h: buf.readUInt32LE(i + 8), len, ts: Number(buf.readBigUInt64LE(i + 16)) });
    i += 24 + len;
  }
  return frames;
}

function runStdout() {
  return new Promise((resolve) => {
    const p = spawn(EXE, ['--monitor', '0,0,100,100', '--max-width', '1280', '--max-height', '720', '--fps', '30']);
    const chunks = [];
    let err = '';
    p.stdout.on('data', (c) => chunks.push(c));
    p.stderr.on('data', (c) => { err += c; });
    setTimeout(() => p.stdin.end(), 3000);
    p.on('exit', (code) => resolve({ code, frames: parse(Buffer.concat(chunks)), err }));
  });
}

function runListen() {
  return new Promise((resolve) => {
    const token = 'smoketoken0123456789';
    const p = spawn(EXE, ['--monitor', '0,0,100,100', '--fps', '30', '--listen', '--token', token, '--origin', 'https://example.org']);
    let out = '';
    let err = '';
    const chunks = [];
    p.stderr.on('data', (c) => { err += c; });
    p.stdout.on('data', (c) => {
      out += c;
      const m = out.match(/PORT (\d+)/);
      if (!m || out.includes('#got')) return;
      out += '#got';
      const req = http.get({ host: '127.0.0.1', port: Number(m[1]), path: `/${token}`, headers: { Origin: 'https://example.org' } }, (res) => {
        res.on('data', (c) => chunks.push(c));
        setTimeout(() => { req.destroy(); }, 3000);
      });
      req.on('error', () => {});
    });
    p.on('exit', (code) => resolve({ code, frames: parse(Buffer.concat(chunks)), err }));
    setTimeout(() => { try { p.kill(); } catch { /* ignore */ } }, 15000);
  });
}

// Звук без своего процесса (WASAPI process loopback): пакеты 'SZA1'. На серверах CI часто нет устройства вывода —
// тогда помощник честно выходит с кодом 4 («process loopback недоступен»): это не ошибка сборки.
function runAudio() {
  return new Promise((resolve) => {
    const token = 'smoketoken0123456789';
    const p = spawn(EXE, ['--audio-exclude-pid', String(process.pid), '--listen', '--token', token, '--origin', 'https://example.org']);
    let out = '';
    let err = '';
    const chunks = [];
    p.stderr.on('data', (c) => { err += c; });
    p.stdout.on('data', (c) => {
      out += c;
      const m = out.match(/PORT (\d+)/);
      if (!m || out.includes('#got')) return;
      out += '#got';
      const req = http.get({ host: '127.0.0.1', port: Number(m[1]), path: `/${token}`, headers: { Origin: 'https://example.org' } }, (res) => {
        res.on('data', (c) => chunks.push(c));
        setTimeout(() => { req.destroy(); }, 2500);
      });
      req.on('error', () => {});
    });
    p.on('exit', (code) => {
      const buf = Buffer.concat(chunks);
      let i = 0;
      let packets = 0;
      let frames = 0;
      let rate = 0;
      while (i + 24 <= buf.length) {
        if (buf.readUInt32LE(i) !== 0x31415a53) break;
        const len = buf.readUInt32LE(i + 12);
        if (i + 24 + len > buf.length) break;
        rate = buf.readUInt32LE(i + 4);
        frames += len / (buf.readUInt32LE(i + 8) * 2);
        packets++;
        i += 24 + len;
      }
      resolve({ code, packets, frames, rate, err });
    });
    setTimeout(() => { try { p.kill(); } catch { /* ignore */ } }, 15000);
  });
}

// Клавиши рации через Raw Input: READY, затем нажатие V (SendInput через PowerShell) → "d 86" / "u 86"
function runKeys() {
  return new Promise((resolve) => {
    const p = spawn(EXE, ['--keys', '--watch', '86']);
    let out = '';
    let err = '';
    p.stderr.on('data', (c) => { err += c; });
    p.stdout.on('data', (c) => {
      out += c;
      if (out.includes('READY') && !out.includes('#sent')) {
        out += '#sent';
        spawn('powershell', ['-NoProfile', '-Command', "(New-Object -ComObject WScript.Shell).SendKeys('v')"], { stdio: 'ignore' });
      }
    });
    setTimeout(() => { p.stdin.end(); }, 6000);
    p.on('exit', (code) => resolve({ code, ready: out.includes('READY'), down: /d 86/.test(out), up: /u 86/.test(out), err }));
  });
}

// Что играет (--media, системные медиасессии): READY, затем строки JSON {"t":"media","sessions":[…]} (на раннере CI
// медиасессий нет — пустой список или ничего за 3 с — это нормально); конец stdin — выход с кодом 0.
function runMedia(ms = 3000) {
  return new Promise((resolve) => {
    const p = spawn(EXE, ['--media']);
    let out = '';
    let err = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (c) => { out += c; });
    p.stderr.on('data', (c) => { err += c; });
    setTimeout(() => { p.stdin.end(); }, ms);
    const kill = setTimeout(() => { try { p.kill(); } catch { /* ignore */ } }, 15000);
    p.on('exit', (code) => {
      clearTimeout(kill);
      const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      let bad = 0;
      const sessions = [];
      const msgs = [];
      for (const l of lines.slice(1)) {
        try {
          const m = JSON.parse(l);
          if (m.t !== 'media' || !Array.isArray(m.sessions)) bad++;
          else { sessions.push(...m.sessions); msgs.push(m.sessions); }
        } catch { bad++; }
      }
      resolve({ code, ready: lines[0] === 'READY', json: lines.length - 1, bad, sessions, msgs, err });
    });
  });
}

// Своя медиасессия (PowerShell: MediaPlayer + SystemMediaTransportControls) — проверка UTF-8/экранирования JSON
// на настоящих данных. На серверной Windows без Media Foundation сессия может не появиться — тогда только сообщение.
const SMTC_TITLE = 'Тест «Astra» "кавычки" \\ слэш';
function fakeSession() {
  const ps1 = path.join(require('node:os').tmpdir(), `astra-smtc-${process.pid}.ps1`);
  const q = (s) => `'${s.replace(/'/g, "''")}'`;
  require('node:fs').writeFileSync(ps1, '\ufeff' + [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
    '$null = [Windows.Media.Playback.MediaPlayer, Windows.Media.Playback, ContentType = WindowsRuntime]',
    '$p = New-Object Windows.Media.Playback.MediaPlayer',
    '$p.CommandManager.IsEnabled = $false',
    '$c = $p.SystemMediaTransportControls',
    '$c.IsEnabled = $true; $c.IsPlayEnabled = $true; $c.IsPauseEnabled = $true',
    '$c.PlaybackStatus = [Windows.Media.MediaPlaybackStatus]::Playing',
    '$u = $c.DisplayUpdater',
    '$u.Type = [Windows.Media.MediaPlaybackType]::Music',
    `$u.MusicProperties.Title = ${q(SMTC_TITLE)}`,
    "$u.MusicProperties.Artist = 'Astra Smoke'",
    "$u.MusicProperties.AlbumTitle = 'Smoke Album'",
    '$u.Update()',
    // длина 200 с, позиция 42 с — проверка durationMs/positionMs
    '$t = New-Object Windows.Media.SystemMediaTransportControlsTimelineProperties',
    '$t.StartTime = [TimeSpan]::Zero; $t.MinSeekTime = [TimeSpan]::Zero',
    '$t.EndTime = [TimeSpan]::FromSeconds(200); $t.MaxSeekTime = [TimeSpan]::FromSeconds(200)',
    '$t.Position = [TimeSpan]::FromSeconds(42)',
    '$c.UpdateTimelineProperties($t)',
    'Write-Output "SMTC-OK"',
    // через 3 с — пауза: помощник должен прислать строку с playing:false
    'Start-Sleep -Seconds 3',
    '$c.PlaybackStatus = [Windows.Media.MediaPlaybackStatus]::Paused',
    'Write-Output "SMTC-PAUSED"',
    'Start-Sleep -Seconds 12',
  ].join('\r\n'), 'utf8');
  const p = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  p.stdout.on('data', (c) => { log += c; });
  p.stderr.on('data', (c) => { log += c; });
  return { stop: () => { try { p.kill(); } catch { /* ignore */ } }, log: () => log };
}

// Remote Play (--input): READY (на раннере драйвера ViGEmBus нет → "gamepad=0 reason=no-vigem"), курсор после "m" —
// в нужной точке цели ("pos" = GetCursorPos), клавиши через SendInput доходят до Raw Input (второй помощник --keys):
// стрелка — с флагом EXTENDEDKEY (иначе Raw Input увидел бы цифру блока VK_NUMPAD8), Win игнорируется, "reset"
// отпускает удержанное; кнопки/колесо/геймпад/мусор — без падения; конец stdin — выход 0.
// SMOKE_GAMEPAD=1 — драйвер ViGEmBus установлен: требуется "gamepad=1" и "pad 0 ok" (состояние читается через XInput).
const lineReader = (stream) => {
  const st = { text: '', lines: [] };
  stream.setEncoding('utf8');
  stream.on('data', (c) => {
    st.text += c;
    const parts = st.text.split(/\r?\n/);
    st.text = parts.pop();
    st.lines.push(...parts.map((l) => l.trim()).filter(Boolean));
  });
  return st;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 5000) {
  for (let t = 0; t < ms; t += 50) { const v = fn(); if (v) return v; await sleep(50); }
  return fn();
}

// Обещание с пределом по времени: не уложилось — fallback (смок не должен висеть часами)
const within = (promise, ms, fallback) => Promise.race([promise, sleep(ms).then(() => fallback)]);
const say = (m) => console.log(`   ${m}`);

/** Состояние XInput всех четырёх слотов одним PowerShell (P/Invoke xinput1_4.dll): ["OK b lt rt lx ly rx ry" | "ERR код", …] */
async function xinputStates() {
  const ps = [
    "Add-Type -TypeDefinition @'",
    'using System; using System.Runtime.InteropServices;',
    'public static class XI {',
    '  [StructLayout(LayoutKind.Sequential)] public struct S { public uint pkt; public ushort b; public byte lt; public byte rt; public short lx; public short ly; public short rx; public short ry; }',
    '  [DllImport("xinput1_4.dll")] public static extern uint XInputGetState(uint i, out S s);',
    '}',
    "'@",
    'for ($i = 0; $i -lt 4; $i++) {',
    '  $s = New-Object XI+S',
    '  $r = [XI]::XInputGetState($i, [ref]$s)',
    '  if ($r -ne 0) { Write-Output "ERR $r" } else { Write-Output ("OK " + $s.b + " " + $s.lt + " " + $s.rt + " " + $s.lx + " " + $s.ly + " " + $s.rx + " " + $s.ry) }',
    '}',
  ].join('\r\n');
  const p = spawn('powershell', ['-NoProfile', '-Command', ps], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  p.stdout.on('data', (c) => { out += c; });
  p.stderr.on('data', (c) => { out += c; });
  const done = new Promise((resolve) => { p.on('close', resolve); p.on('error', resolve); });
  if ((await within(done, 30000, 'timeout')) === 'timeout') {
    try { p.kill(); } catch { /* ignore */ }
    return [`таймаут PowerShell: ${out.trim()}`];
  }
  return out.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

/** Завершить помощник концом stdin: код выхода; null — не вышел и за 10 с (тогда kill) */
async function finish(p, closed) {
  try { p.stdin.end(); } catch { /* ignore */ }
  const code = await within(closed, 10000, 'timeout');
  if (code !== 'timeout') return code;
  try { p.kill(); } catch { /* ignore */ }
  await within(closed, 5000, null);
  return null;
}

// ViGEmBus по шагам (отдельные шаги CI: если виртуальная машина раннера «теряется», видно, на каком действии):
// SMOKE_ONLY=vigem-open — только открытие шины и проверка версии (READY gamepad=1);
// SMOKE_ONLY=vigem-plug — плюс подключение одного геймпада ("pad 0 ok") и отключение по концу stdin.
async function runVigem({ plug }) {
  console.log(`== ViGEmBus: ${plug ? 'подключение геймпада' : 'открытие шины'}`);
  const p = spawn(EXE, ['--input', '--monitor', '100,100,400,300']);
  const out = lineReader(p.stdout);
  const errOut = lineReader(p.stderr);
  const closed = new Promise((resolve) => p.on('close', resolve));
  await waitFor(() => out.lines[0], 15000);
  const ready = out.lines[0] || '(нет)';
  say(`первая строка: ${ready}`);
  let ok = ready === 'READY gamepad=1';
  if (ok && plug) {
    // SMOKE_XUSB=false — в системе нет функционального драйвера Xbox 360 (xusb22.sys; на Windows Server его нет):
    // шина примет подключение, но геймпад не «оживёт» — ждём честный "pad 0 fail" без зависания, помощник жив
    const noXusb = process.env.SMOKE_XUSB === 'false';
    try { p.stdin.write('p 0 1 0 0 0 0 0 0\n'); } catch { /* вышел */ }
    const pad = await waitFor(() => out.lines.find((l) => /^pad 0 /.test(l)), 20000);
    say(`геймпад: ${pad || 'нет ответа за 20 с'}${noXusb ? ' (драйвера Xbox 360 нет — ожидается fail)' : ''}`);
    if (pad !== (noXusb ? 'pad 0 fail' : 'pad 0 ok')) ok = false;
    else await sleep(noXusb ? 200 : 2000);
    try { p.stdin.write('pos\n'); } catch { /* вышел */ }
    if (!(await waitFor(() => out.lines.find((l) => l.startsWith('pos ')), 3000))) { say('помощник не отвечает после подключения'); ok = false; }
  }
  const code = await finish(p, closed);
  for (const l of errOut.lines) say(`[помощник] ${l}`);
  say(`код выхода ${code === null ? '— не завершился за 15 с' : code}`);
  return ok && code === 0;
}

// Своё окно-«песочница» (WinForms через PowerShell, поверх всех, держит передний план): клавиши и кнопки смока
// попадают в него, а не в окна раннера (средняя кнопка по вкладке терминала закрыла бы его — «runner has received a
// shutdown signal»). Печатает, что получило: "MD|MU Left|Middle|Right|XButton1|XButton2", "KD|KU код",
// "WH|HW дельта" (WM_MOUSEWHEEL/WM_MOUSEHWHEEL окна) и "LLV|LLH дельта" — то же из низкоуровневого хука мыши, т. е.
// ровно то, что ввёл SendInput (не зависит от того, какому окну Windows отдала колесо);
// каждые 300 мс — "FG True|False PID" (на переднем ли плане).
const FORM_CS = `
using System; using System.Drawing; using System.Runtime.InteropServices; using System.Windows.Forms;
public class SmokeForm : Form {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, LL fn, IntPtr mod, uint tid);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int code, IntPtr w, IntPtr l);
  [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
  public delegate IntPtr LL(int code, IntPtr w, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] struct MS { public int x; public int y; public uint data; public uint flags; public uint time; public IntPtr extra; }
  static LL keep; static IntPtr hook;
  static void Say(string s) { Console.Out.WriteLine(s); Console.Out.Flush(); }
  public SmokeForm(int x, int y, int w, int h) {
    Text = "Astra smoke"; TopMost = true; StartPosition = FormStartPosition.Manual; FormBorderStyle = FormBorderStyle.None; KeyPreview = true;
    Location = new Point(x, y); Size = new Size(w, h);
    MouseDown += (s, e) => Say("MD " + e.Button);
    MouseUp += (s, e) => Say("MU " + e.Button);
    KeyDown += (s, e) => Say("KD " + (int)e.KeyCode);
    KeyUp += (s, e) => Say("KU " + (int)e.KeyCode);
    var t = new Timer(); t.Interval = 300;
    t.Tick += (s, e) => { if (GetForegroundWindow() != Handle) SetForegroundWindow(Handle); Say("FG " + (GetForegroundWindow() == Handle ? "True" : "False") + " " + System.Diagnostics.Process.GetCurrentProcess().Id); };
    Shown += (s, e) => { Activate(); t.Start(); };
    var q = new Timer(); q.Interval = 90000; q.Tick += (s, e) => Close(); q.Start();
    keep = Hook;
    hook = SetWindowsHookEx(14, keep, GetModuleHandle(null), 0);
    if (hook == IntPtr.Zero) Say("LL-HOOK-FAIL " + Marshal.GetLastWin32Error());
  }
  static IntPtr Hook(int code, IntPtr w, IntPtr l) {
    if (code >= 0) {
      int m = w.ToInt32();
      if (m == 0x020A || m == 0x020E) { MS d = (MS)Marshal.PtrToStructure(l, typeof(MS)); Say((m == 0x020A ? "LLV " : "LLH ") + (short)(d.data >> 16)); }
    }
    return CallNextHookEx(hook, code, w, l);
  }
  protected override void WndProc(ref Message m) {
    if (m.Msg == 0x020A || m.Msg == 0x020E) Say((m.Msg == 0x020A ? "WH " : "HW ") + (short)((m.WParam.ToInt64() >> 16) & 0xFFFF));
    base.WndProc(ref m);
  }
}`;
function sandboxForm(x, y, w, h) {
  const ps1 = path.join(require('node:os').tmpdir(), `astra-form-${process.pid}-${x}-${y}.ps1`);
  require('node:fs').writeFileSync(ps1, '﻿' + [
    'Add-Type -AssemblyName System.Windows.Forms, System.Drawing',
    "Add-Type -WarningAction SilentlyContinue -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'",
    FORM_CS.trim(),
    "'@",
    `[System.Windows.Forms.Application]::Run((New-Object SmokeForm -ArgumentList ${x}, ${y}, ${w}, ${h}))`,
  ].join('\r\n'), 'utf8');
  const p = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], { stdio: ['ignore', 'pipe', 'pipe'] });
  p.on('error', (e) => say(`(PowerShell: ${e.message})`));
  const out = lineReader(p.stdout);
  const errs = lineReader(p.stderr);
  return {
    // PID формы, когда она на переднем плане; null — не вышла за 15 с
    fg: async () => {
      const l = await waitFor(() => out.lines.find((s) => s.startsWith('FG True ')), 15000);
      if (!l) say(`(своё окно не вышло на передний план: ${out.lines.slice(-1)[0] || 'нет вывода'} ${errs.lines.slice(0, 8).join(' / ')})`);
      return l ? l.split(' ')[2] : null;
    },
    events: () => out.lines.filter((l) => !l.startsWith('FG ')),
    stop: () => { try { p.kill(); } catch { /* ignore */ } },
  };
}

async function runInput({ gamepad = false } = {}) {
  console.log('== input (Remote Play)');
  const r = { ok: true };
  const fail = (m) => { r.ok = false; say(`ОШИБКА: ${m}`); };
  // окно-песочница: 600,400 300x200 (экран раннера 1024x768)
  const form = sandboxForm(600, 400, 300, 200);
  const formPid = await form.fg();
  // 65 A, 38 стрелка вверх, 104 цифра 8 блока (стрелка без EXTENDEDKEY), 160 левый Shift, 91 Win
  const keys = spawn(EXE, ['--keys', '--watch', '65,38,104,160,91']);
  const kout = lineReader(keys.stdout);
  const keysClosed = new Promise((resolve) => keys.on('close', resolve));
  const p = spawn(EXE, ['--input', '--monitor', '100,100,400,300']);
  const out = lineReader(p.stdout);
  const errOut = lineReader(p.stderr);
  const closed = new Promise((resolve) => p.on('close', resolve));
  let shown = 0;
  const flushErr = () => { while (shown < errOut.lines.length) say(`[помощник] ${errOut.lines[shown++]}`); };
  const cmd = (l) => { try { p.stdin.write(`${l}\n`); } catch { /* помощник вышел */ } };
  const pos = async () => {
    const n = out.lines.filter((l) => l.startsWith('pos ')).length;
    cmd('pos');
    const got = await waitFor(() => out.lines.filter((l) => l.startsWith('pos '))[n], 3000);
    if (!got) return null;
    const [, x, y] = got.split(' ').map(Number);
    return { x, y };
  };
  await waitFor(() => out.lines[0] && kout.lines[0], 8000);
  r.ready = out.lines[0] || '(нет)';
  say(`первая строка: ${r.ready}`);
  flushErr();
  if (!/^READY gamepad=(1|0 reason=(no-vigem|error))$/.test(r.ready)) fail(`первая строка ${JSON.stringify(r.ready)}`);
  if (gamepad && r.ready !== 'READY gamepad=1') fail('ожидался ViGEmBus (SMOKE_GAMEPAD=1)');

  // абсолютная мышь (без нажатий): цель 100,100 400x300 → центр (300,250), углы (100,100) и (499,399);
  // затем цель 0,0 200x200 → центр (100,100)
  const expectPos = [];
  for (const [line, x, y] of [['m 32768 32768', 300, 250], ['m 0 0', 100, 100], ['m 65535 65535', 499, 399]]) {
    cmd(line);
    expectPos.push([line, x, y, await pos()]);
  }
  cmd('target monitor 0,0,200,200');
  cmd('m 32768 32768');
  expectPos.push(['target 0,0,200,200 + m 32768 32768', 100, 100, await pos()]);
  // курсор не двигается вовсе (нет интерактивного рабочего стола) — точность не проверить
  const moved = new Set(expectPos.map(([, , , q]) => (q ? `${q.x},${q.y}` : '?'))).size > 1;
  for (const [line, x, y, q] of expectPos) {
    const good = q && Math.abs(q.x - x) <= 2 && Math.abs(q.y - y) <= 2;
    say(`${line} → курсор ${q ? `${q.x},${q.y}` : '?'} (ожидалось ${x},${y})${good ? '' : ' ✗'}`);
    if (moved && !good) fail(`курсор не там после «${line}»`);
  }
  if (!moved) say('(курсор не двигается — у раннера нет интерактивного рабочего стола? проверено только, что помощник не падает)');
  const before = await pos();
  cmd('r 40 -20');
  const after = await pos();
  say(`r 40 -20 → ${before ? `${before.x},${before.y}` : '?'} → ${after ? `${after.x},${after.y}` : '?'} (с «повышенной точностью» Windows сдвиг может отличаться)`);
  if (moved && before && after && after.x <= before.x) fail('относительное движение не сдвинуло курсор');

  if (formPid) {
    // клавиатура (передний план — своё окно): SendInput скан-кодами → Raw Input второго помощника
    for (const l of ['k 160 d', 'k 160 u', 'k 38 d', 'k 38 u', 'k 91 d', 'k 91 u', 'k 65 d']) cmd(l);
    await waitFor(() => kout.lines.includes('d 65'), 3000);
    cmd('reset'); // A удерживается — reset должен отпустить
    await waitFor(() => kout.lines.includes('u 65'), 3000);
    const kl = kout.lines.slice(1);
    say(`Raw Input: ${kl.join(', ') || '(ничего)'}`);
    if (kl.length) {
      for (const k of ['d 160', 'u 160', 'd 38', 'u 38', 'd 65', 'u 65']) if (!kl.includes(k)) fail(`Raw Input не увидел «${k}»`);
      if (kl.some((l) => / 104$/.test(l))) fail('стрелка пришла как цифра блока (нет EXTENDEDKEY)');
      if (kl.some((l) => / 91$/.test(l))) fail('клавиша Win не должна передаваться');
    } else {
      say('(Raw Input ничего не увидел — нет интерактивного рабочего стола? проверено только, что помощник не падает)');
    }

    // кнопки (номера как в DOM) и колесо — над своим окном: цель = окно-песочница, курсор в его центр
    cmd('target monitor 600,400,300,200');
    cmd('m 32768 32768');
    const c = await pos();
    say(`курсор над своим окном: ${c ? `${c.x},${c.y}` : '?'} (ожидалось 750,500)`);
    if (moved && !(c && Math.abs(c.x - 750) <= 2 && Math.abs(c.y - 500) <= 2)) fail('курсор не над своим окном');
    const n0 = form.events().length;
    for (const l of ['b 0 d', 'b 0 u', 'b 1 d', 'b 1 u', 'b 2 d', 'b 2 u', 'b 3 d', 'b 3 u', 'b 4 d', 'b 4 u', 'w 120 0', 'w -120 0', 'w 0 120']) cmd(l);
    const want = ['MD Left', 'MU Left', 'MD Middle', 'MU Middle', 'MD Right', 'MU Right', 'MD XButton1', 'MU XButton1',
      'MD XButton2', 'MU XButton2', 'LLV 120', 'LLV -120', 'LLH 120']; // колесо: вверх +120, вниз −120, вправо +120
    await waitFor(() => want.every((w) => form.events().slice(n0).includes(w)), 4000);
    const ev = form.events().slice(n0);
    say(`своё окно получило: ${ev.join(', ') || '(ничего)'}`);
    if (ev.some((e) => e.startsWith('LL-HOOK-FAIL'))) say('(хук мыши не поставился — колесо проверено только по сообщениям окна)');
    if (moved) for (const w of want) if (!ev.includes(w) && !(w.startsWith('LL') && ev.some((e) => e.startsWith('LL-HOOK-FAIL')))) fail(`не получено «${w}»`);
  } else {
    say('(клавиатура и кнопки не проверены: без своего окна на переднем плане ввод ушёл бы в окна раннера)');
  }

  // мусор — без падения (цель — своё окно: сдвиг курсора от "m" безвреден)
  for (const l of ['zzz', 'k', 'k x d', 'b 9 d', 'p 9 1 1 1 1 1 1 1', 'target monitor 0,0,0,0', 'target hwnd 0', 'x'.repeat(500),
    'm 99999999999999999999 -5']) cmd(l);
  if (!(await pos())) fail('помощник не отвечает после мусорных строк');
  flushErr();

  // геймпад: без драйвера — молча ничего; с драйвером — "pad 0 ok" и состояние в XInput
  say('геймпад: p 0 4097 200 10 32767 -32768 100 -100');
  cmd('p 0 4097 200 10 32767 -32768 100 -100');
  if (r.ready === 'READY gamepad=1') {
    const pad = await waitFor(() => out.lines.find((l) => /^pad 0 /.test(l)), 15000);
    flushErr();
    say(`геймпад: ${pad || 'нет ответа за 15 с'}`);
    if (pad !== 'pad 0 ok') fail('виртуальный геймпад не подключился');
    else {
      await sleep(1000);
      const xs = await xinputStates();
      say(`XInput: ${xs.join(' | ')}`);
      if (!xs.includes('OK 4097 200 10 32767 -32768 100 -100')) fail('XInput не видит состояние виртуального геймпада');
      cmd('reset');
      await sleep(500);
      const xs2 = await xinputStates();
      say(`XInput после reset: ${xs2.join(' | ')}`);
      if (!xs2.includes('OK 0 0 0 0 0 0 0')) fail('reset не вернул геймпад в нейтраль');
      cmd('unplug 0');
      await sleep(1000);
      say(`XInput после unplug: ${(await xinputStates()).join(' | ')}`);
    }
  } else if (await pos()) {
    say('(без драйвера команда геймпада проигнорирована, помощник жив)');
  } else fail('помощник не отвечает после команды геймпада');
  flushErr();
  r.code = await finish(p, closed);
  flushErr();
  say(`код выхода ${r.code === null ? '— не завершился за 15 с' : r.code}`);
  if (r.code !== 0) fail('помощник не вышел с кодом 0 по концу stdin');
  await finish(keys, keysClosed);
  form.stop();
  return r;
}

// Окно самой Astra (--protect-pid) гостю недоступно: своё окно на переднем плане, его процесс «защищён» —
// нажатия клавиши и кнопки, колесо не должны дойти ни до окна, ни до Raw Input. Не вышло на передний план — заметка.
async function runProtect() {
  console.log('== input --protect-pid');
  const form = sandboxForm(600, 400, 300, 200);
  const pid = await form.fg();
  if (!pid) {
    form.stop();
    say('(защита окна не проверена)');
    return { ok: true };
  }
  const keys = spawn(EXE, ['--keys', '--watch', '65']);
  const kout = lineReader(keys.stdout);
  const keysClosed = new Promise((resolve) => keys.on('close', resolve));
  const p = spawn(EXE, ['--input', '--monitor', '600,400,300,200', '--protect-pid', pid]);
  const out = lineReader(p.stdout);
  const errOut = lineReader(p.stderr);
  const closed = new Promise((resolve) => p.on('close', resolve));
  await waitFor(() => out.lines[0] && kout.lines[0], 8000);
  for (const l of ['m 32768 32768', 'k 65 d', 'k 65 u', 'b 0 d', 'b 0 u', 'w 120 0']) { try { p.stdin.write(`${l}\n`); } catch { /* вышел */ } }
  await sleep(1500);
  const code = await finish(p, closed);
  await finish(keys, keysClosed);
  form.stop();
  const seen = kout.lines.slice(1);
  const ev = form.events();
  for (const l of errOut.lines) say(`[помощник] ${l}`);
  say(`окно ${pid} на переднем плане: Raw Input увидел ${seen.join(', ') || 'ничего'}; окно получило ${ev.join(', ') || 'ничего'}; код ${code}`);
  const ok = code === 0 && !seen.includes('d 65') && !ev.some((e) => /^(MD |WH |HW |LLV |LLH |KD 65)/.test(e));
  if (!ok) say('ОШИБКА: ввод дошёл до защищённого окна или помощник не завершился');
  return { ok };
}

(async () => {
  let ok = true;
  if (/^vigem-(open|plug)$/.test(process.env.SMOKE_ONLY || '')) {
    const good = await runVigem({ plug: process.env.SMOKE_ONLY === 'vigem-plug' });
    console.log(good ? 'CAPTURE SMOKE: OK' : 'CAPTURE SMOKE: FAIL');
    process.exit(good ? 0 : 1);
  }
  {
    const r = await runInput({ gamepad: process.env.SMOKE_GAMEPAD === '1' });
    if (!r.ok) ok = false;
    const pr = await runProtect();
    if (!pr.ok) ok = false;
    if (process.env.SMOKE_ONLY === 'input') {
      console.log(ok ? 'CAPTURE SMOKE: OK' : 'CAPTURE SMOKE: FAIL');
      process.exit(ok ? 0 : 1);
    }
  }
  {
    const sess = fakeSession();
    // ждём, пока PowerShell поднимет сессию (на раннере — до десятка секунд)
    for (let i = 0; i < 100 && !/SMTC-OK|Exception|error/i.test(sess.log()); i++) await new Promise((r) => setTimeout(r, 200));
    const r = await runMedia(6000); // играет ~3 с, затем пауза
    sess.stop();
    const isMine = (s) => s.artist === 'Astra Smoke';
    const mine = r.sessions.find(isMine);
    console.log(`== media (своя сессия): код ${r.code}, строк JSON ${r.json}, ошибок разбора ${r.bad}, сессий ${r.sessions.length}`);
    for (const m of r.msgs.slice(0, 6)) console.log(`   ${JSON.stringify(m)}`);
    if (r.bad || r.code !== 0) ok = false;
    if (mine) {
      const states = r.msgs.map((m) => m.find(isMine)).filter(Boolean);
      const playing = states.filter((s) => s.playing);
      const paused = states.filter((s) => !s.playing);
      console.log(`   своя медиасессия: строк «играет» ${playing.length}, «пауза» ${paused.length}; длина ${mine.durationMs} мс, позиция ${mine.positionMs} мс, альбом «${mine.album}»`);
      if (mine.title !== SMTC_TITLE) { console.log(`   название искажено: ${JSON.stringify(mine.title)}`); ok = false; }
      // без изменений строка не повторяется (повтор — не чаще раза в 5 с)
      if (playing.length > 2) { console.log('   лишние строки без изменений'); ok = false; }
      if (!paused.length) { console.log('   пауза не пришла'); ok = false; }
      if (mine.album !== 'Smoke Album') { console.log('   альбом не прочитан'); ok = false; }
      if (mine.durationMs && Math.abs(mine.durationMs - 200000) > 1000) { console.log('   длина неверна'); ok = false; }
      if (!mine.durationMs) console.log('   (длину Windows не отдала — у этой сессии нет временной шкалы)');
    } else {
      console.log(`   (своя медиасессия не появилась — нет Media Foundation на сервере CI?)\n   ${sess.log().trim().split('\n').slice(0, 6).join('\n   ')}`);
    }
  }
  const md = await runMedia();
  console.log(`== media: код ${md.code}, READY ${md.ready}, строк JSON ${md.json}, ошибок разбора ${md.bad}, сессий ${md.sessions.length}`);
  console.log(md.err.trim().split('\n').map((l) => `   ${l}`).join('\n'));
  for (const s of md.sessions.slice(0, 5)) console.log(`   ${s.app}: ${s.artist} — ${s.title} (${s.playing ? 'играет' : 'пауза'})`);
  if (!md.ready || md.code !== 0 || md.bad) ok = false;
  const k = await runKeys();
  console.log(`== keys: код ${k.code}, READY ${k.ready}, нажатие ${k.down}, отпускание ${k.up}`);
  console.log(k.err.trim().split('\n').map((l) => `   ${l}`).join('\n'));
  if (!k.ready || k.code !== 0) ok = false;
  if (k.ready && !(k.down && k.up)) console.log('   (нажатие не дошло — на сервере CI нет активного рабочего стола? Raw Input всё равно запущен)');
  const a = await runAudio();
  console.log(`== audio: код ${a.code}, пакетов ${a.packets}, ${a.rate} Гц, ~${(a.frames / (a.rate || 48000)).toFixed(2)} с звука`);
  console.log(a.err.trim().split('\n').map((l) => `   ${l}`).join('\n'));
  if (a.packets < 20 && !(a.code === 4 && /loopback|Initialize|захват звука/.test(a.err))) ok = false;
  if (a.code === 4) console.log('   (на этой машине process loopback недоступен — в приложении будет запасной путь)');
  for (const [name, fn] of [['stdout', runStdout], ['listen', runListen]]) {
    const r = await fn();
    const f = r.frames;
    const fps = f.length > 1 ? ((f.length - 1) * 1e6) / (f[f.length - 1].ts - f[0].ts) : 0;
    console.log(`== ${name}: код ${r.code}, кадров ${f.length}${f.length ? `, ${f[0].w}x${f[0].h}, ~${fps.toFixed(1)} кадр/с` : ''}`);
    console.log(r.err.trim().split('\n').map((l) => `   ${l}`).join('\n'));
    if (f.length < 5) ok = false;
  }
  console.log(ok ? 'CAPTURE SMOKE: OK' : 'CAPTURE SMOKE: FAIL');
  process.exit(ok ? 0 : 1);
})();
