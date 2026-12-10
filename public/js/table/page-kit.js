// «Стол»: общие кирпичики вкладок «Герои», «Кампания», «Мастерская» — поля форм, окна, полоски хитов,
// портреты, загрузка картинок, подписи бросков. Пользовательский текст — только через textContent.
import { h, icon, safeColor, safeMediaUrl, firstLetter, displayName } from '../util.js';
import { state, findUser, getChannel, getServer } from '../state.js';
import { api } from '../api.js';

let seq = 0;
/** Уникальный id для связки label → поле */
export const uid = (p = 'tp') => `${p}-${++seq}`;

/** Локальный id записи (пункт плана и т. п.) */
export const localId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');

/** Поле формы: подпись + элемент (+ подсказка) */
export function field(label, control, { hint, optional, cls = '' } = {}) {
  if (!control.id) control.id = uid('f');
  return h('div', { class: `field tp-field ${cls}`.trim() },
    h('label', { class: 'field__label', for: control.id }, label, optional ? h('span', { class: 'field__optional' }, ' — необязательно') : null),
    control,
    hint ? h('span', { class: 'field__hint' }, hint) : null);
}

export function input(props = {}) {
  const { value, ...rest } = props;
  const el = h('input', { class: 'input', autocomplete: 'off', ...rest });
  if (value != null) el.value = String(value);
  return el;
}

export function textarea(props = {}) {
  const { value, ...rest } = props;
  const el = h('textarea', { class: 'input tp-textarea', rows: 4, ...rest });
  if (value != null) el.value = String(value);
  return el;
}

export function select(options, value, props = {}) {
  const el = h('select', { class: 'input', ...props }, options.map(([v, label]) => h('option', { value: v }, label)));
  if (value != null) el.value = String(value);
  return el;
}

// пустое поле — значение по умолчанию (Number('') === 0, а не «нет числа»)
export const num = (v, def = 0) => {
  if (v == null || (typeof v === 'string' && !v.trim())) return def;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : def;
};
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * Окно с формой. body(form) → узлы; onSubmit(form) → Promise (ошибка — текст под формой, окно остаётся).
 * Возвращает Promise<результат onSubmit | null>, когда окно закрыто.
 */
export function formDialog({ title, body, submit = 'Сохранить', onSubmit, wide = false, extra = null }) {
  const titleId = uid('dlg');
  const err = h('p', { class: 'form__error', role: 'alert' });
  const okBtn = h('button', { class: 'btn btn--primary', type: 'submit' }, submit);
  const form = h('form', { class: 'form', novalidate: true });
  const content = body(form);
  form.append(
    h('div', { class: 'modal__body tp-dialog__body' }, content, err),
    h('div', { class: 'modal__footer' },
      extra,
      h('button', { class: 'btn btn--ghost', type: 'button', dataset: { close: '1' } }, 'Отмена'),
      okBtn));
  const dlg = h('dialog', { class: `modal tp-dialog${wide ? ' modal--wide tp-dialog--wide' : ''}`, 'aria-labelledby': titleId },
    h('div', { class: 'modal__header' },
      h('h3', { id: titleId }, title),
      h('button', { class: 'icon-btn', type: 'button', dataset: { close: '1' }, 'aria-label': 'Закрыть' }, icon('i-close'))),
    form);
  const back = document.activeElement;
  let result = null;
  return new Promise((resolve) => {
    dlg.addEventListener('click', (e) => {
      if (e.target.closest('[data-close]')) { dlg.close(); return; }
      if (e.target === dlg) {
        const r = dlg.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dlg.close();
      }
    });
    dlg.addEventListener('close', () => {
      dlg.remove();
      if (back && document.contains(back)) back.focus?.();
      resolve(result);
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      okBtn.disabled = true;
      try {
        result = await onSubmit(form);
        if (result === false) { result = null; return; } // onSubmit сам показал ошибку
        dlg.close();
      } catch (ex) {
        err.textContent = ex?.message || String(ex);
      } finally { okBtn.disabled = false; }
    });
    document.body.append(dlg);
    dlg.showModal();
    const first = form.querySelector('input:not([type=hidden]):not([type=file]):not([type=radio]):not([type=checkbox]), textarea, select');
    (first || okBtn).focus();
  });
}

/** Ошибка поля формы: показать текст и бросить (formDialog выведет его под формой) */
export function fail(text, el) {
  el?.focus?.();
  throw new Error(text);
}

/** Цвет полоски хитов по доле */
export function hpTone(hp, max) {
  const p = max > 0 ? hp / max : 0;
  return p > 0.5 ? 'ok' : p > 0.25 ? 'warn' : 'danger';
}

/** Полоска хитов */
export function hpBar(hp, max, { label } = {}) {
  const p = max > 0 ? clamp(Math.round((hp / max) * 100), 0, 100) : 0;
  return h('div', {
    class: `tp-hpbar tp-hpbar--${hpTone(hp, max)}`, role: 'progressbar',
    'aria-valuemin': '0', 'aria-valuemax': String(max || 0), 'aria-valuenow': String(hp || 0),
    'aria-label': label || 'Хиты',
  }, h('span', { class: 'tp-hpbar__fill', style: { width: `${p}%` } }));
}

