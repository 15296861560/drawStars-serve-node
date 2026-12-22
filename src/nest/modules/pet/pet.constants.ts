/**
 * 星旅萌宠域常量（PRD v1.0 / 详细设计 v1.0）
 * - 等级/体力/道具/目的地/奖池/皮肤默认值/错误码
 * - 运营配置以 pet_config 存储，group 为 base/travel/economy/gomoku/skin/switch
 */

/** 业务错误码（AllExceptionsFilter 透传） */
export const PET_CODES = {
  NO_PET: 'PET_NO_PET',
  STAMINA_NOT_ENOUGH: 'PET_STAMINA_NOT_ENOUGH',
  COIN_NOT_ENOUGH: 'PET_COIN_NOT_ENOUGH',
  STAR_NOT_ENOUGH: 'PET_STAR_NOT_ENOUGH',
  EXCHANGE_LIMIT: 'PET_EXCHANGE_LIMIT',
  DAILY_LIMIT: 'PET_DAILY_LIMIT',
  SHIELD_ACTIVE: 'PET_SHIELD_ACTIVE',
  TRAVELING: 'PET_TRAVELING',
  TRAVEL_UNCLAIMED: 'PET_TRAVEL_UNCLAIMED',
  NOT_OWNER: 'PET_NOT_OWNER',
  MATCH_FULL: 'PET_MATCH_FULL',
  GAME_OVER: 'PET_GAME_OVER',
  RATE_LIMIT: 'PET_RATE_LIMIT',
  VISIT_FORBIDDEN: 'PET_VISIT_FORBIDDEN',
  INVALID_PARAM: 'PET_INVALID_PARAM',
  ALREADY_BONDED: 'PET_ALREADY_BONDED',
  FRIEND_LIMIT: 'PET_FRIEND_LIMIT',
  MODULE_OFF: 'PET_MODULE_OFF',
} as const

export const MAX_LEVEL = 50
export const FEED_DAILY_LIMIT = 6
export const FRIEND_LIMIT = 3
export const STAMINA_STEP_MS = 10 * 60 * 1000
export const STAMINA_STEP_VALUE = 5
/** 定时自动消耗：每 2 小时 -80（宠物日常代谢，净速率 -10/小时，出游中照常结算） */
export const STAMINA_DECAY_MS = 2 * 60 * 60 * 1000
export const STAMINA_DECAY_VALUE = 80
export const STAMINA_MAX = 500
export const COIN_PENDING_CAP = 300
export const COIN_PENDING_STEP_MS = 30 * 60 * 1000
export const COIN_PENDING_STEP_VALUE = 10
export const STROKE_GROWTH = 2
export const STROKE_INTIMACY = 1

/** 升下一级所需成长 */
export function growthNeed(level: number): number {
  return 100 + (level - 1) * 50
}

/** 体力上限 */
export function staminaCapOf(level: number): number {
  return Math.min(STAMINA_MAX, 100 + 10 * (level - 1))
}

/** 投喂道具 */
export type PetItem = {
  itemKey: string
  name: string
  emoji: string
  price: number
  growth: number
  stamina: number
  intimacy: number
  /** 本命宠物：cat / dog / ''（空表示无本命加成） */
  favoriteSpecies: '' | 'cat' | 'dog'
  /** 本命宠物投喂额外成长值 */
  bonusGrowth: number
  /** 本命宠物投喂额外亲密度 */
  bonusIntimacy: number
  desc: string
  /** 1 上架 / 0 下架 */
  status: number
  sort: number
}

