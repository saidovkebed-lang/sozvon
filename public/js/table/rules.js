// «Стол»: справочники D&D 5e (свой пересказ по SRD 5.1, CC BY 4.0) и простые расчёты.
// Без DOM — файл может импортировать и сервер. Классы и расы для создания героя — в classes.js.

/** Характеристики по порядку листа героя: ключ, название, сокращение */
export const STATS = [
  { key: 'str', name: 'Сила', short: 'СИЛ' },
  { key: 'dex', name: 'Ловкость', short: 'ЛОВ' },
  { key: 'con', name: 'Телосложение', short: 'ТЕЛ' },
  { key: 'int', name: 'Интеллект', short: 'ИНТ' },
  { key: 'wis', name: 'Мудрость', short: 'МДР' },
  { key: 'cha', name: 'Харизма', short: 'ХАР' },
];
export const STAT_KEYS = STATS.map((s) => s.key);
export const STAT_NAMES = Object.fromEntries(STATS.map((s) => [s.key, s.name]));
export const STAT_SHORT = Object.fromEntries(STATS.map((s) => [s.key, s.short]));

/** 18 навыков: ключ, характеристика, название */
export const SKILLS = [
  { key: 'athletics', stat: 'str', name: 'Атлетика' },
  { key: 'acrobatics', stat: 'dex', name: 'Акробатика' },
  { key: 'sleight', stat: 'dex', name: 'Ловкость рук' },
  { key: 'stealth', stat: 'dex', name: 'Скрытность' },
  { key: 'arcana', stat: 'int', name: 'Магия' },
  { key: 'history', stat: 'int', name: 'История' },
  { key: 'investigation', stat: 'int', name: 'Анализ' },
  { key: 'nature', stat: 'int', name: 'Природа' },
  { key: 'religion', stat: 'int', name: 'Религия' },
  { key: 'animal', stat: 'wis', name: 'Уход за животными' },
  { key: 'insight', stat: 'wis', name: 'Проницательность' },
  { key: 'medicine', stat: 'wis', name: 'Медицина' },
  { key: 'perception', stat: 'wis', name: 'Восприятие' },
  { key: 'survival', stat: 'wis', name: 'Выживание' },
  { key: 'deception', stat: 'cha', name: 'Обман' },
  { key: 'intimidation', stat: 'cha', name: 'Запугивание' },
  { key: 'performance', stat: 'cha', name: 'Выступление' },
  { key: 'persuasion', stat: 'cha', name: 'Убеждение' },
];
export const SKILL_BY_KEY = Object.fromEntries(SKILLS.map((s) => [s.key, s]));

/** 15 состояний: ключ, название, короткое объяснение для подсказки */
export const CONDITIONS = [
  { key: 'blinded', name: 'ослеплён', hint: 'Ничего не видит: проваливает проверки, где нужно зрение. Его атаки — с помехой, атаки по нему — с преимуществом.' },
  { key: 'charmed', name: 'очарован', hint: 'Не может напасть на того, кто его очаровал. Тот получает преимущество, когда уговаривает его.' },
  { key: 'deafened', name: 'оглох', hint: 'Ничего не слышит: проваливает проверки, где нужен слух.' },
  { key: 'frightened', name: 'испуган', hint: 'Пока видит источник страха — помеха на атаки и проверки; добровольно подойти к нему не может.' },
  { key: 'grappled', name: 'схвачен', hint: 'Скорость 0, пока его держат. Вырваться — проверка Атлетики или Акробатики.' },
  { key: 'incapacitated', name: 'недееспособен', hint: 'Не может совершать действия и реакции.' },
  { key: 'invisible', name: 'невидим', hint: 'Его не видно без магии. Его атаки — с преимуществом, атаки по нему — с помехой.' },
  { key: 'paralyzed', name: 'парализован', hint: 'Не двигается и не говорит, проваливает спасброски СИЛ и ЛОВ. Атаки по нему — с преимуществом, удар вплотную — критический.' },
  { key: 'petrified', name: 'окаменел', hint: 'Превращён в камень: недееспособен, ничего не чувствует, урон по нему уменьшен вдвое.' },
  { key: 'poisoned', name: 'отравлен', hint: 'Помеха на броски атаки и проверки характеристик.' },
  { key: 'prone', name: 'сбит с ног', hint: 'Лежит: передвигается ползком, его атаки — с помехой. Вплотную по нему — с преимуществом, издалека — с помехой. Встать — половина скорости.' },
  { key: 'restrained', name: 'опутан', hint: 'Скорость 0. Его атаки и спасброски ЛОВ — с помехой, атаки по нему — с преимуществом.' },
  { key: 'stunned', name: 'ошеломлён', hint: 'Недееспособен, едва может говорить, проваливает спасброски СИЛ и ЛОВ. Атаки по нему — с преимуществом.' },
  { key: 'unconscious', name: 'без сознания', hint: 'Без чувств, роняет всё и падает. Атаки по нему — с преимуществом, удар вплотную — критический.' },
  { key: 'exhaustion', name: 'истощение', hint: 'Усталость накапливается по уровням: помеха на проверки, потом на атаки и спасброски, меньше скорость и хиты. Снимается отдыхом.' },
];
export const CONDITION_BY_KEY = Object.fromEntries(CONDITIONS.map((c) => [c.key, c]));

/** Состояние противника для игроков (поле wound в виде игрока) */
export const WOUNDS = { ok: 'цел', hurt: 'ранен', bad: 'тяжело ранен', down: 'повержен' };

/** Модификатор характеристики: floor((стат − 10) / 2) */
export function mod(score) {
  const n = Number(score);
  return Math.floor(((Number.isFinite(n) ? n : 10) - 10) / 2);
}

/** '+3' / '−1' / '+0' (настоящий знак минуса) */
export function fmtMod(n) {
  const v = Math.trunc(Number(n) || 0);
  return v < 0 ? `−${Math.abs(v)}` : `+${v}`;
}

/** Бонус мастерства по уровню: 2 + floor((уровень − 1) / 4) */
export function profByLevel(level) {
  const l = Math.min(20, Math.max(1, Math.trunc(Number(level) || 1)));
  return 2 + Math.floor((l - 1) / 4);
}

/** Бонус мастерства героя (своё значение или по уровню) */
export function heroProf(hero) {
  const p = Number(hero?.prof);
  return Number.isFinite(p) && p > 0 ? p : profByLevel(hero?.level);
}

const statOf = (hero, stat) => mod(hero?.stats?.[stat]);
const has = (list, key) => Array.isArray(list) && list.includes(key);

/** Навык = мод характеристики + мастерство, если владеет */
export function skillBonus(hero, key) {
  const s = SKILL_BY_KEY[key];
  if (!s) return 0;
  // экспертиза — двойное мастерство
  const prof = has(hero?.expertise, key) ? 2 * heroProf(hero) : has(hero?.skills, key) ? heroProf(hero) : 0;
  return statOf(hero, s.stat) + prof;
}

/** Спасбросок = мод характеристики + мастерство, если владеет */
export function saveBonus(hero, stat) {
  return statOf(hero, stat) + (has(hero?.saves, stat) ? heroProf(hero) : 0);
}

/** Инициатива = мод ЛОВ */
export function initBonus(hero) {
  return statOf(hero, 'dex');
}
