// «Стол»: классы и расы для мастера создания героя. Свой пересказ по SRD 5.1 (CC BY 4.0), только 1-й уровень.
// Без DOM. Тексты — для человека, который ни разу не играл: что это за выбор и чем он поможет.
import { STAT_KEYS, mod } from './rules.js';

/** Стандартный набор характеристик: шесть чисел раздаются по порядку, важному для класса */
export const STANDARD_ARRAY = [15, 14, 13, 12, 10, 8];

/** Сложность класса для новичка: подпись и оттенок */
export const LEVELS = {
  easy: { label: 'просто', tone: 'ok' },
  mid: { label: 'средне', tone: 'warn' },
  hard: { label: 'сложно', tone: 'danger' },
};

// Доспех: base — основа КД, dex — добавлять ли ЛОВ (true / число — не больше), shield — щит (+2)
// Атака: stat — от какой характеристики ('finesse' — лучшая из СИЛ и ЛОВ), die — кость урона, plus — добавка к урону
export const CLASSES = [
  {
    key: 'fighter', name: 'Воин', level: 'easy', hitDie: 10,
    short: 'Крепкий боец в доспехах. Бьёт оружием и держит удар.',
    want: 'быть в гуще схватки и защищать друзей',
    fight: 'стоит впереди, бьёт мечом и редко падает',
    main: 'str',
    saves: ['str', 'con'],
    skillCount: 2,
    skillFrom: ['acrobatics', 'animal', 'athletics', 'history', 'insight', 'intimidation', 'perception', 'survival'],
    skillPick: ['athletics', 'perception'],
    order: ['str', 'con', 'dex', 'wis', 'cha', 'int'],
    armor: { name: 'Кольчуга и щит', base: 16, dex: false, shield: true },
    attacks: [
      { name: 'Длинный меч', stat: 'str', die: '1d8', plus: 2, note: 'вплотную · рубящий (+2 от стиля «Дуэль»)' },
      { name: 'Лёгкий арбалет', stat: 'dex', die: '1d8', note: '80 / 320 фт · колющий' },
    ],
    gear: ['Кольчуга', 'Щит', 'Длинный меч', 'Лёгкий арбалет и 20 болтов', 'Набор путешественника: рюкзак, спальник, верёвка, факелы, еда на 10 дней', '10 зм'],
    features: [
      ['Боевой стиль: дуэль', '+2 к урону, когда в одной руке оружие, а во второй нет другого оружия (щит можно).'],
      ['Второе дыхание', 'Раз до отдыха бонусным действием восстановите 1d10 + уровень хитов.'],
    ],
  },
  {
    key: 'rogue', name: 'Плут', level: 'easy', hitDie: 8,
    short: 'Ловкач: скрытность, замки и внезапные удары.',
    want: 'красться, вскрывать замки и бить исподтишка',
    fight: 'держится в тени и наносит большой урон скрытой атакой',
    main: 'dex',
    saves: ['dex', 'int'],
    skillCount: 4,
    skillFrom: ['acrobatics', 'athletics', 'deception', 'insight', 'intimidation', 'investigation', 'perception', 'performance', 'persuasion', 'sleight', 'stealth'],
    skillPick: ['stealth', 'sleight', 'perception', 'deception'],
    expertise: 2, expertPick: ['stealth', 'sleight'],
    order: ['dex', 'con', 'cha', 'wis', 'int', 'str'],
    armor: { name: 'Кожаный доспех', base: 11, dex: true },
    attacks: [
      { name: 'Рапира', stat: 'finesse', die: '1d8', note: 'вплотную · колющий' },
      { name: 'Короткий лук', stat: 'dex', die: '1d6', note: '80 / 320 фт · колющий' },
    ],
    gear: ['Кожаный доспех', 'Рапира', 'Короткий лук и 20 стрел', 'Два кинжала', 'Воровские инструменты', 'Набор взломщика: рюкзак, ломик, фонарь, верёвка', '15 зм'],
    features: [
      ['Скрытая атака · 1d6', 'Раз в ход добавьте 1d6 урона, если у вас преимущество или рядом с целью стоит ваш союзник.'],
      ['Компетентность', 'В двух навыках бонус мастерства удваивается (на листе — кружок с двойной рамкой).'],
      ['Воровской жаргон', 'Тайный язык и знаки, понятные только плутам.'],
    ],
  },
  {
    key: 'ranger', name: 'Следопыт', level: 'mid', hitDie: 10,
    short: 'Охотник и лучник, лучше всех знает дикие земли.',
    want: 'выслеживать врагов и стрелять издалека',
    fight: 'стреляет из лука и знает повадки врагов',
    main: 'dex',
    saves: ['str', 'dex'],
    skillCount: 3,
    skillFrom: ['animal', 'athletics', 'insight', 'investigation', 'nature', 'perception', 'stealth', 'survival'],
    skillPick: ['survival', 'perception', 'stealth'],
    order: ['dex', 'con', 'wis', 'str', 'int', 'cha'],
    armor: { name: 'Чешуйчатый доспех', base: 14, dex: 2 },
    attacks: [
      { name: 'Длинный лук', stat: 'dex', die: '1d8', note: '150 / 600 фт · колющий' },
      { name: 'Короткий меч', stat: 'finesse', die: '1d6', note: 'вплотную · колющий, мечей два' },
    ],
    gear: ['Чешуйчатый доспех (мешает красться)', 'Длинный лук и 20 стрел', 'Два коротких меча', 'Набор путешественника: рюкзак, спальник, верёвка, факелы, еда на 10 дней', '10 зм'],
    features: [
      ['Избранный враг', 'Выберите вид врагов (например, гоблины или нежить): по их следам и о них самих вы узнаёте больше — преимущество на такие проверки.'],
      ['Исследователь природы', 'В родной местности (лес, горы, болота…) группа не плутает, а вы замечаете всё вокруг.'],
    ],
  },
  {
    key: 'cleric', name: 'Жрец', level: 'mid', hitDie: 8,
    short: 'Лечит друзей и получает силу от божества.',
    want: 'помогать группе и не давать никому упасть',
    fight: 'лечит, защищает молитвами и неплохо бьёт булавой',
    main: 'wis',
    saves: ['wis', 'cha'],
    skillCount: 2,
    skillFrom: ['history', 'insight', 'medicine', 'persuasion', 'religion'],
    skillPick: ['medicine', 'insight'],
    order: ['wis', 'con', 'str', 'cha', 'dex', 'int'],
    armor: { name: 'Кольчуга и щит', base: 16, dex: false, shield: true },
    attacks: [
      { name: 'Булава', stat: 'str', die: '1d6', note: 'вплотную · дробящий' },
      { name: 'Лёгкий арбалет', stat: 'dex', die: '1d8', note: '80 / 320 фт · колющий' },
    ],
    gear: ['Кольчуга', 'Щит', 'Булава', 'Лёгкий арбалет и 20 болтов', 'Священный символ', 'Набор священника: рюкзак, одеяло, свечи, вода', '15 зм'],
    features: [
      ['Заклинания (от Мудрости)', '3 заговора и 2 ячейки 1-го круга до отдыха. Для начала: «Лечение ран» (1d8 + Мудрость хитов касанием), «Благословение» (+1d4 к атакам и спасброскам трёх союзников), заговор «Священное пламя» (враг делает спасбросок Ловкости или получает 1d8 урона).'],
      ['Домен жизни', 'Ваши лечащие заклинания лечат на 2 + круг заклинания больше. Можно носить тяжёлые доспехи.'],
    ],
  },
  {
    key: 'bard', name: 'Бард', level: 'mid', hitDie: 8,
    short: 'Вдохновляет союзников словом и музыкой, немного колдует.',
    want: 'много говорить, договариваться и поддерживать',
    fight: 'даёт союзникам бонусы и мешает врагам заклинаниями',
    main: 'cha',
    saves: ['dex', 'cha'],
    skillCount: 3,
    skillFrom: ['athletics', 'acrobatics', 'sleight', 'stealth', 'arcana', 'history', 'investigation', 'nature', 'religion', 'animal', 'insight', 'medicine', 'perception', 'survival', 'deception', 'intimidation', 'performance', 'persuasion'],
    skillPick: ['persuasion', 'performance', 'deception'],
    order: ['cha', 'dex', 'con', 'wis', 'int', 'str'],
    armor: { name: 'Кожаный доспех', base: 11, dex: true },
    attacks: [
      { name: 'Рапира', stat: 'finesse', die: '1d8', note: 'вплотную · колющий' },
      { name: 'Кинжал', stat: 'finesse', die: '1d4', note: 'вплотную или бросок 20 / 60 фт' },
    ],
    gear: ['Кожаный доспех', 'Рапира', 'Кинжал', 'Лютня', 'Набор артиста: рюкзак, костюм, грим, свечи', '10 зм'],
    features: [
      ['Вдохновение барда · d6', 'Бонусным действием дайте союзнику кость d6: он добавит её к одной атаке, проверке или спасброску. Столько раз, сколько у вас бонус Харизмы, до долгого отдыха.'],
      ['Заклинания (от Харизмы)', '2 заговора и 2 ячейки 1-го круга. Для начала: «Лечащее слово» (1d4 + Харизма хитов союзнику издалека), «Очарование личности», заговор «Злая насмешка» (враг делает спасбросок Мудрости или получает 1d4 урона и помеху на атаку).'],
    ],
  },
  {
    key: 'wizard', name: 'Волшебник', level: 'hard', hitDie: 6,
    short: 'Учёный маг: мощные заклинания, но хрупкое тело.',
    want: 'выбирать заклинания и решать задачи головой',
    fight: 'держится позади и бьёт врагов магией, но падает от пары ударов',
    main: 'int',
    saves: ['int', 'wis'],
    skillCount: 2,
    skillFrom: ['arcana', 'history', 'insight', 'investigation', 'medicine', 'religion'],
    skillPick: ['arcana', 'investigation'],
    order: ['int', 'con', 'dex', 'wis', 'cha', 'str'],
    armor: { name: 'Без доспеха', base: 10, dex: true },
    attacks: [
      { name: 'Огненный снаряд', stat: 'int', die: '1d10', note: 'заговор · 120 фт · огонь' },
      { name: 'Боевой посох', stat: 'str', die: '1d6', note: 'вплотную · дробящий' },
    ],
    gear: ['Книга заклинаний', 'Боевой посох', 'Мешочек с компонентами', 'Набор учёного: рюкзак, книга, чернила, перо', '10 зм'],
    features: [
      ['Заклинания (от Интеллекта)', '3 заговора и 2 ячейки 1-го круга. Для начала: «Волшебная стрела» (три стрелы по 1d4 + 1, всегда попадают), «Щит» (реакция: +5 к КД до вашего хода), «Доспехи мага» (КД становится 13 + Ловкость на 8 часов).'],
      ['Магическое восстановление', 'Раз в день на коротком отдыхе верните одну потраченную ячейку заклинаний.'],
    ],
  },
];