/** 道具字典（默认值；运营可在道具管理中覆盖） */
export const PET_ITEMS: PetItem[] = [
  {
    itemKey: 'cat_food',
    name: '小鱼干',
    emoji: '🐟',
    price: 20,
    growth: 10,
    stamina: 5,
    intimacy: 0,
    favoriteSpecies: 'cat',
    bonusGrowth: 5,
    bonusIntimacy: 1,
    desc: '猫猫最爱，成长 +10 / 体力 +5；猫咪吃额外 +5 成长 +1 亲密',
    status: 1,
    sort: 1,
  },
  {
    itemKey: 'can',
    name: '肉罐头',
    emoji: '🥫',
    price: 60,
    growth: 35,
    stamina: 20,
    intimacy: 1,
    favoriteSpecies: 'dog',
    bonusGrowth: 5,
    bonusIntimacy: 1,
    desc: '豪华大餐，成长 +35 / 体力 +20 / 亲密 +1；狗狗吃额外 +5 成长 +1 亲密',
    status: 1,
    sort: 2,
  },
  {
    itemKey: 'fish',
    name: '风干鱼',
    emoji: '🍥',
    price: 100,
    growth: 20,
    stamina: 10,
    intimacy: 0,
    favoriteSpecies: 'cat',
    bonusGrowth: 5,
    bonusIntimacy: 1,
    desc: '出游加成：当日出游金币 ×1.05；猫咪吃额外 +5 成长 +1 亲密',
    status: 1,
    sort: 3,
  },
  {
    itemKey: 'cat_kibble',
    name: '猫粮',
    emoji: '🥣',
    price: 30,
    growth: 18,
    stamina: 10,
    intimacy: 0,
    favoriteSpecies: 'cat',
    bonusGrowth: 5,
    bonusIntimacy: 1,
    desc: '每日一碗，成长 +18 / 体力 +10；猫咪吃额外 +5 成长 +1 亲密',
    status: 1,
    sort: 4,
  },
  {
    itemKey: 'dog_kibble',
    name: '狗粮',
    emoji: '🍲',
    price: 30,
    growth: 18,
    stamina: 10,
    intimacy: 0,
    favoriteSpecies: 'dog',
    bonusGrowth: 5,
    bonusIntimacy: 1,
    desc: '营养均衡，成长 +18 / 体力 +10；狗狗吃额外 +5 成长 +1 亲密',
    status: 1,
    sort: 5,
  },
  {
    itemKey: 'bone',
    name: '骨头',
    emoji: '🦴',
    price: 45,
    growth: 24,
    stamina: 8,
    intimacy: 1,
    favoriteSpecies: 'dog',
    bonusGrowth: 5,
    bonusIntimacy: 1,
    desc: '磨牙好物，成长 +24 / 体力 +8 / 亲密 +1；狗狗吃额外 +5 成长 +1 亲密',
    status: 1,
    sort: 6,
  },
]

const toNonNegInt = (value: unknown, fallback = 0): number => {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback
}

/** 规范化道具配置，非法字段回退默认值 */
export function normalizePetItem(raw: unknown, index = 0): PetItem | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const itemKey = String(row.itemKey ?? '').trim()
  const name = String(row.name ?? '').trim()
  if (!itemKey || !name) return null
  const favorite = String(row.favoriteSpecies ?? '')
  return {
    itemKey,
    name,
    emoji: String(row.emoji ?? '').trim() || '🍽️',
    price: toNonNegInt(row.price),
    growth: toNonNegInt(row.growth),
    stamina: toNonNegInt(row.stamina),
    intimacy: toNonNegInt(row.intimacy),
    favoriteSpecies: favorite === 'cat' || favorite === 'dog' ? favorite : '',
    bonusGrowth: toNonNegInt(row.bonusGrowth),
    bonusIntimacy: toNonNegInt(row.bonusIntimacy),
    desc: String(row.desc ?? ''),
    status: row.status === undefined ? 1 : Number(row.status) ? 1 : 0,
    sort: row.sort === undefined ? index + 1 : toNonNegInt(row.sort, index + 1),
  }
}

export function findItem(itemKey: string, items: readonly PetItem[] = PET_ITEMS) {
  return items.find(i => i.itemKey === itemKey) || null
}

/** 出游目的地 */
export const TRAVEL_DESTINATIONS = [
  { key: 'pine', name: '松林小径', emoji: '🌲', desc: '拾松果的安静午后' },
  { key: 'seaside', name: '海盐沙滩', emoji: '🌊', desc: '把脚印留在潮线边' },
  { key: 'town', name: '夜市灯街', emoji: '🏮', desc: '带一串糖葫芦回家' },
  { key: 'moon', name: '月见山丘', emoji: '🌙', desc: '离星星最近的地方' },
] as const

/** 出游时长档位（minutes / stamina / 金币基数 / 道具概率） */
export const TRAVEL_DURATIONS = [
  { key: 't10', name: '10 分钟', minutes: 10, stamina: 10, coinBase: 30, growth: 3, itemProb: 0.15 },
  { key: 't120', name: '2 小时', minutes: 120, stamina: 25, coinBase: 120, growth: 8, itemProb: 0.35 },
  { key: 't360', name: '6 小时', minutes: 360, stamina: 45, coinBase: 260, growth: 15, itemProb: 0.55 },
  { key: 't720', name: '12 小时', minutes: 720, stamina: 70, coinBase: 420, growth: 25, itemProb: 0.7 },
] as const

export function findTravelDuration(key: string) {
  return TRAVEL_DURATIONS.find(d => d.key === key) || null
}

export function findDestination(key: string) {
  return TRAVEL_DESTINATIONS.find(d => d.key === key) || null
}

/** 明信片文案（服务端模板） */
export const TRAVEL_POSTCARDS = [
  '今天的风很软，我把想说的话留在树梢上了。',
  '沙滩上捡到一枚会发光的贝壳，替你收好了。',
  '夜市好热闹，给你带了最小的那盏灯。',
  '山丘上的星星比平时近了一点，像你。',
] as const