/** Портрет героя / противника: картинка или буква на цвете фишки */
export function portrait(x, size = 'md', text = null) {
  const el = h('span', {
    class: `tp-portrait tp-portrait--${size}`, style: { '--c': safeColor(x?.color) }, 'aria-hidden': 'true',
  }, text || firstLetter(x?.name));
  const url = safeMediaUrl(x?.portrait);
  if (url) {
    const img = h('img', { class: 'tp-portrait__img', alt: '', src: url, decoding: 'async', draggable: false });
    img.addEventListener('error', () => img.remove());
    el.append(img);
  }
  return el;
}

/** Имя пользователя (игрока) по id */
export function userName(userId) {
  if (!userId) return '';
  const server = serverOf();
  const u = findUser(userId, server);
  return u ? displayName(u) : 'игрок вышел';
}

/** Сервер стола (по каналу) */
export function serverOf(channelId = null) {
  const ch = channelId ? getChannel(channelId) : null;
  return (ch && getServer(ch.serverId)) || getServer();
}

export const myId = () => state.user?.id || null;

/** Выбрать файл-картинку (Promise<File|null>) */
export function pickImage() {
  return new Promise((resolve) => {
    const inp = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true });
    let done = false;
    inp.addEventListener('change', () => { done = true; resolve(inp.files?.[0] || null); inp.remove(); });
    // окно выбора закрыли без файла — фокус вернулся в документ
    window.addEventListener('focus', () => setTimeout(() => { if (!done) { resolve(null); inp.remove(); } }, 600), { once: true });
    document.body.append(inp);
    inp.click();
  });
}

const IMG_MAX = 10 * 1024 * 1024;
/** Загрузить картинку на сервер → '/media/uploads/…' */
export async function uploadImage(file) {
  if (!file) return null;
  const m = /^image\/(png|jpeg|webp|gif)$/.exec(file.type);
  if (!m) throw new Error('Нужна картинка: PNG, JPEG, WebP или GIF');
  if (file.size > IMG_MAX) throw new Error('Картинка больше 10 МБ');
  // сервер хранит файл с расширением из имени, а стол принимает только .png/.jpg/.webp/.gif —
  // имя берём по типу картинки (у «map.jfif» или файла без расширения иначе не будет нужного)
  const named = new File([file], `image.${m[1] === 'jpeg' ? 'jpg' : m[1]}`, { type: file.type });
  const att = await api.uploadAttachment(named);
  if (!att?.url) throw new Error('Не удалось загрузить картинку');
  return att.url;
}

/** Текст броска: «d20 + 8 · выпало 14» (выпавшие и отброшенные кости) */
export function rollDetails(roll) {
  if (!roll || roll.hidden && roll.total == null) return 'мастер бросил скрыто';
  const dice = (roll.dice || []).map((d) => (d.drop ? `(${d.v})` : String(d.v)));
  const parts = [roll.expr || ''];
  if (roll.mode === 'adv') parts.push('с преимуществом');
  if (roll.mode === 'dis') parts.push('с помехой');
  if (dice.length) parts.push(`выпало ${dice.join(', ')}`);
  return parts.filter(Boolean).join(' · ');
}

export function critText(roll) {
  if (roll?.crit === 'success') return 'Критический успех!';
  if (roll?.crit === 'fail') return 'Критический провал';
  return '';
}

/** Выражение d20 + бонус: '1d20+5' / '1d20-1' / '1d20' */
export const d20 = (bonus) => (bonus ? `1d20${bonus > 0 ? '+' : '-'}${Math.abs(bonus)}` : '1d20');

/** Последний бросок из списка (по времени) с фильтром */
export function lastRoll(rolls, pred) {
  let best = null;
  for (const r of rolls || []) if (pred(r) && (!best || (r.at || 0) >= (best.at || 0))) best = r;
  return best;
}

/** Короткая дата: «5 дек» / «5 дек 2025» */
export function shortDate(v) {
  const ms = typeof v === 'number' ? v : Date.parse(v);
  if (!Number.isFinite(ms)) return typeof v === 'string' ? v : '';
  const d = new Date(ms);
  const opts = { day: 'numeric', month: 'short' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString('ru-RU', opts).replace('.', '').replace(' г.', '');
}

/** Значение для <input type="date"> */
export function dateInputValue(v) {
  const ms = typeof v === 'number' ? v : Date.parse(v);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Сохранить фокус при перерисовке: ключ data-fk у активного элемента */
export function keepFocus(root, render) {
  const a = document.activeElement;
  const key = a && root.contains(a) ? a.dataset?.fk : null;
  const st = a && key && 'selectionStart' in a ? [a.selectionStart, a.selectionEnd] : null;
  render();
  if (!key) return;
  const el = root.querySelector(`[data-fk="${CSS.escape(key)}"]`);
  if (el) {
    el.focus({ preventScroll: true });
    if (st && 'setSelectionRange' in el) try { el.setSelectionRange(st[0], st[1]); } catch { /* не текст */ }
  }
}

/** Карточка-секция */
export function card(title, { cls = '', aside = null, headingLevel = 'h2', id } = {}, ...children) {
  const hid = id || uid('sec');
  return h('section', { class: `tp-card ${cls}`.trim(), 'aria-labelledby': hid },
    h('div', { class: 'tp-card__head' }, h(headingLevel, { class: 'tp-card__title', id: hid }, title), aside),
    ...children);
}

/** Пустое место с пояснением */
export const empty = (text) => h('p', { class: 'tp-empty' }, text);