// Бонусы: { стат: число }. choose — сколько ещё +1 игрок раздаёт сам (полуэльф); skills — навыки от расы;
// extraSkills — сколько навыков на выбор из любых; hpPerLevel — добавка к хитам за уровень (холмовой дварф)
export const RACES = [
  {
    key: 'human', name: 'Человек', bonus: { str: 1, dex: 1, con: 1, int: 1, wis: 1, cha: 1 }, speed: 30,
    traits: '+1 ко всем характеристикам. Самый простой выбор.',
    about: 'Самый обычный народ мира. Подходит к любому классу: понемногу лучше во всём.',
  },
  {
    key: 'elf', name: 'Эльф', bonus: { dex: 2, int: 1 }, speed: 30, skills: ['perception'],
    traits: 'Видит в темноте, владеет Восприятием, не спит, а медитирует 4 часа, магией не усыпить.',
    about: 'Изящный и долгоживущий народ. Ловкие и внимательные — хороши для плута, следопыта, волшебника.',
  },
  {
    key: 'dwarf', name: 'Дварф', bonus: { con: 2, wis: 1 }, speed: 25, hpPerLevel: 1,
    traits: 'Видит в темноте, стойкий к ядам, +1 хит за уровень. Тяжёлый доспех не замедляет.',
    about: 'Невысокий, крепкий и упрямый народ гор. Отлично держит удар — хорош для воина и жреца.',
  },
  {
    key: 'halfling', name: 'Полурослик', bonus: { dex: 2, cha: 1 }, speed: 25,
    traits: 'Везучий: выпала 1 на d20 — перебросьте. Храбрый, проскальзывает мимо крупных существ.',
    about: 'Маленький весёлый народ, которому всегда везёт. Хорош для плута и барда.',
  },
  {
    key: 'dragonborn', name: 'Драконорождённый', bonus: { str: 2, cha: 1 }, speed: 30,
    traits: 'Дыхание дракона: раз до отдыха — конус огня (или иной стихии) на 2d6 урона. Сопротивление этой стихии.',
    about: 'Потомки драконов, сильные и гордые. Хороши для воина и барда.',
  },
  {
    key: 'gnome', name: 'Гном', bonus: { int: 2, con: 1 }, speed: 25,
    traits: 'Видит в темноте. Преимущество на спасброски Интеллекта, Мудрости и Харизмы против магии.',
    about: 'Маленький любопытный народ изобретателей. Хорош для волшебника.',
  },
  {
    key: 'halfelf', name: 'Полуэльф', bonus: { cha: 2 }, choose: 2, extraSkills: 2, speed: 30,
    traits: '+1 ещё к двум характеристикам, два навыка на выбор, видит в темноте, магией не усыпить.',
    about: 'Наполовину человек, наполовину эльф: обаятельный и разносторонний. Хорош для барда.',
  },
  {
    key: 'halforc', name: 'Полуорк', bonus: { str: 2, con: 1 }, speed: 30, skills: ['intimidation'],
    traits: 'Видит в темноте, владеет Запугиванием. Раз в день при 0 хитов остаётся на ногах с 1 хитом.',
    about: 'Сильный и выносливый народ. Отлично подходит для воина.',
  },
  {
    key: 'tiefling', name: 'Тифлинг', bonus: { cha: 2, int: 1 }, speed: 30,
    traits: 'Видит в темноте, сопротивление огню, знает заговор «Чудотворство».',
    about: 'Люди с примесью адской крови: рожки, хвост и харизма. Хорош для барда и волшебника.',
  },
];

