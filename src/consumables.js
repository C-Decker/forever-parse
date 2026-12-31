// Sorts buffs and item uses into categories.
//
// Known spell IDs come first because many buffs do not carry the item's name ("Supreme Power" is a
// flask). Name patterns then catch items that are new in Forever, whose IDs are not listed here.

export const CATEGORIES = [
  { id: 'flask', label: 'Flask' },
  { id: 'elixir', label: 'Elixirs & jujus' },
  { id: 'food', label: 'Food & drink' },
  { id: 'weapon', label: 'Weapon oil, stone or imbue' },
  { id: 'potion', label: 'Potions & on-use items' },
  { id: 'external', label: 'Cooldowns from other players' },
  { id: 'raid', label: 'Raid & class buffs' },
  { id: 'world', label: 'World buffs' },
];

const BY_ID = {
  flask: {
    17626: 'Flask of the Titans', 17627: 'Flask of Distilled Wisdom', 17628: 'Flask of Supreme Power',
    17629: 'Flask of Chromatic Resistance',
  },
  elixir: {
    17538: 'Elixir of the Mongoose', 17539: 'Greater Arcane Elixir', 11390: 'Arcane Elixir',
    11474: 'Elixir of Shadow Power', 26276: 'Elixir of Greater Firepower', 7844: 'Elixir of Firepower',
    21920: 'Elixir of Frost Power', 11405: 'Elixir of Giants', 11334: 'Elixir of Greater Agility',
    11348: 'Elixir of Superior Defense', 3593: 'Elixir of Fortitude', 24363: 'Mageblood Potion',
    24361: "Major Troll's Blood Potion", 11371: 'Gift of Arthas', 17038: 'Winterfall Firewater',
    16323: 'Juju Power', 16329: 'Juju Might', 16325: 'Juju Chill', 16326: 'Juju Ember', 16322: 'Juju Flurry',
    16327: 'Juju Guile', 10667: 'R.O.I.D.S', 10669: 'Ground Scorpok Assay', 10692: 'Cerebral Cortex Compound',
    10668: 'Lung Juice Cocktail', 10693: 'Gizzard Gum',
  },
  food: {
    18192: 'Grilled Squid', 18194: 'Nightfin Soup', 22730: "Runn Tum Tuber Surprise", 25661: "Dirge's Kickin' Chimaerok Chops",
    15852: 'Dragonbreath Chili', 18125: 'Blessed Sunfruit', 18141: 'Blessed Sunfruit Juice', 25804: 'Rumsey Rum Black Label',
  },
  potion: {
    17528: 'Mighty Rage Potion', 17531: 'Major Mana Potion', 17530: 'Superior Mana Potion', 17534: 'Major Healing Potion',
    17540: 'Greater Stoneshield Potion', 6615: 'Free Action Potion', 24364: 'Living Action Potion',
    3169: 'Limited Invulnerability Potion', 17543: 'Greater Fire Protection Potion', 17544: 'Greater Frost Protection Potion',
    17546: 'Greater Nature Protection Potion', 17548: 'Greater Shadow Protection Potion',
    17549: 'Greater Arcane Protection Potion', 2379: 'Swiftness Potion', 16666: 'Demonic Rune', 27869: 'Dark Rune',
    9512: 'Thistle Tea', 13241: 'Goblin Sapper Charge',
  },
  world: {
    22888: 'Rallying Cry of the Dragonslayer', 16609: "Warchief's Blessing", 24425: 'Spirit of Zandalar',
    15366: 'Songflower Serenade', 22817: "Fengus' Ferocity", 22818: "Mol'dar's Moxie", 22820: "Slip'kik's Savvy",
  },
};

const KNOWN = new Map();
for (const [category, spells] of Object.entries(BY_ID)) {
  for (const [id, name] of Object.entries(spells)) KNOWN.set(Number(id), { category, name });
}