/** 抽奖奖池（概率合计 100） */
export const LOTTERY_PRIZES = [
  { key: 'coin_10', name: '10 金币', type: 'coin', value: 10, prob: 30, pityValue: 10 },
  { key: 'coin_30', name: '30 金币', type: 'coin', value: 30, prob: 30, pityValue: 30 },
  { key: 'coin_60', name: '60 金币', type: 'coin', value: 60, prob: 20, pityValue: 60 },
  { key: 'coin_100', name: '100 金币', type: 'coin', value: 100, prob: 12, pityValue: 100 },
  { key: 'can_1', name: '肉罐头 ×1', type: 'item', value: 1, prob: 5, pityValue: 60, itemKey: 'can' },
  { key: 'fish_1', name: '风干鱼 ×1', type: 'item', value: 1, prob: 2, pityValue: 100, itemKey: 'fish' },
  { key: 'growth_20', name: '成长 +20', type: 'growth', value: 20, prob: 1, pityValue: 20 },
] as const

export const LOTTERY_COST = 50
export const LOTTERY_DAILY_LIMIT = 10
export const LOTTERY_PITY_LIMIT = 10
export const LOTTERY_PITY_TARGET = 100

/** 兑换券虚拟道具键（空投固定奖励发放到背包） */
export const VOUCHER_ITEM_KEY = 'voucher'
export const VOUCHER_ITEM_NAME = '兑换券'

/** 空投发放方式：pool 奖池随机（每日限量发完即止）/ fixed 指定固定奖励 */
export const AIRDROP_MODE_POOL = 'pool'
export const AIRDROP_MODE_FIXED = 'fixed'
export const AIRDROP_FIXED_TYPES = ['coin', 'item', 'voucher'] as const

/** 空投奖池（概率合计 100；stock 为每日限量，0 表示不限量） */
export const AIRDROP_PRIZES = [
  { key: 'coin_20', name: '20 金币', type: 'coin', value: 20, prob: 40, stock: 100 },
  { key: 'coin_50', name: '50 金币', type: 'coin', value: 50, prob: 20, stock: 50 },
  { key: 'item_cat_food', name: '小鱼干 ×2', type: 'item', value: 2, prob: 20, itemKey: 'cat_food', stock: 60 },
  { key: 'item_can', name: '肉罐头 ×1', type: 'item', value: 1, prob: 10, itemKey: 'can', stock: 30 },
  { key: 'growth_30', name: '成长 +30', type: 'growth', value: 30, prob: 10, stock: 30 },
] as const

/** 空投固定奖励默认配置 */
export const AIRDROP_FIXED_DEFAULT = { type: 'coin', value: 20, itemKey: 'cat_food' } as const

/** 破坏结果（概率合计 100） */
export const PRANK_OUTCOMES = [
  { key: 'small', name: '扒拉倒了一盆花', rate: 0.05, cap: 20, prob: 35 },
  { key: 'mid', name: '打翻了零食罐', rate: 0.08, cap: 30, prob: 25 },
  { key: 'big', name: '拆了半个沙发', rate: 0.12, cap: 40, prob: 20 },
  { key: 'fail', name: '被当场抓包，什么也没得手', rate: 0, cap: 0, prob: 15 },
  { key: 'shield', name: '撞上了护盾，弹回去了', rate: 0, cap: 0, prob: 5 },
] as const

/** 皮肤字典（8 款） */
export const PET_SKINS = [
  {
    skinKey: 'cat_origin',
    species: 'cat',
    name: '原装小猫',
    unlockType: 'default',
    unlockValue: 0,
    copywriting: '出厂设置，毛茸茸的那种。',
    sort: 1,
  },
  {
    skinKey: 'dog_origin',
    species: 'dog',
    name: '原装小狗',
    unlockType: 'default',
    unlockValue: 0,
    copywriting: '摇尾巴是默认语言。',
    sort: 2,
  },
  {
    skinKey: 'friend_medal',
    species: 'all',
    name: '萌友勋章',
    unlockType: 'bond_count',
    unlockValue: 1,
    copywriting: '第一段结伴，值得一枚勋章。',
    sort: 3,
  },
  {
    skinKey: 'star_sleepy',
    species: 'all',
    name: '星光眠眠',
    unlockType: 'travel_count',
    unlockValue: 5,
    copywriting: '走过五段路，睡意里都是星光。',
    sort: 4,
  },
  {
    skinKey: 'picnic_buddy',
    species: 'all',
    name: '野餐搭子',
    unlockType: 'friend_feed',
    unlockValue: 20,
    copywriting: '二十次互相投喂，换来一块野餐布。',
    sort: 5,
  },
  {
    skinKey: 'wind_messenger',
    species: 'all',
    name: '追风信使',
    unlockType: 'travel_count',
    unlockValue: 15,
    copywriting: '十五段旅程，风替你送信。',
    sort: 6,
  },
  {
    skinKey: 'warm_dango',
    species: 'all',
    name: '暖炉团子',
    unlockType: 'feed_count',
    unlockValue: 100,
    copywriting: '被投喂一百次，暖成了一颗团子。',
    sort: 7,
  },
  {
    skinKey: 'mist_ranger',
    species: 'all',
    name: '雾屿游侠',
    unlockType: 'level',
    unlockValue: 10,
    copywriting: '十级的披风，适合在雾里走。',
    sort: 8,
  },
] as const