export const CLASS_BY_KEY = Object.fromEntries(CLASSES.map((c) => [c.key, c]));
export const RACE_BY_KEY = Object.fromEntries(RACES.map((r) => [r.key, r]));

/** Класс по ключу или русскому названию ('rogue' / 'Плут' / 'плут') */
export function findClass(v) {
  const s = String(v || '').trim().toLowerCase();
  return CLASS_BY_KEY[s] || CLASSES.find((c) => c.name.toLowerCase() === s) || null;
}

/** Раса по ключу или русскому названию */
export function findRace(v) {
  const s = String(v || '').trim().toLowerCase();
  return RACE_BY_KEY[s] || RACES.find((r) => r.name.toLowerCase() === s) || null;
}

/** Стандартный набор по порядку класса: { str: 8, dex: 15, … } */
export function suggestedBase(cls) {
  const out = {};
  (cls?.order || STAT_KEYS).forEach((k, i) => { out[k] = STANDARD_ARRAY[i]; });
  return out;
}

/** Две характеристики для «+1 на выбор» полуэльфа: важные для класса, кроме тех, что уже растут */
export function suggestedChoice(cls, race) {
  if (!race?.choose) return [];
  const order = cls?.order || STAT_KEYS;
  return order.filter((k) => !race.bonus[k]).slice(0, race.choose);
}