// Cast on a player by someone else at a chosen moment, so who gave it and when matters.
export const EXTERNAL_BUFFS = [
  'Innervate', 'Power Infusion', 'Mana Tide', 'Bloodlust', 'Heroism', 'Battle Squawk',
  'Blessing of Protection', 'Blessing of Sacrifice', 'Pain Suppression',
];

// Items whose use is logged under a name shared by several of them.
const ITEM_USES = { 'restore mana': 'Mana potion', 'replenish mana': 'Mana gem', 'healing potion': 'Healing potion', 'restore energy': 'Thistle Tea' };

const BY_NAME = [
  ['world', /^(rallying cry of the dragonslayer|warchief's blessing|might of stormwind|spirit of zandalar|songflower serenade|fengus' ferocity|mol'dar's moxie|slip'kik's savvy|sayge's dark fortune)/i],
  ['external', new RegExp(`^(${EXTERNAL_BUFFS.join('|')})`, 'i')],
  // Before the item patterns, so that "Flask" or "Elixir" in a name never loses to a class buff.
  ['flask', /\bflask\b/i],
  ['weapon', /\b(wizard oil|mana oil|sharpening stone|weightstone|shadow oil|frost oil)\b/i],
  ['potion', /\bpotion\b|\bhealthstone\b|\b(dark|demonic) rune\b|sapper charge|dynamite|\bgrenade\b|thistle tea|\bmighty rage\b/i],
  ['elixir', /\belixir\b|\bjuju\b|firewater|\bscroll of\b/i],
  ['food', /^well fed$|dragonbreath chili|\brum\b|\bsoup\b/i],
  ['raid', /^(arcane (intellect|brilliance)|power word: fortitude|prayer of (fortitude|spirit|shadow protection)|divine spirit|shadow protection|mark of the wild|gift of the wild|thorns|(greater )?blessing of|battle shout|commanding shout|leader of the pack|trueshot aura|moonkin aura|blood pact|strength of earth|grace of air|windfury totem|mana spring|(devotion|retribution|concentration|sanctity|fire resistance|frost resistance|shadow resistance) aura)/i],
];

export function classify(id, name = '') {
  const known = KNOWN.get(Number(id));
  if (known) return known;
  const use = ITEM_USES[name.toLowerCase()];
  if (use) return { category: 'potion', name: use };
  for (const [category, pattern] of BY_NAME) {
    if (pattern.test(name)) return { category, name };
  }
  return null;
}

// Warcraft Logs names some of these by effect ("Sharpened +8"), so the item name wins.
const TEMP_ENCHANTS = {
  2628: 'Brilliant Wizard Oil', 2629: 'Brilliant Mana Oil', 2506: 'Elemental Sharpening Stone',
  1643: 'Dense Sharpening Stone', 1703: 'Dense Weightstone', 2684: 'Consecrated Sharpening Stone', 2685: 'Blessed Wizard Oil',
};

const MANA_CLASSES = new Set(['Priest', 'Mage', 'Warlock', 'Druid', 'Paladin', 'Shaman', 'Hunter']);
export const usesMana = (className) => MANA_CLASSES.has(className);

const USE_GROUPS = [
  ['Mana potions', /mana potion/i, true],
  ['Dark & demonic runes', /\brune$/i, true],
  ['Mana gems', /mana gem/i, false],
  ['Healing potions & healthstones', /healing potion|healthstone/i, false],
  ['Other potions & items', /./, false],
];

// Totals by type. Mana potions and runes are listed for mana users even at zero, because zero is the finding.
export function countUses(items, className) {
  const groups = USE_GROUPS.map(([label, , always]) => ({ label, always: always && usesMana(className), times: [] }));
  for (const item of items) groups[USE_GROUPS.findIndex(([, pattern]) => pattern.test(item.name))].times.push(item.t);
  return groups;
}

export function tempEnchantName(item) {
  if (!item?.temporaryEnchant) return null;
  return TEMP_ENCHANTS[item.temporaryEnchant] || item.temporaryEnchantName || `Weapon enhancement #${item.temporaryEnchant}`;
}