/** 五子棋机器人难度与默认三档（简单/中等/困难） */
export const GOMOKU_BOT_DIFFICULTIES = ['easy', 'medium', 'hard'] as const
export const GOMOKU_BOT_DIFFICULTY_LABELS: Record<string, string> = {
  easy: '简单',
  medium: '中等',
  hard: '困难',
}
export const GOMOKU_BOT_TIERS = [
  { bet: 100, difficulty: 'easy' },
  { bet: 1000, difficulty: 'medium' },
  { bet: 2000, difficulty: 'hard' },
] as const

/** 默认配置（首次读取/seed 写入） */
export const PET_CONFIG_DEFAULTS: Record<string, Record<string, unknown>> = {
  base: {
    feedDailyLimit: FEED_DAILY_LIMIT,
    strokeGrowth: STROKE_GROWTH,
    strokeIntimacy: STROKE_INTIMACY,
    friendLimit: FRIEND_LIMIT,
    renameDailyLimit: 1,
    maxLevel: MAX_LEVEL,
  },
  travel: {
    destinations: TRAVEL_DESTINATIONS,
    durations: TRAVEL_DURATIONS,
    autoClaimDays: 7,
  },
  economy: {
    coinPer30min: COIN_PENDING_STEP_VALUE,
    collectCap: COIN_PENDING_CAP,
    shieldCost: 50,
    shieldHours: 24,
    shieldMaxDays: 7,
    critChance: 0.1,
    critMaxPerDay: 3,
    exchangeRate: 100,
    exchangeStarDaily: 20,
    lotteryCost: LOTTERY_COST,
    lotteryDailyLimit: LOTTERY_DAILY_LIMIT,
    priestLimit: LOTTERY_PITY_LIMIT,
    lotteryPrizes: LOTTERY_PRIZES,
    airdropMode: AIRDROP_MODE_POOL,
    airdropFixed: AIRDROP_FIXED_DEFAULT,
    airdropPrizes: AIRDROP_PRIZES,
  },
  items: {
    list: PET_ITEMS,
    removed: [],
  },
  gomoku: {
    bets: [10, 50, 100],
    botTiers: GOMOKU_BOT_TIERS,
    dailyLimit: 5,
    turnSeconds: 30,
    timeoutLimit: 2,
    winRate: 0.95,
    winGrowth: 8,
    loseGrowth: 3,
  },
  switch: {
    moduleEnabled: true,
    entryEnabled: true,
    socialEnabled: true,
    plazaEnabled: true,
    travelEnabled: true,
    supplyEnabled: true,
    gomokuEnabled: true,
    skinsEnabled: true,
  },
}

/** 足迹类型中文名 */
export const EVENT_TITLES: Record<string, string> = {
  adopt: '我们把彼此领回了家',
  stroke: '被你摸头，尾巴摇成了螺旋桨',
  feed: '吃到好吃的，眼睛都亮了',
  friend_feed: '收到了远方寄来的一口投喂',
  friend_mutual: '今天的互相投喂，达成了',
  friend_bonded: '陪伴满十天，正式结伴',
  friend_release: '这段结伴停在今天',
  visit: '有朋友来家里坐了一会儿',
  prank: '家里被翻得乱七八糟',
  clean: '把乱糟糟收拾干净了',
  travel_start: '背起小包出发了',
  travel_return: '旅行回来了，带了一身风',
  travel_auto: '旅行太久，奖励被代为收好',
  level_up: '升级啦，成长了一点点',
  lottery: '抽到了小小惊喜',
  airdrop: '捡到一份空投',
  exchange: '用星光换到了金币',
  gomoku_win: '五子棋赢了一局',
  gomoku_lose: '五子棋惜败一局',
  gomoku_draw: '五子棋握手言和',
  rename: '换了一个新名字',
  skin_unlock: '解锁了新的样子',
  skin_equip: '换上了新的样子',
  shield: '给小屋加了护盾',
  collect: '收下了自动攒下的金币',
}