/** Бонусы расы с учётом выбора: { стат: +n } */
export function raceBonus(race, choice = []) {
  const b = { ...(race?.bonus || {}) };
  if (race?.choose) for (const k of choice.slice(0, race.choose)) if (!race.bonus[k]) b[k] = (b[k] || 0) + 1;
  return b;
}

/** Итог: база + бонус расы */
export function finalStats(base, race, choice = []) {
  const b = raceBonus(race, choice);
  return Object.fromEntries(STAT_KEYS.map((k) => [k, (base?.[k] ?? 10) + (b[k] || 0)]));
}

/** Хиты на 1-м уровне: кость хитов целиком + мод ТЕЛ (+ бонус расы) */
export function startHp(cls, race, stats) {
  return Math.max(1, (cls?.hitDie || 8) + mod(stats?.con) + (race?.hpPerLevel || 0));
}

/** КД от стартового доспеха */
export function startAc(cls, stats) {
  const a = cls?.armor || { base: 10, dex: true };
  let dex = a.dex === false ? 0 : mod(stats?.dex);
  if (typeof a.dex === 'number') dex = Math.min(dex, a.dex);
  return a.base + dex + (a.shield ? 2 : 0);
}

/** Атаки 1-го уровня: бонус попадания = мод + мастерство, урон = кость + мод (+ добавка) */
export function startAttacks(cls, stats, prof = 2) {
  return (cls?.attacks || []).map((a) => {
    const m = a.stat === 'finesse' ? Math.max(mod(stats?.str), mod(stats?.dex)) : mod(stats?.[a.stat]);
    const dmg = m + (a.plus || 0);
    return {
      name: a.name,
      bonus: m + prof,
      damage: dmg ? `${a.die}${dmg > 0 ? '+' : '-'}${Math.abs(dmg)}` : a.die,
      note: a.note || '',
    };
  });
}

