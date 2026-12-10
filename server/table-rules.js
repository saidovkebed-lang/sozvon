// Справочники «Стола» для проверки на сервере (D&D 5e, основа — SRD 5.1, CC BY 4.0).
// Те же ключи — в клиенте (public/js/table/rules.js): они хранятся в db.json, переименовывать нельзя.
// Класс и раса героя — свободные строки (клиент предлагает списки, сервер ими не ограничивает).

/** Характеристики: Сила, Ловкость, Телосложение, Интеллект, Мудрость, Харизма */
export const STATS = Object.freeze(['str', 'dex', 'con', 'int', 'wis', 'cha']);

/** 18 навыков → характеристика */
export const SKILLS = Object.freeze({
  athletics: 'str',
  acrobatics: 'dex', sleight: 'dex', stealth: 'dex',
  arcana: 'int', history: 'int', investigation: 'int', nature: 'int', religion: 'int',
  animal: 'wis', insight: 'wis', medicine: 'wis', perception: 'wis', survival: 'wis',
  deception: 'cha', intimidation: 'cha', performance: 'cha', persuasion: 'cha',
});
export const SKILL_KEYS = Object.freeze(Object.keys(SKILLS));

/** 15 состояний */
export const CONDITIONS = Object.freeze([
  'blinded', 'charmed', 'deafened', 'frightened', 'grappled', 'incapacitated', 'invisible', 'paralyzed',
  'petrified', 'poisoned', 'prone', 'restrained', 'stunned', 'unconscious', 'exhaustion',
]);

export const CLASS_MAX = 30;
export const RACE_MAX = 30;

/** Модификатор характеристики */
export const statMod = (score) => Math.floor((score - 10) / 2);
/** Бонус мастерства по уровню: 2 на 1–4, 3 на 5–8, … 6 на 17–20 */
export const profForLevel = (level) => 2 + Math.floor((level - 1) / 4);
