// What one point of each stat is worth, per spec, from simulated fights by Swing Timer (WoWSims Forever),
// published 28 December 2026: https://swingtimer.com/wow-forever/stat-weights/
// Percent stats are per 1%. `perPoint` is the DPS, HPS or threat that one point of the reference stat adds.
// "At the cap" builds have a hit weight of 0, so hit is undervalued for players who are below the cap.

const melee = (build, strength, agility, crit, hit, haste, perPoint, extra) =>
  ({ build, unit: 'attack power', gain: 'DPS', perPoint, stats: { attackPower: 1, strength, agility, crit, meleeCrit: crit, hit, haste }, ...extra });
const tank = (build, strength, agility, crit, haste, stamina, defense, perPoint) => {
  const w = melee(build, strength, agility, crit, 0, haste, perPoint, { gain: 'threat a second' });
  return { ...w, stats: { ...w.stats, stamina, defense } };
};
const ranged = (build, agility, crit, intellect, perPoint) =>
  ({ build, unit: 'ranged attack power', gain: 'DPS', perPoint, stats: { attackPower: 1, rangedAttackPower: 1, agility, crit, meleeCrit: crit, hit: 0, intellect } });
const caster = (build, intellect, crit, hit, spirit, perPoint, schools = []) =>
  ({ build, unit: 'spell power', gain: 'DPS', perPoint, stats: { spellDamage: 1, intellect, crit, spellCrit: crit, hit, spellHit: hit, spirit, ...Object.fromEntries(schools.map((s) => [`${s}Damage`, 1])) } });
const healer = (build, intellect, mp5, crit, spirit, perPoint) =>
  ({ build, unit: 'healing power', gain: 'HPS', perPoint, stats: { healing: 1, intellect, mp5, crit, spellCrit: crit, spirit } });

const WEIGHTS = {
  'Warrior:Arms': melee('Arms', 2.16, 1.96, 35.8, 0, 19.4, 0.301),
  'Warrior:Fury': melee('Fury', 2.24, 2.10, 37.5, 15.1, 19.2, 0.338),
  'Warrior:Protection': tank('Protection (Balanced)', 2.25, 1.05, 24.8, 12.0, 0.20, -0.70, 0.559),
  'Paladin:Retribution': melee('Retribution (Unsealed Wrath)', 2.48, 1.93, 34.1, 0, 48.0, 0.208),
  'Paladin:Protection': tank('Protection', 2.24, 1.41, 39.9, 37.8, 0.34, -1.39, 0.227),
  'Paladin:Holy': healer('Holy', 2.88, 2.55, 36.4, 0.48, 0.386),
  'Hunter:BeastMastery': ranged('Beast Mastery', 2.98, 40.4, 1.12, 0.220),
  'Hunter:Marksmanship': ranged('Marksmanship', 3.00, 40.2, 1.13, 0.247),
  'Hunter:Survival': ranged('Survival (Ranged)', 3.18, 33.8, 1.10, 0.230),
  'Rogue:Assassination': melee('Assassination (Mutilate)', 1.08, 2.10, 24.6, 15.0, 14.6, 0.315),
  'Rogue:Combat': melee('Combat (Sinister Strike)', 1.08, 1.81, 19.0, 13.1, 13.0, 0.398),
  'Rogue:Subtlety': melee('Subtlety (Death Mark)', 1.12, 2.01, 22.9, 9.4, 9.4, 0.393),
  'Shaman:Enhancement': melee('Enhancement', 2.24, 1.53, 28.6, 0, 29.5, 0.220),
  'Shaman:Elemental': caster('Elemental', 0.20, 11.0, 0, 0, 0.637, ['nature']),
  'Shaman:Restoration': healer('Restoration', 3.65, 2.76, 20.5, 0.79, 0.367),
  'Druid:Feral': melee('Feral Cat', 2.42, 2.68, 28.6, 0, 11.4, 0.290),
  'Druid:Guardian': tank('Feral Bear', 2.16, 1.08, 21.4, 10.4, 0.22, -0.28, 0.831),
  'Druid:Balance': caster('Balance', 0.23, 10.4, 0, 0.02, 0.816),
  'Druid:Restoration': healer('Restoration', 2.48, 1.57, 13.6, 3.74, 0.314),
  'Priest:Shadow': caster('Shadow', 0.29, 14.7, 0.3, 0, 0.559, ['shadow']),
  'Priest:Holy': healer('Holy', 3.47, 4.00, 12.6, 1.85, 0.322),
  'Priest:Discipline': healer('Discipline', 3.86, 4.03, 17.8, 1.23, 0.242),
  'Mage:Arcane': caster('Arcane', 1.15, 12.1, 2.8, 0.28, 0.548, ['arcane']),
  'Mage:Fire': caster('Fire', 0.38, 12.8, 0, 0.02, 0.716, ['fire']),
  'Mage:Frost': caster('Frost (Incineration)', 0.20, 10.1, 0, 0.02, 0.688, ['frost']),
  'Warlock:Affliction': caster('Affliction (Wrack)', 0.33, 10.8, 0, 0.01, 0.870, ['shadow']),
  'Warlock:Demonology': caster('Demonology (Fire Brand)', 0.54, 7.8, 6.0, 0.09, 0.823),
  'Warlock:Destruction': caster('Destruction', 0.43, 10.1, 0, 0.15, 0.798),
};

export const weightsFor = (className, spec) => WEIGHTS[`${className}:${String(spec ?? '').replace(/\s/g, '')}`] ?? null;