/** Навыки, которые даёт раса (их не выбирают) */
export const raceSkills = (race) => race?.skills || [];

/** Предложенные навыки класса (без тех, что уже даёт раса); добираем из списка класса до нужного числа */
export function suggestedSkills(cls, race) {
  const fixed = new Set(raceSkills(race));
  const n = cls?.skillCount || 2;
  const out = (cls?.skillPick || []).filter((k) => !fixed.has(k));
  for (const k of cls?.skillFrom || []) {
    if (out.length >= n) break;
    if (!fixed.has(k) && !out.includes(k)) out.push(k);
  }
  return out.slice(0, n);
}

/** Навыки-«эксперты» класса (плут): предложенные, если выбраны, иначе первые выбранные */
export function suggestedExpertise(cls, skills) {
  const n = cls?.expertise || 0;
  if (!n) return [];
  const out = (cls.expertPick || []).filter((k) => skills.includes(k));
  for (const k of skills) { if (out.length >= n) break; if (!out.includes(k)) out.push(k); }
  return out.slice(0, n);
}

/** Текст особенностей для листа героя: класс + раса */
export function featuresText(cls, race) {
  const lines = (cls?.features || []).map(([t, d]) => `${t}. ${d}`);
  if (race) lines.push(`${race.name}: ${race.traits}`);
  return lines.join('\n');
}

/** Собрать героя 1-го уровня из выбора мастера создания */
export function buildHero({ cls, race, base, choice = [], skills = [], extra = [], name, color, portrait = null, notes = '' }) {
  const stats = finalStats(base, race, choice);
  const prof = 2;
  const hpMax = startHp(cls, race, stats);
  const allSkills = [...new Set([...raceSkills(race), ...skills, ...extra])];
  return {
    name: String(name || '').trim(),
    cls: cls?.name || '',
    race: race?.name || '',
    level: 1,
    color,
    portrait: portrait || null,
    hp: hpMax, hpMax, tempHp: 0,
    ac: startAc(cls, stats),
    speed: race?.speed || 30,
    stats,
    prof,
    saves: [...(cls?.saves || [])],
    skills: allSkills,
    expertise: suggestedExpertise(cls, allSkills),
    attacks: startAttacks(cls, stats, prof),
    features: featuresText(cls, race),
    inventory: (cls?.gear || []).join('\n'),
    notes: String(notes || ''),
    conditions: [],
  };
}

/** Что даёт характеристика — простыми словами */
export const STAT_HINTS = {
  str: 'бить оружием вплотную, поднимать, толкать, лазать',
  dex: 'стрелять, уворачиваться, красться, ходить первым в бою',
  con: 'здоровье и выносливость: чем выше, тем больше хитов',
  int: 'знания, память, магия волшебника',
  wis: 'внимательность, чутьё, магия жреца',
  cha: 'уговорить, обмануть, вдохновить; магия барда',
};

/** Для чего навык — простыми словами */
export const SKILL_HINTS = {
  athletics: 'лазать, плыть, прыгать, бороться',
  acrobatics: 'удержать равновесие, кувырок',
  sleight: 'стащить, подбросить, показать фокус',
  stealth: 'красться и прятаться',
  arcana: 'знать о магии и чудищах из неё',
  history: 'события, народы, легенды',
  investigation: 'искать улики и делать выводы',
  nature: 'растения, звери, погода',
  religion: 'боги, обряды, нежить',
  animal: 'успокоить зверя, править конём',
  insight: 'понять, врёт ли собеседник',
  medicine: 'остановить кровь, понять болезнь',
  perception: 'заметить засаду или ловушку',
  survival: 'идти по следу, найти дорогу',
  deception: 'убедительно соврать',
  intimidation: 'напугать, надавить',
  performance: 'спеть, сыграть, выступить',
  persuasion: 'уговорить по-хорошему',
};

/** Цвета фишки на выбор */
export const HERO_COLORS = ['#6a45ff', '#2a8fd6', '#2f9e6a', '#b5642b', '#d2303f', '#c2409a', '#c7a23a', '#5d6474'];
