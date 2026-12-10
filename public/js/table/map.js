// «Стол» → «Игра»: карта боя. Сетка cols×rows, фон мастера, фишки героев и противников, туман войны,
// линейка «N фт» (клетки по Чебышёву × feetPerCell), приближение и перетаскивание (pointer events — мышь и палец).
// Рисуем DOM: позиции и размеры — через CSS-переменные (--cell, --x, --y), туман — canvas cols×rows,
// растянутый без сглаживания (одна точка = одна клетка), поэтому масштаб не требует перерисовки.
import { h, icon, safeMediaUrl } from '../util.js';
import { toast, toastError } from '../ui/toasts.js';
import { uploadImage } from './page-kit.js';
import {
  resolveRef, canMoveRef, isMaster, heroRef, enemyRef, currentTurnRef, tokenFace, userName, isMine,
} from './common.js';

const MIN_CELL = 12;
const MAX_CELL = 110;
const DRAG_START = 4; // px: меньше — это клик, а не перетаскивание

export function createMap(ctx) {
  let st = ctx.state;
  let cols = 20; let rows = 14; let feet = 5;
  let fog = [];
  let cell = 32; let panX = 0; let panY = 0;
  let userMoved = false;         // человек сам двигал/приближал — не подгонять карту под размер окна
  let tool = null;               // 'ruler' | 'fog' | null
  let fogMode = 'hide';          // туман: 'hide' — скрывать клетки, 'show' — открывать
  let settingsOpen = false;
  let offmapAll = false;
  const pendingPos = new Map();  // ref → {x, y} | null: ход отправлен, ждём состояние
  let pendingFog = null;         // Map idx → 0|1: туман нарисован, ждём состояние
  const tokenEls = new Map();    // ref → элемент
  const pointers = new Map();    // pointerId → {x, y}
  let gesture = null;            // текущее действие указателя
  let ruler = null;              // {x1, y1, x2, y2} в клетках

  /* ---------- разметка ---------- */
  const feetBtn = h('button', { type: 'button', class: 'tmap__tool', id: 'tmap-grid', 'aria-expanded': 'false', 'aria-controls': 'tmap-settings' });
  const feetLabel = h('span', { class: 'tmap__tool tmap__tool--static', id: 'tmap-grid-label' });
  const rulerBtn = h('button', { type: 'button', class: 'tmap__tool', id: 'tmap-ruler', 'aria-pressed': 'false', title: 'Линейка: тяни по карте, чтобы измерить расстояние' }, icon('i-move', 'icon--sm'), 'Линейка');
  const fogBtn = h('button', { type: 'button', class: 'tmap__tool', id: 'tmap-fog', 'aria-pressed': 'false', title: 'Туман войны: рисуй по клеткам' }, icon('i-eye-off', 'icon--sm'), 'Туман');
  const fullBtn = h('button', { type: 'button', class: 'tmap__tool', id: 'tmap-full', title: 'Карта во весь экран' }, icon('i-expand', 'icon--sm'), h('span', { class: 'tmap__tool-text' }, 'Во весь экран'));
  const tools = h('div', { class: 'tmap__tools', role: 'toolbar', 'aria-label': 'Инструменты карты' }, rulerBtn, feetBtn, feetLabel, fogBtn, fullBtn);
  const head = h('div', { class: 'tmap__head' }, h('h3', { class: 'tmap__title', id: 'tmap-title' }, 'Карта'), tools);

  // туман (мастер): что делает кисть, скрыть/открыть всё
  const fogHide = h('button', { type: 'button', class: 'tdice__mode', role: 'radio', dataset: { fog: 'hide' } }, 'Скрывать клетки');
  const fogShow = h('button', { type: 'button', class: 'tdice__mode', role: 'radio', dataset: { fog: 'show' } }, 'Открывать клетки');
  const fogBar = h('div', { class: 'tmap__fogbar', id: 'tmap-fogbar', hidden: true },
    h('div', { class: 'tdice__modes', role: 'radiogroup', 'aria-label': 'Кисть тумана' }, fogHide, fogShow),
    h('button', { type: 'button', class: 'btn btn--sm', id: 'tmap-fog-all', onclick: () => fogAll(true) }, 'Скрыть всё'),
    h('button', { type: 'button', class: 'btn btn--sm', id: 'tmap-fog-none', onclick: () => fogAll(false) }, 'Открыть всё'),
    h('span', { class: 'tmap__fog-hint' }, 'Проведи по клеткам. Игроки не видят противников под туманом.'));

  // настройки карты (мастер): размер сетки, футы в клетке, фон
  const inCols = h('input', { class: 'input', type: 'number', id: 'tmap-cols', min: '5', max: '60', step: '1' });
  const inRows = h('input', { class: 'input', type: 'number', id: 'tmap-rows', min: '5', max: '40', step: '1' });
  const inFeet = h('input', { class: 'input', type: 'number', id: 'tmap-feet', min: '1', max: '100', step: '1' });
  const bgFile = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true, id: 'tmap-bg-file' });
  const bgBtn = h('button', { type: 'button', class: 'btn btn--sm', id: 'tmap-bg' }, icon('i-image', 'icon--sm'), 'Загрузить фон');
  const bgDel = h('button', { type: 'button', class: 'btn btn--sm btn--ghost', id: 'tmap-bg-del' }, 'Убрать фон');
  const settings = h('form', { class: 'tmap__settings', id: 'tmap-settings', hidden: true, autocomplete: 'off' },
    h('div', { class: 'tmap__fields' },
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Клеток в ширину'), inCols),
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Клеток в высоту'), inRows),
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Футов в клетке'), inFeet)),
    h('div', { class: 'tmap__row-btns' }, bgBtn, bgDel, bgFile,
      h('span', { class: 'tview__spacer' }),
      h('button', { type: 'button', class: 'btn btn--sm btn--ghost', onclick: () => { settingsOpen = false; paintChrome(); } }, 'Закрыть'),
      h('button', { type: 'submit', class: 'btn btn--sm btn--primary', id: 'tmap-save' }, 'Сохранить')));

  const offmap = h('div', { class: 'tmap__off', id: 'tmap-off', hidden: true });

  const bgEl = h('img', { class: 'tmap__bg', alt: '', draggable: false, hidden: true });
  const fogCanvas = h('canvas', { class: 'tmap__fog', width: 1, height: 1, 'aria-hidden': 'true' });
  const tokensEl = h('div', { class: 'tmap__tokens' });
  const target = h('div', { class: 'tmap__target', hidden: true, 'aria-hidden': 'true' });
  const SVG = 'http://www.w3.org/2000/svg';
  const rulerSvg = document.createElementNS(SVG, 'svg');
  rulerSvg.setAttribute('class', 'tmap__ruler');
  rulerSvg.setAttribute('preserveAspectRatio', 'none');
  rulerSvg.setAttribute('aria-hidden', 'true');
  const rulerLine = document.createElementNS(SVG, 'line');
  rulerLine.setAttribute('vector-effect', 'non-scaling-stroke');
  rulerSvg.append(rulerLine);
  const dist = h('div', { class: 'tmap__dist', id: 'tmap-dist', hidden: true, role: 'status' });
  const board = h('div', { class: 'tmap__board' }, bgEl, h('div', { class: 'tmap__grid', 'aria-hidden': 'true' }), fogCanvas, target, rulerSvg, tokensEl, dist);
  const empty = h('div', { class: 'tmap__empty', hidden: true });
  const zoom = h('div', { class: 'tmap__zoom' },
    h('button', { type: 'button', class: 'icon-btn', id: 'tmap-zoom-in', 'aria-label': 'Приблизить', title: 'Приблизить', onclick: () => zoomBy(1.25) }, icon('i-plus')),
    h('button', { type: 'button', class: 'icon-btn', id: 'tmap-zoom-out', 'aria-label': 'Отдалить', title: 'Отдалить', onclick: () => zoomBy(0.8) }, h('span', { class: 'tmap__minus', 'aria-hidden': 'true' }, '−')),
    h('button', { type: 'button', class: 'icon-btn', id: 'tmap-zoom-fit', 'aria-label': 'Вся карта', title: 'Показать всю карту', onclick: () => { userMoved = false; fit(true); } }, icon('i-reset', 'icon--sm')));
  const viewport = h('div', {
    class: 'tmap', id: 'tmap', role: 'application', 'aria-roledescription': 'карта', 'aria-label': 'Карта боя. Фишку можно перетащить или двигать стрелками, когда она в фокусе.',
  }, board, empty, zoom);
  const el = h('section', { class: 'tmap-wrap', 'aria-labelledby': 'tmap-title' }, head, fogBar, settings, offmap, viewport);

  /* ---------- вид: масштаб и сдвиг ---------- */
  const boardW = () => cols * cell;
  const boardH = () => rows * cell;
  function clampPan() {
    const vw = viewport.clientWidth; const vh = viewport.clientHeight;
    const m = 48;
    const bw = boardW(); const bh = boardH();
    panX = bw <= vw ? Math.min(Math.max(panX, 0), vw - bw) : Math.min(Math.max(panX, vw - bw - m), m);
    panY = bh <= vh ? Math.min(Math.max(panY, 0), vh - bh) : Math.min(Math.max(panY, vh - bh - m), m);
  }
  function applyView() {
    clampPan();
    board.style.setProperty('--cell', `${cell}px`);
    board.style.width = `${boardW()}px`;
    board.style.height = `${boardH()}px`;
    board.style.transform = `translate(${Math.round(panX)}px, ${Math.round(panY)}px)`;
    viewport.classList.toggle('is-small', cell < 26);
  }
  /** Куда смотреть, если карта не влезает целиком: свой герой на карте, иначе тот, чей ход */
  function focusPos() {
    const mine = (st?.heroes || []).find((x) => isMine(x) && x.pos);
    if (mine) return mine.pos;
    const cur = currentTurnRef(st);
    return (cur && resolveRef(st, cur).item?.pos) || null;
  }
  function fit(whole = false) {
    const vw = viewport.clientWidth; const vh = viewport.clientHeight;
    if (!vw || !vh) return;
    let c = Math.floor(Math.min((vw - 8) / cols, (vh - 8) / rows));
    // узкое окно (телефон): карта целиком вышла бы мелкой — заполняем по высоте, остальное — прокруткой пальцем
    if (vw < 560 && !whole) c = Math.max(c, Math.min(34, Math.floor((vh - 8) / rows)));
    cell = Math.max(MIN_CELL, Math.min(MAX_CELL, c));
    const f = boardW() > vw || boardH() > vh ? focusPos() : null;
    panX = f && boardW() > vw ? vw / 2 - (f.x + 0.5) * cell : (vw - boardW()) / 2;
    panY = f && boardH() > vh ? vh / 2 - (f.y + 0.5) * cell : (vh - boardH()) / 2;
    applyView();
  }
  function zoomAt(next, cx, cy) {
    next = Math.max(MIN_CELL, Math.min(MAX_CELL, next));
    if (next === cell) return;
    const bx = (cx - panX) / cell; const by = (cy - panY) / cell;
    cell = next;
    panX = cx - bx * cell;
    panY = cy - by * cell;
    userMoved = true;
    applyView();
  }
  function zoomBy(f) {
    zoomAt(Math.round(cell * f), viewport.clientWidth / 2, viewport.clientHeight / 2);
  }
  const ro = new ResizeObserver(() => { if (!userMoved) fit(); else applyView(); });
  ro.observe(viewport);

  /** Клетка под указателем (может быть за краем карты) */
  function cellAt(clientX, clientY) {
    const r = board.getBoundingClientRect();
    const fx = (clientX - r.left) / cell; const fy = (clientY - r.top) / cell;
    return { fx, fy, x: Math.floor(fx), y: Math.floor(fy), inside: fx >= 0 && fy >= 0 && fx < cols && fy < rows };
  }
  const clampX = (x) => Math.max(0, Math.min(cols - 1, x));
  const clampY = (y) => Math.max(0, Math.min(rows - 1, y));
  const feetBetween = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) * feet;

  /* ---------- линейка ---------- */
  function showRuler(r) {
    ruler = r;
    if (!r) { rulerSvg.style.display = 'none'; dist.hidden = true; return; }
    rulerSvg.style.display = '';
    rulerLine.setAttribute('x1', String(r.x1 + 0.5)); rulerLine.setAttribute('y1', String(r.y1 + 0.5));
    rulerLine.setAttribute('x2', String(r.x2 + 0.5)); rulerLine.setAttribute('y2', String(r.y2 + 0.5));
    const ft = feetBetween({ x: r.x1, y: r.y1 }, { x: r.x2, y: r.y2 });
    dist.hidden = false;
    dist.textContent = `${ft} фт`;
    dist.style.setProperty('--x', String((r.x1 + r.x2) / 2 + 0.5));
    dist.style.setProperty('--y', String((r.y1 + r.y2) / 2 + 0.5));
  }

  /* ---------- туман ---------- */
  const fogAt = (x, y) => {
    const i = y * cols + x;
    if (pendingFog?.has(i)) return pendingFog.get(i);
    return fog[i] ? 1 : 0;
  };
  function drawFog() {
    if (fogCanvas.width !== cols) fogCanvas.width = cols;
    if (fogCanvas.height !== rows) fogCanvas.height = rows;
    const c = fogCanvas.getContext('2d');
    c.clearRect(0, 0, cols, rows);
    c.fillStyle = getComputedStyle(viewport).getPropertyValue('--tmap-fog').trim() || '#05060f';
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) if (fogAt(x, y)) c.fillRect(x, y, 1, 1);
    fogCanvas.classList.toggle('is-master', isMaster(st));
  }
  async function fogAll(hidden) {
    pendingFog = new Map();
    for (let i = 0; i < cols * rows; i++) pendingFog.set(i, hidden ? 1 : 0);
    drawFog();
    try { await ctx.cmd('table:map:fog', { all: hidden }); } catch (e) { pendingFog = null; drawFog(); toastError(e); }
  }

  /* ---------- фишки ---------- */
  function tokenList() {
    const out = [];
    for (const hero of st?.heroes || []) {
      const ref = heroRef(hero);
      const pos = pendingPos.has(ref) ? pendingPos.get(ref) : hero.pos;
      if (pos && Number.isFinite(pos.x)) out.push({ ref, kind: 'hero', item: hero, pos });
    }
    for (const en of st?.enemies || []) {
      const ref = enemyRef(en);
      const pos = pendingPos.has(ref) ? pendingPos.get(ref) : en.pos;
      if (pos && Number.isFinite(pos.x)) out.push({ ref, kind: 'enemy', item: en, pos });
    }
    return out;
  }

  function tokenLabel(t) {
    const who = t.kind === 'hero' ? `${t.item.name || 'Герой'} (${userName(t.item.ownerId)})` : (t.item.name || 'Противник');
    return `${who}: клетка ${t.pos.x + 1}, ${t.pos.y + 1}`;
  }

  function paintTokens() {
    const turn = currentTurnRef(st);
    const list = tokenList();
    const seen = new Set();
    for (const t of list) {
      seen.add(t.ref);
      const movable = canMoveRef(st, t.ref);
      let node = tokenEls.get(t.ref);
      const sig = [movable, t.item.name, t.item.color, t.item.portrait].join('|');
      if (node && node.dataset.sig !== sig) { node.remove(); tokenEls.delete(t.ref); node = null; }
      if (!node) {
        node = h(movable ? 'button' : 'div', {
          class: `ttoken ttoken--${t.kind}`, dataset: { ref: t.ref, sig },
          ...(movable ? { type: 'button' } : { role: 'img' }),
        }, tokenFace(t.item, 'ttoken__face', t.kind === 'enemy' ? 'var(--danger-strong)' : 'var(--accent)'),
        h('span', { class: 'ttoken__name' }, t.item.name || ''));
        tokenEls.set(t.ref, node);
        tokensEl.append(node);
      }
      if (gesture?.kind === 'drag' && gesture.ref === t.ref) continue; // тянем — не трогаем
      node.dataset.x = String(t.pos.x);
      node.dataset.y = String(t.pos.y);
      node.style.setProperty('--x', String(t.pos.x));
      node.style.setProperty('--y', String(t.pos.y));
      node.classList.toggle('is-turn', t.ref === turn);
      node.classList.toggle('is-mine', t.kind === 'hero' && isMine(t.item));
      node.classList.toggle('is-movable', movable);
      const fogged = t.kind === 'enemy' && fogAt(t.pos.x, t.pos.y) === 1;
      node.classList.toggle('is-fogged', fogged);
      const down = t.kind === 'enemy' && (t.item.wound === 'down' || (t.item.hpMax != null && Number(t.item.hp) <= 0));
      node.classList.toggle('is-down', down);
      node.setAttribute('aria-label', tokenLabel(t) + (t.ref === turn ? ', сейчас ходит' : '') + (fogged ? ', под туманом' : '') + (down ? ', повержен' : ''));
      node.title = tokenLabel(t);
    }
    for (const [ref, node] of tokenEls) if (!seen.has(ref)) { node.remove(); tokenEls.delete(ref); }
  }

  async function moveToken(ref, x, y) {
    pendingPos.set(ref, x == null ? null : { x, y });
    paintTokens();
    paintOffmap();
    try {
      await ctx.cmd('table:token:move', x == null ? { ref, x: null } : { ref, x, y });
    } catch (e) {
      pendingPos.delete(ref); // сервер отказал — фишка возвращается на место
      paintTokens();
      paintOffmap();
      toastError(e);
    }
  }

  /** Свободная клетка рядом с центром видимой части карты */
  function freeCell() {
    const busy = new Set(tokenList().map((t) => `${t.pos.x},${t.pos.y}`));
    const cx = clampX(Math.floor((viewport.clientWidth / 2 - panX) / cell));
    const cy = clampY(Math.floor((viewport.clientHeight / 2 - panY) / cell));
    const ok = (x, y) => x >= 0 && y >= 0 && x < cols && y < rows && !busy.has(`${x},${y}`) && (isMaster(st) || !fogAt(x, y));
    for (let r = 0; r <= Math.max(cols, rows); r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          if (ok(cx + dx, cy + dy)) return { x: cx + dx, y: cy + dy };
        }
      }
    }
    return { x: cx, y: cy };
  }

  /* ---------- без места на карте: «На карту» ---------- */
  function paintOffmap() {
    const items = [];
    for (const hero of st?.heroes || []) {
      const ref = heroRef(hero);
      const pos = pendingPos.has(ref) ? pendingPos.get(ref) : hero.pos;
      if (!pos && canMoveRef(st, ref)) items.push({ ref, item: hero, kind: 'hero' });
    }
    if (isMaster(st)) {
      const inFight = new Set((st?.combat?.active ? st.combat.order || [] : []).map((o) => o.key));
      const enemies = (st?.enemies || []).filter((en) => {
        const ref = enemyRef(en);
        return !(pendingPos.has(ref) ? pendingPos.get(ref) : en.pos);
      }).sort((a, b) => inFight.has(enemyRef(b)) - inFight.has(enemyRef(a)));
      for (const en of enemies) items.push({ ref: enemyRef(en), item: en, kind: 'enemy' });
    }
    offmap.hidden = !items.length;
    if (!items.length) { offmap.replaceChildren(); return; }
    const LIMIT = 6;
    const shown = offmapAll ? items : items.slice(0, LIMIT);
    offmap.replaceChildren(...[
      h('span', { class: 'tmap__off-title' }, 'Нет на карте:'),
      ...shown.map((it) => h('span', { class: 'tmap__chip', dataset: { ref: it.ref } },
        tokenFace(it.item, 'tface tface--xs', it.kind === 'enemy' ? 'var(--danger-strong)' : 'var(--accent)'),
        h('span', { class: 'tmap__chip-name' }, it.item.name || (it.kind === 'enemy' ? 'Противник' : 'Герой')),
        h('button', {
          type: 'button', class: 'btn btn--sm tmap__place', 'aria-label': `Поставить на карту: ${it.item.name || ''}`,
          onclick: () => { const c = freeCell(); moveToken(it.ref, c.x, c.y); },
        }, 'На карту'))),
      items.length > LIMIT ? h('button', { type: 'button', class: 'btn btn--sm btn--ghost', onclick: () => { offmapAll = !offmapAll; paintOffmap(); } },
        offmapAll ? 'Свернуть' : `Ещё ${items.length - LIMIT}`) : null].filter(Boolean));
  }

  /* ---------- указатель: фишки, линейка, туман, сдвиг, щипок ---------- */
  function onDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target.closest('.tmap__zoom')) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) { cancelGesture(); startPinch(); return; }
    if (pointers.size > 2) return;
    const tok = e.target.closest('.ttoken');
    const c = cellAt(e.clientX, e.clientY);
    if (tok && tool !== 'fog' && canMoveRef(st, tok.dataset.ref)) {
      gesture = { kind: 'drag', id: e.pointerId, ref: tok.dataset.ref, node: tok, sx: e.clientX, sy: e.clientY,
        from: { x: Number(tok.dataset.x), y: Number(tok.dataset.y) }, to: null, moved: false };
    } else if (tool === 'ruler') {
      gesture = { kind: 'ruler', id: e.pointerId };
      showRuler({ x1: clampX(c.x), y1: clampY(c.y), x2: clampX(c.x), y2: clampY(c.y) });
    } else if (tool === 'fog' && isMaster(st) && c.inside) {
      gesture = { kind: 'fog', id: e.pointerId, cells: new Map() };
      paintFogCell(c.x, c.y);
    } else {
      gesture = { kind: 'pan', id: e.pointerId, sx: e.clientX, sy: e.clientY, px: panX, py: panY };
    }
    try { viewport.setPointerCapture(e.pointerId); } catch { /* */ }
    if (gesture.kind !== 'drag') e.preventDefault();
  }

  function paintFogCell(x, y) {
    if (x < 0 || y < 0 || x >= cols || y >= rows) return;
    const i = y * cols + x;
    if (gesture.cells.has(i)) return;
    gesture.cells.set(i, [x, y]);
    if (!pendingFog) pendingFog = new Map();
    pendingFog.set(i, fogMode === 'hide' ? 1 : 0);
    drawFog();
  }

  function onMove(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (gesture?.kind === 'pinch') { movePinch(); return; }
    if (!gesture || gesture.id !== e.pointerId) return;
    const c = cellAt(e.clientX, e.clientY);
    if (gesture.kind === 'pan') {
      panX = gesture.px + (e.clientX - gesture.sx);
      panY = gesture.py + (e.clientY - gesture.sy);
      if (Math.abs(e.clientX - gesture.sx) + Math.abs(e.clientY - gesture.sy) > DRAG_START) userMoved = true;
      applyView();
    } else if (gesture.kind === 'ruler') {
      showRuler({ ...ruler, x2: clampX(c.x), y2: clampY(c.y) });
    } else if (gesture.kind === 'fog') {
      paintFogCell(c.x, c.y);
    } else if (gesture.kind === 'drag') {
      if (!gesture.moved && Math.abs(e.clientX - gesture.sx) + Math.abs(e.clientY - gesture.sy) < DRAG_START) return;
      gesture.moved = true;
      const n = gesture.node;
      n.classList.add('is-dragging');
      n.style.setProperty('--x', String(c.fx - 0.5));
      n.style.setProperty('--y', String(c.fy - 0.5));
      const to = c.inside ? { x: c.x, y: c.y } : null;
      gesture.to = to;
      target.hidden = !to;
      board.classList.toggle('is-off', !to);
      if (to) {
        target.style.setProperty('--x', String(to.x));
        target.style.setProperty('--y', String(to.y));
        if (Number.isFinite(gesture.from.x)) showRuler({ x1: gesture.from.x, y1: gesture.from.y, x2: to.x, y2: to.y });
      } else {
        showRuler(null);
      }
    }
  }

  function onUp(e) {
    pointers.delete(e.pointerId);
    if (gesture?.kind === 'pinch') { if (pointers.size < 2) gesture = null; return; }
    if (!gesture || gesture.id !== e.pointerId) return;
    const g = gesture;
    gesture = null;
    if (g.kind === 'fog') {
      const cells = [...g.cells.values()];
      if (cells.length) {
        ctx.cmd('table:map:fog', { cells, hidden: fogMode === 'hide' }).catch((ex) => { pendingFog = null; drawFog(); paintTokens(); toastError(ex); });
      }
    } else if (g.kind === 'drag') {
      g.node.classList.remove('is-dragging');
      target.hidden = true;
      board.classList.remove('is-off');
      showRuler(null);
      if (!g.moved || e.type === 'pointercancel') { paintTokens(); return; }
      if (g.to && (g.to.x !== g.from.x || g.to.y !== g.from.y)) moveToken(g.ref, g.to.x, g.to.y);
      else if (!g.to) { moveToken(g.ref, null); toast('Фишка убрана с карты', '', 2500); }
      else paintTokens();
    }
  }

  function cancelGesture() {
    if (gesture?.kind === 'drag') { gesture.node.classList.remove('is-dragging'); target.hidden = true; showRuler(null); }
    gesture = null;
    paintTokens();
  }

  function pinchInfo() {
    const [a, b] = [...pointers.values()];
    const r = viewport.getBoundingClientRect();
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, cx: (a.x + b.x) / 2 - r.left, cy: (a.y + b.y) / 2 - r.top };
  }
  function startPinch() {
    const p = pinchInfo();
    gesture = { kind: 'pinch', d0: p.d, cell0: cell, cx: p.cx, cy: p.cy, px: panX, py: panY };
  }
  function movePinch() {
    if (pointers.size < 2) return;
    const p = pinchInfo();
    const g = gesture;
    const next = Math.max(MIN_CELL, Math.min(MAX_CELL, g.cell0 * (p.d / g.d0)));
    // точка между пальцами остаётся на месте, плюс сдвиг двумя пальцами
    const bx = (g.cx - g.px) / g.cell0; const by = (g.cy - g.py) / g.cell0;
    cell = next;
    panX = p.cx - bx * cell;
    panY = p.cy - by * cell;
    userMoved = true;
    applyView();
  }

  viewport.addEventListener('pointerdown', onDown);
  viewport.addEventListener('pointermove', onMove);
  viewport.addEventListener('pointerup', onUp);
  viewport.addEventListener('pointercancel', onUp);
  viewport.addEventListener('lostpointercapture', (e) => { if (gesture && gesture.id === e.pointerId) onUp(e); });
  viewport.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return; // обычное колесо листает страницу; Ctrl + колесо (и щипок на тачпаде) — масштаб
    e.preventDefault();
    const r = viewport.getBoundingClientRect();
    zoomAt(Math.round(cell * (e.deltaY < 0 ? 1.12 : 0.89)), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  // клавиатура: стрелки двигают свою фишку на клетку
  viewport.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (ruler) showRuler(null); if (gesture) cancelGesture(); return; }
    const tok = e.target.closest?.('.ttoken');
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!tok || !d || !canMoveRef(st, tok.dataset.ref)) return;
    e.preventDefault();
    const x = clampX(Number(tok.dataset.x) + d[0]); const y = clampY(Number(tok.dataset.y) + d[1]);
    if (x !== Number(tok.dataset.x) || y !== Number(tok.dataset.y)) moveToken(tok.dataset.ref, x, y).then(() => tokenEls.get(tok.dataset.ref)?.focus());
  });

  /* ---------- инструменты ---------- */
  function setTool(t) {
    tool = tool === t ? null : t;
    if (tool !== 'ruler') showRuler(null);
    paintChrome();
  }
  rulerBtn.addEventListener('click', () => setTool('ruler'));
  fogBtn.addEventListener('click', () => setTool('fog'));
  fogHide.addEventListener('click', () => { fogMode = 'hide'; paintChrome(); });
  fogShow.addEventListener('click', () => { fogMode = 'show'; paintChrome(); });
  feetBtn.addEventListener('click', () => {
    settingsOpen = !settingsOpen;
    if (settingsOpen) { inCols.value = String(cols); inRows.value = String(rows); inFeet.value = String(feet); }
    paintChrome();
    if (settingsOpen) inCols.focus();
  });
  fullBtn.addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else el.requestFullscreen?.().catch(() => toast('Браузер не дал открыть карту во весь экран', '', 3000));
  });
  const onFull = () => {
    const on = document.fullscreenElement === el;
    fullBtn.querySelector('.tmap__tool-text').textContent = on ? 'Свернуть' : 'Во весь экран';
    fullBtn.title = on ? 'Выйти из полноэкранного режима' : 'Карта во весь экран';
    userMoved = false;
    requestAnimationFrame(() => fit());
  };
  document.addEventListener('fullscreenchange', onFull);

  settings.addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {};
    const c = Math.round(Number(inCols.value)); const r = Math.round(Number(inRows.value)); const f = Math.round(Number(inFeet.value));
    if (c && c !== cols) payload.cols = c;
    if (r && r !== rows) payload.rows = r;
    if (f && f !== feet) payload.feetPerCell = f;
    if (!Object.keys(payload).length) { settingsOpen = false; paintChrome(); return; }
    try {
      await ctx.cmd('table:map:set', payload);
      settingsOpen = false;
      userMoved = false;
      paintChrome();
    } catch (ex) { toastError(ex); }
  });
  bgBtn.addEventListener('click', () => bgFile.click());
  bgFile.addEventListener('change', async () => {
    const file = bgFile.files?.[0];
    bgFile.value = '';
    if (!file) return;
    bgBtn.disabled = true;
    try {
      const url = await uploadImage(file); // проверка типа и правильное расширение — там
      await ctx.cmd('table:map:set', { bg: url });
    } catch (ex) { toastError(ex); } finally { bgBtn.disabled = false; }
  });
  bgDel.addEventListener('click', async () => {
    try { await ctx.cmd('table:map:set', { bg: null }); } catch (ex) { toastError(ex); }
  });

  /* ---------- отрисовка ---------- */
  function paintChrome() {
    const m = isMaster(st);
    if (!m) { if (tool === 'fog') tool = null; settingsOpen = false; }
    feetBtn.hidden = !m;
    feetLabel.hidden = m;
    feetBtn.replaceChildren(icon('i-sliders', 'icon--sm'), `Сетка ${feet} фт`);
    feetBtn.title = `Клетка — ${feet} фт. Размер сетки и фон карты`;
    feetBtn.setAttribute('aria-expanded', String(settingsOpen));
    feetLabel.textContent = `Клетка ${feet} фт`;
    fogBtn.hidden = !m;
    fogBtn.setAttribute('aria-pressed', String(tool === 'fog'));
    fogBtn.classList.toggle('is-on', tool === 'fog');
    rulerBtn.setAttribute('aria-pressed', String(tool === 'ruler'));
    rulerBtn.classList.toggle('is-on', tool === 'ruler');
    fogBar.hidden = !(m && tool === 'fog');
    for (const b of [fogHide, fogShow]) {
      const on = b.dataset.fog === fogMode;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-checked', String(on));
    }
    settings.hidden = !(m && settingsOpen);
    bgDel.hidden = !st?.map?.bg;
    viewport.dataset.tool = tool || '';
  }

  function paintEmpty() {
    const hasBg = !!safeMediaUrl(st?.map?.bg);
    const hasTokens = tokenEls.size > 0;
    empty.hidden = hasBg || hasTokens;
    if (!empty.hidden) {
      empty.textContent = isMaster(st)
        ? 'Карта пуста. Загрузите фон («Сетка» → «Загрузить фон») и поставьте фишки кнопками «На карту».'
        : 'Мастер ещё не выложил карту.';
    }
  }

  function update(next) {
    st = next || st;
    const mp = st?.map || {};
    const nc = Math.max(1, Number(mp.cols) || 20); const nr = Math.max(1, Number(mp.rows) || 14);
    const resized = nc !== cols || nr !== rows;
    cols = nc; rows = nr;
    feet = Number(mp.feetPerCell) || 5;
    fog = Array.isArray(mp.fog) ? mp.fog : [];
    // нарисованный туман держим, пока сервер его не подтвердит: состояние от чужого действия посреди мазка
    // не должно «откатывать» уже закрашенные клетки
    if (pendingFog && resized) pendingFog = null;
    if (pendingFog) {
      for (const [i, val] of pendingFog) if ((fog[i] === 1 ? 1 : 0) === val) pendingFog.delete(i);
      if (!pendingFog.size) pendingFog = null;
    }
    // подтверждённые ходы больше не держим
    for (const [ref, pos] of pendingPos) {
      const cur = resolveRef(st, ref).item?.pos || null;
      if ((pos === null && !cur) || (pos && cur && cur.x === pos.x && cur.y === pos.y)) pendingPos.delete(ref);
    }
    const bg = safeMediaUrl(mp.bg);
    bgEl.hidden = !bg;
    if (bg && bgEl.getAttribute('src') !== bg) bgEl.src = bg;
    if (!bg) bgEl.removeAttribute('src');
    viewport.classList.toggle('has-bg', !!bg);
    viewport.classList.toggle('is-master', isMaster(st));
    if (resized && !userMoved) fit(); else applyView();
    rulerSvg.setAttribute('viewBox', `0 0 ${cols} ${rows}`);
    drawFog();
    paintTokens();
    paintOffmap();
    paintChrome();
    paintEmpty();
  }

  if (!ruler) showRuler(null);
  requestAnimationFrame(() => { if (!userMoved) fit(); });

  return {
    el,
    update,
    destroy() {
      ro.disconnect();
      document.removeEventListener('fullscreenchange', onFull);
      if (document.fullscreenElement === el) document.exitFullscreen().catch(() => {});
    },
  };
}
