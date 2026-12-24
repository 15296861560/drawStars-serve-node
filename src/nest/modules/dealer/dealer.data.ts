/**
 * 发牌助手（dealer）静态数据与默认配置（PRD v1.0）
 * - 角色库 / 内置版型 / 规则文档种子：模块启动时幂等写入数据库（仅表为空时）
 * - 内置版型与身份库/规则文档后续由 PC 管理端维护
 */

export type Camp = 'wolf' | 'good' | 'other'
export type Category = 'divine' | 'wolf' | 'villager' | 'other'
export type RuleCategory = 'beginner' | 'host' | 'role' | 'board'

export interface DealerRoleDef {
  roleKey: string
  name: string
  category: Category
  camp: Camp
  skillDesc: string
  icon: string
  sortWeight: number
}

export interface DealerBoardRole extends DealerRoleDef {
  count: number
  isCustom: boolean
}

export interface DealerCampSummary {
  camp: Camp
  name: string
  count: number
}

export interface DealerBoardSnapshot {
  source: 'builtin' | 'local'
  boardId: string | null
  gameKey: string
  name: string
  playerCount: number
  version: number
  roles: DealerBoardRole[]
  camps: DealerCampSummary[]
  ruleDocId?: string | null
}

export interface DealerBoardSeed {
  key: string
  name: string
  playerCount: number
  roles: Array<{ roleKey: string; count: number }>
  ruleKey?: string
  sortWeight: number
}

export interface DealerRuleSeed {
  key: string
  title: string
  category: RuleCategory
  summary: string
  pinned: boolean
  sortWeight: number
  contentMd: string
}

export const CAMP_NAMES: Record<Camp, string> = {
  wolf: '狼人阵营',
  good: '好人阵营',
  other: '其他',
}

export const CATEGORY_NAMES: Record<Category, string> = {
  divine: '神职',
  wolf: '狼人',
  villager: '平民',
  other: '其他',
}

export const RULE_CATEGORY_NAMES: Record<RuleCategory, string> = {
  beginner: '新手入门',
  host: '主持指南',
  role: '角色图鉴',
  board: '版型规则',
}

/** 错误码（PRD 7.3） */
export const DEALER_CODES = {
  ROOM_NOT_FOUND: 'DEALER_ROOM_NOT_FOUND',
  ROOM_CLOSED: 'DEALER_ROOM_CLOSED',
  ROOM_FULL: 'DEALER_ROOM_FULL',
  ROOM_NUMBER_INVALID: 'DEALER_ROOM_NUMBER_INVALID',
  NOT_HOST: 'DEALER_NOT_HOST',
  NOT_MEMBER: 'DEALER_NOT_MEMBER',
  NOT_SEATED: 'DEALER_NOT_SEATED',
  HOST_CANNOT_SEAT: 'DEALER_HOST_CANNOT_SEAT',
  SEAT_TAKEN: 'DEALER_SEAT_TAKEN',
  SEAT_INVALID: 'DEALER_SEAT_INVALID',
  SEAT_LOCKED: 'DEALER_SEAT_LOCKED',
  BOARD_INVALID: 'DEALER_BOARD_INVALID',
  BOARD_CHANGE_BLOCKED: 'DEALER_BOARD_CHANGE_BLOCKED',
  BOARD_LOCKED: 'DEALER_BOARD_LOCKED',
  SEATS_INCOMPLETE: 'DEALER_SEATS_INCOMPLETE',
  ALREADY_DEALT: 'DEALER_ALREADY_DEALT',
  NOT_DEALT: 'DEALER_NOT_DEALT',
  ROUND_SETTLED: 'DEALER_ROUND_SETTLED',
  ROUND_LOCKED: 'DEALER_ROUND_LOCKED',
  IDENTITY_UNAVAILABLE: 'DEALER_IDENTITY_UNAVAILABLE',
  BET_NOT_SEATED: 'DEALER_BET_NOT_SEATED',
  BET_CLOSED: 'DEALER_BET_CLOSED',
  BET_INVALID_TIER: 'DEALER_BET_INVALID_TIER',
  BET_INSUFFICIENT: 'DEALER_BET_INSUFFICIENT',
  BET_LIMIT: 'DEALER_BET_LIMIT',
  BET_WITHDRAWN: 'DEALER_BET_WITHDRAWN',
  INVALID_CAMP: 'DEALER_INVALID_CAMP',
  BUILTIN_READONLY: 'DEALER_BUILTIN_READONLY',
  RATE_LIMIT: 'DEALER_RATE_LIMIT',
  ACTIVE_ROOM_EXISTS: 'DEALER_ACTIVE_ROOM_EXISTS',
  FEATURE_OFF: 'DEALER_FEATURE_OFF',
  LOCATION_INVALID: 'DEALER_LOCATION_INVALID',
} as const

export const DEALER_DEFAULTS = {
  dealer_enabled: true,
  werewolf_enabled: true,
  dealer_betting_enabled: true,
  win_score: 20,
  lose_score: 10,
  daily_plus_cap: 120,
  daily_minus_cap: 60,
  bet_tiers: [10, 30, 50, 100],
  bet_multiplier: 2,
  daily_stake_cap: 200,
  max_candidates: 4,
  wolf_know_each_other: true,
  room_idle_close_hours: 2,
  room_max_age_hours: 24,
}

export interface DealerRuntimeConfig {
  dealerEnabled: boolean
  werewolfEnabled: boolean
  bettingEnabled: boolean
  winScore: number
  loseScore: number
  dailyPlusCap: number
  dailyMinusCap: number
  betTiers: number[]
  betMultiplier: number
  dailyStakeCap: number
  maxCandidates: number
  wolfKnowEachOther: boolean
  roomIdleCloseHours: number
  roomMaxAgeHours: number
}

/** 版型角色条数校验：6–18 人、至少 1 狼人 + 1 好人、总张数等于人数 */
export function validateBoardRoles(rawRoles: unknown, playerCount: unknown): { ok: boolean; msg?: string } {
  const n = Number(playerCount)
  if (!Number.isFinite(n) || n < 6 || n > 18) return { ok: false, msg: '版型人数需为 6-18 人' }
  if (!Array.isArray(rawRoles) || !rawRoles.length) return { ok: false, msg: '请至少选择 1 个身份' }
  let total = 0
  let hasWolf = false
  let hasGood = false
  for (const raw of rawRoles) {
    const r = (raw || {}) as Record<string, unknown>
    const count = Math.floor(Number(r.count))
    const camp = String(r.camp || '')
    if (!r.name || !['wolf', 'good', 'other'].includes(camp)) {
      return { ok: false, msg: '身份配置不合法' }
    }
    if (!Number.isFinite(count) || count < 1 || count > 18) {
      return { ok: false, msg: '身份数量不合法' }
    }
    total += count
    if (camp === 'wolf') hasWolf = true
    if (camp === 'good') hasGood = true
  }
  if (total !== n) return { ok: false, msg: `身份总数 ${total} 与版型人数 ${n} 不一致` }
  if (!hasWolf || !hasGood) return { ok: false, msg: '至少需要 1 名狼人阵营与 1 名好人阵营身份' }
  return { ok: true }
}

/** 汇总阵营张数（按 狼人 → 好人 → 其他 排序，仅保留有角色的阵营） */
export function summarizeCamps(roles: Array<{ camp: string; count: number }>): DealerCampSummary[] {
  const order: Camp[] = ['wolf', 'good', 'other']
  return order
    .map(camp => ({
      camp,
      name: CAMP_NAMES[camp],
      count: roles.filter(r => r.camp === camp).reduce((s, r) => s + (Number(r.count) || 0), 0),
    }))
    .filter(c => c.count > 0)
}

/** 展开为洗牌用多重集（每张身份一项） */
export function expandRoles(roles: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  for (const r of roles) {
    const count = Math.max(1, Math.floor(Number(r.count) || 1))
    for (let i = 0; i < count; i++) out.push({ ...r, count: 1 })
  }
  return out
}

/** 规范化外部提交的本地版型快照（服务端校验后用） */
export function normalizeBoardSnapshot(
  raw: unknown,
  gameKey = 'werewolf'
): DealerBoardSnapshot | null {
  if (!raw || typeof raw !== 'object') return null
  const src = raw as Record<string, unknown>
  const name = String(src.name || '').trim().slice(0, 40)
  const playerCount = Math.floor(Number(src.playerCount))
  if (!name) return null
  const rawRoles = Array.isArray(src.roles) ? src.roles : []
  const check = validateBoardRoles(rawRoles, playerCount)
  if (!check.ok) return null
  const roles: DealerBoardRole[] = rawRoles.map((rawRole, index) => {
    const r = rawRole as Record<string, unknown>
    const camp = String(r.camp) as Camp
    const category = String(r.category || 'other') as Category
    return {
      roleKey: String(r.roleKey || `custom_${index}`).slice(0, 48),
      name: String(r.name || '').trim().slice(0, 16),
      category: ['divine', 'wolf', 'villager', 'other'].includes(category) ? category : 'other',
      camp: ['wolf', 'good', 'other'].includes(camp) ? camp : 'other',
      skillDesc: String(r.skillDesc || '').trim().slice(0, 200),
      icon: String(r.icon || '🎭').slice(0, 8),
      sortWeight: 0,
      count: Math.floor(Number(r.count) || 1),
      isCustom: !!r.custom || !!r.isCustom,
    }
  })
  return {
    source: 'local',
    boardId: null,
    gameKey,
    name,
    playerCount,
    version: 0,
    roles,
    camps: summarizeCamps(roles),
  }
}

/* ======================== 身份库种子（79 个角色，PRD 5.3 验收样例） ======================== */

function role(
  roleKey: string,
  name: string,
  category: Category,
  camp: Camp,
  icon: string,
  skillDesc: string
): DealerRoleDef {
  return { roleKey, name, category, camp, skillDesc, icon, sortWeight: 0 }
}

const good = (key: string, name: string, icon: string, desc: string, category: Category = 'divine') =>
  role(key, name, category, 'good', icon, desc)
const wolf = (key: string, name: string, icon: string, desc: string) =>
  role(key, name, 'wolf', 'wolf', icon, desc)

export const SEED_ROLES: DealerRoleDef[] = [
  /* ---- 神职（好人阵营） ---- */
  good('seer', '预言家', '🔮', '每晚可查验一名玩家的阵营（好人/狼人），次日可选择是否公布结果。'),
  good('witch', '女巫', '🧪', '拥有解药与毒药各一瓶，每晚最多使用一瓶（首夜是否可自救以版型规则为准）。'),
  good('hunter', '猎人', '🎯', '出局时可开枪带走一名玩家（被女巫毒害时通常不可开枪，以版型规则为准）。'),
  good('guard', '守卫', '🛡️', '每晚守护一名玩家免受狼人袭击，不可连续两晚守护同一人（以版型规则为准）。'),
  good('idiot', '白痴', '🤪', '被投票放逐时翻牌免于出局，之后保留发言权但失去投票权。'),
  good('knight', '骑士', '⚔️', '白天发言阶段可决斗一名玩家，对方为狼人则对方立即出局，否则骑士出局（每局一次）。'),
  good('dreamweaver', '摄梦人', '💤', '每晚选择一名玩家摄梦，被摄梦者当夜免疫狼人袭击；摄梦人出局时其摄梦对象一并出局（以版型规则为准）。'),
  good('medium', '通灵师', '🕯️', '每晚可查验一名玩家或已出局玩家的身份信息（以版型规则为准）。'),
  good('miracle_merchant', '奇迹商人', '🪄', '可按版型规则向其他玩家出售或赠予技能与道具（以版型规则为准）。'),
  good('bear', '熊', '🐻', '每晚可感知身边是否存在狼人（以版型规则为准）。'),
  good('fox_cub', '子狐', '🦊', '可查验相邻玩家阵营或继承狐狸能力（以版型规则为准）。'),
  good('pufferfish', '河豚', '🐡', '被放逐或出局时可反伤投票者或指定玩家（以版型规则为准）。'),
  good('white_cat', '白猫', '🐱', '首夜可指定一名玩家，自身出局时被指定者一并出局（以版型规则为准）。'),
  good('pure_girl', '纯白之女', '🕊️', '每晚可查验一名玩家身份，特殊胜利与出局条件以版型规则为准。'),
  good('gravekeeper', '守墓人', '⚰️', '每晚可查验一名已出局玩家的阵营（以版型规则为准）。'),
  good('crow', '乌鸦', '🐦‍⬛', '每晚可向一名玩家施加乌鸦标记，使其次日多一票（以版型规则为准）。'),
  good('dancer', '舞者', '💃', '每晚可邀请一名玩家共舞，共舞者当夜免疫狼人袭击（以版型规则为准）。'),
  good('awakened_witch', '觉醒女巫', '🌙', '女巫觉醒形态，拥有更强的药水能力（以版型规则为准）。'),
  good('awakened_seer', '觉醒预言家', '🌟', '预言家觉醒形态，查验能力增强（以版型规则为准）。'),
  good('awakened_dreamweaver', '觉醒摄梦人', '✨', '摄梦人觉醒形态，摄梦能力增强（以版型规则为准）。'),
  good('awakened_knight', '觉醒骑士', '🗡️', '骑士觉醒形态，决斗能力增强（以版型规则为准）。'),
  good('awakened_guard', '觉醒守卫', '🛡️', '守卫觉醒形态，守护能力增强（以版型规则为准）。'),
  good('demon_hunter', '猎魔人', '🏹', '每晚可狩猎一名玩家，命中狼人则对方出局（以版型规则为准）。'),
  good('black_market_merchant', '超级黑市商人', '💰', '可向玩家交易技能或情报（以版型规则为准）。'),
  good('poisoner', '毒师', '☠️', '可调配毒药使目标出局或技能失效（以版型规则为准）。'),
  good('masked', '蒙面人', '🎭', '拥有隐藏身份与特殊保护能力（以版型规则为准）。'),
  good('magician', '魔术师', '🃏', '每晚可交换两名玩家的号码（以版型规则为准）。'),
  good('alchemist_witch', '炼金魔女', '⚗️', '可炼制多种药水影响夜晚行动（以版型规则为准）。'),
  good('order_prince', '定序王子', '👑', '可调整夜晚行动顺序（以版型规则为准）。'),
  good('day_scholar', '白昼学者', '📜', '白天可查验或揭示信息（以版型规则为准）。'),
  good('flowing_earl', '流光伯爵', '🌠', '夜间可保护或追踪玩家（以版型规则为准）。'),
  good('awakened_fool', '觉醒愚者', '🤡', '愚者觉醒形态，拥有特殊出局与复活能力（以版型规则为准）。'),
  good('awakened_hunter', '觉醒猎人', '🎯', '猎人觉醒形态，开枪能力增强（以版型规则为准）。'),
  good('mirror_girl', '魔镜少女', '🪞', '可查验玩家阵营或复制能力（以版型规则为准）。'),
  good('bestower', '赋予师', '🎁', '可赋予其他玩家临时技能（以版型规则为准）。'),
  good('onmyoji', '阴阳师', '☯️', '可平衡昼夜与玩家状态（以版型规则为准）。'),
  good('elf', '小精灵', '🧚', '拥有辅助与保护能力（以版型规则为准）。'),
  good('hive_hunter', '蜂之狂猎', '🐝', '追猎目标，命中狼人时触发额外效果（以版型规则为准）。'),

  /* ---- 狼人（狼人阵营） ---- */
  wolf('wolf_normal', '普通狼人', '🐺', '夜间与狼队友共同睁眼，每夜共同袭击一名玩家；白天隐藏身份。'),
  wolf('wolf_king', '狼王', '👑', '出局时可开枪带走一名玩家（被毒时通常不可开枪，以版型规则为准）。'),
  wolf('white_wolf_king', '白狼王', '⚪', '白天可自爆并带走一名玩家（以版型规则为准）。'),
  wolf('wolf_beauty', '狼美人', '💋', '每晚可魅惑一名玩家，狼美人出局时被魅惑者殉情（以版型规则为准）。'),
  wolf('awakened_wolf_beauty', '觉醒狼美人', '🌹', '狼美人觉醒形态，魅惑能力增强（以版型规则为准）。'),
  wolf('wolf_witch', '狼巫', '🧙', '拥有狼人阵营的查验或技能能力（以版型规则为准）。'),
  wolf('undead_knight', '恶灵骑士', '🏇', '受攻击或出局时可反击（以版型规则为准）。'),
  wolf('nightmare_shadow', '噩梦之影', '🌑', '每晚恐惧一名玩家，使其当夜技能失效（以版型规则为准）。'),
  wolf('awakened_wolf_king', '觉醒狼王', '👑', '狼王觉醒形态，出局技能增强（以版型规则为准）。'),
  wolf('blood_moon_envoy', '血月使徒', '🩸', '血月之夜拥有强化能力（以版型规则为准）。'),
  wolf('decay', '腐夫', '🦠', '可腐蚀目标使技能失效（以版型规则为准）。'),
  wolf('fragrance_phantom', '寻香魅影', '🌸', '每晚追踪一名玩家（以版型规则为准）。'),
  wolf('awakened_gargoyle', '觉醒石像鬼', '🗿', '石像鬼觉醒形态，能力增强（以版型规则为准）。'),
  wolf('hidden_wolf', '隐狼', '🫥', '隐蔽身份，预言家查验显示为好人（以版型规则为准）。'),
  wolf('gargoyle', '石像鬼', '🗿', '可石化目标或查验身份（以版型规则为准）。'),
  wolf('wolf_claw', '狼鸦之爪', '🪶', '夜间可额外袭击或干扰（以版型规则为准）。'),
  wolf('mech_wolf', '机械狼', '🤖', '可按版型规则学习或复制一名出局玩家技能（以版型规则为准）。'),
  wolf('armor_wolf', '装甲狼', '🛡️', '拥有护甲，可抵挡一次伤害（以版型规则为准）。'),
  wolf('mask_wolf', '假面', '🎭', '可伪装身份或转移查验结果（以版型规则为准）。'),
  wolf('wolf_druid', '狼术师', '🪄', '拥有狼人阵营的术法技能（以版型规则为准）。'),
  wolf('crimson_wolf_king', '猩红狼王', '🔴', '猩红形态狼王，拥有强化出局技能（以版型规则为准）。'),
  wolf('nine_tails', '九尾', '🦊', '拥有多重形态或复活能力（以版型规则为准）。'),
  wolf('eclipse_wolf_queen', '蚀时狼妃', '⏳', '可操控时间影响行动顺序（以版型规则为准）。'),
  wolf('silent_mentor', '寂夜导师', '🌌', '夜间可引导或强化狼队友（以版型规则为准）。'),
  wolf('eclipse_maid', '蚀日侍女', '🌘', '可干扰白天投票或技能（以版型规则为准）。'),
  wolf('night_noble', '夜之贵族', '🥂', '拥有夜间特权（以版型规则为准）。'),
  wolf('awakened_white_wolf_king', '觉醒白狼王', '⚪', '白狼王觉醒形态（以版型规则为准）。'),
  wolf('awakened_hidden_wolf', '觉醒隐狼', '🫥', '隐狼觉醒形态（以版型规则为准）。'),
  wolf('malice', '恶灵', '👻', '出局后可继续影响场上（以版型规则为准）。'),
  wolf('phantom_thief', '怪盗狼王', '🎩', '可盗取玩家技能（以版型规则为准）。'),
  wolf('medusa', '美杜莎', '🐍', '可石化目标（以版型规则为准）。'),
  wolf('raven_ghost', '鸦翼鬼', '🪶', '可施加夜间干扰（以版型规则为准）。'),
  wolf('butcher', '屠夫', '🔪', '狼人阵营强化角色（以版型规则为准）。'),
  wolf('shadow_ghost', '隐鬼', '👤', '可隐匿行踪（以版型规则为准）。'),
  wolf('assassin_wolf', '刺客狼', '🗡️', '可指定刺杀目标（以版型规则为准）。'),

  /* ---- 平民（好人阵营） ---- */
  good('villager', '普通村民', '🧑‍🌾', '无特殊技能，通过发言与投票找出狼人。', 'villager'),
  good('alpaca', '羊驼', '🦙', '平民阵营特殊角色（以版型规则为准）。', 'villager'),
  good('lonely_girl', '孤单少女', '👧', '平民阵营特殊角色，出局可能影响场上（以版型规则为准）。', 'villager'),
  good('iron_good', '铁好人', '🛡️', '阵营坚定，查验始终显示好人（以版型规则为准）。', 'villager'),

  /* ---- 其他 ---- */
  role('half_blood', '混血儿', 'other', 'other', '🌗', '其他阵营；通常首夜选择一名玩家作为榜样，胜利条件跟随该玩家所在阵营（现场由主持人判定，以版型规则为准）。'),
  role('cupid', '丘比特', 'other', 'other', '💘', '首夜可将两名玩家结为情侣，胜利条件随情侣阵营（以版型规则为准）。'),
].map((r, i) => ({ ...r, sortWeight: 1000 - i }))

export const ROLE_MAP: Record<string, DealerRoleDef> = SEED_ROLES.reduce(
  (m, r) => {
    m[r.roleKey] = r
    return m
  },
  {} as Record<string, DealerRoleDef>
)

/* ======================== 内置版型种子（30 套，覆盖 6-18 人） ======================== */

export const SEED_BOARDS: DealerBoardSeed[] = [
  { key: 'pre_witch_hunter_guard', name: '预女猎守（标准）', playerCount: 12, ruleKey: 'pre_witch_hunter_guard', sortWeight: 1000, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 }, { roleKey: 'guard', count: 1 },
    { roleKey: 'wolf_normal', count: 4 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'mech_wolf_medium', name: '机械狼通灵师', playerCount: 12, ruleKey: 'mech_wolf_medium', sortWeight: 990, roles: [
    { roleKey: 'medium', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'guard', count: 1 }, { roleKey: 'hunter', count: 1 },
    { roleKey: 'wolf_normal', count: 3 }, { roleKey: 'mech_wolf', count: 1 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'mech_armor', name: '机械装甲', playerCount: 12, ruleKey: 'mech_armor', sortWeight: 980, roles: [
    { roleKey: 'medium', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 }, { roleKey: 'guard', count: 1 },
    { roleKey: 'mech_wolf', count: 1 }, { roleKey: 'armor_wolf', count: 1 }, { roleKey: 'wolf_normal', count: 2 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'crimson_hive', name: '猩红蜂舞', playerCount: 12, ruleKey: 'crimson_hive', sortWeight: 970, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'guard', count: 1 }, { roleKey: 'hive_hunter', count: 1 },
    { roleKey: 'crimson_wolf_king', count: 1 }, { roleKey: 'wolf_normal', count: 3 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'nightmare_dreamweaver', name: '噩梦之影摄梦人', playerCount: 13, ruleKey: 'nightmare_dreamweaver', sortWeight: 960, roles: [
    { roleKey: 'wolf_normal', count: 3 }, { roleKey: 'nightmare_shadow', count: 1 },
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 }, { roleKey: 'dreamweaver', count: 1 }, { roleKey: 'villager', count: 4 },
    { roleKey: 'half_blood', count: 1 },
  ] },
  { key: 'trick_realm', name: '诡术之境', playerCount: 12, ruleKey: 'trick_realm', sortWeight: 950, roles: [
    { roleKey: 'magician', count: 1 }, { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 },
    { roleKey: 'wolf_normal', count: 3 }, { roleKey: 'mask_wolf', count: 1 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'idiot_guard', name: '预女猎白（白痴）', playerCount: 12, ruleKey: 'idiot_guard', sortWeight: 940, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 }, { roleKey: 'idiot', count: 1 },
    { roleKey: 'wolf_normal', count: 4 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'knight_guard', name: '骑士守卫局', playerCount: 12, ruleKey: 'knight_guard', sortWeight: 930, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'knight', count: 1 }, { roleKey: 'guard', count: 1 },
    { roleKey: 'wolf_normal', count: 4 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'wolf_beauty_knight', name: '狼美人骑士局', playerCount: 12, ruleKey: 'wolf_beauty_knight', sortWeight: 920, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 }, { roleKey: 'knight', count: 1 },
    { roleKey: 'wolf_normal', count: 3 }, { roleKey: 'wolf_beauty', count: 1 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'white_wolf_king_guard', name: '白狼王守卫局', playerCount: 12, ruleKey: 'white_wolf_king_guard', sortWeight: 910, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 }, { roleKey: 'guard', count: 1 },
    { roleKey: 'wolf_normal', count: 3 }, { roleKey: 'white_wolf_king', count: 1 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'wolf_king_dreamweaver', name: '狼王摄梦人', playerCount: 12, ruleKey: 'wolf_king_dreamweaver', sortWeight: 900, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 }, { roleKey: 'dreamweaver', count: 1 },
    { roleKey: 'wolf_normal', count: 3 }, { roleKey: 'wolf_king', count: 1 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'gargoyle_guard', name: '石像鬼守卫局', playerCount: 12, ruleKey: 'gargoyle_guard', sortWeight: 890, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 }, { roleKey: 'guard', count: 1 },
    { roleKey: 'wolf_normal', count: 3 }, { roleKey: 'gargoyle', count: 1 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'hidden_wolf_medium', name: '隐狼通灵师', playerCount: 12, ruleKey: 'hidden_wolf_medium', sortWeight: 880, roles: [
    { roleKey: 'medium', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 }, { roleKey: 'guard', count: 1 },
    { roleKey: 'wolf_normal', count: 3 }, { roleKey: 'hidden_wolf', count: 1 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'nine_player_standard', name: '9 人预女猎', playerCount: 9, ruleKey: 'nine_player_standard', sortWeight: 870, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 },
    { roleKey: 'wolf_normal', count: 3 }, { roleKey: 'villager', count: 3 },
  ] },
  { key: 'eight_player_standard', name: '8 人标准局', playerCount: 8, ruleKey: 'eight_player_standard', sortWeight: 860, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 },
    { roleKey: 'wolf_normal', count: 2 }, { roleKey: 'villager', count: 3 },
  ] },
  { key: 'ten_player_standard', name: '10 人预女猎守', playerCount: 10, ruleKey: 'ten_player_standard', sortWeight: 850, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 }, { roleKey: 'guard', count: 1 },
    { roleKey: 'wolf_normal', count: 3 }, { roleKey: 'villager', count: 3 },
  ] },
  { key: 'eleven_wolf_king', name: '11 人狼王守卫', playerCount: 11, ruleKey: 'eleven_wolf_king', sortWeight: 840, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 }, { roleKey: 'guard', count: 1 },
    { roleKey: 'wolf_normal', count: 3 }, { roleKey: 'wolf_king', count: 1 }, { roleKey: 'villager', count: 3 },
  ] },
  { key: 'fourteen_wolf_beauty_knight', name: '14 人狼美人骑士', playerCount: 14, ruleKey: 'fourteen_wolf_beauty_knight', sortWeight: 830, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 }, { roleKey: 'knight', count: 1 }, { roleKey: 'guard', count: 1 },
    { roleKey: 'wolf_normal', count: 4 }, { roleKey: 'wolf_beauty', count: 1 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'fifteen_butcher_knight_demon_hunter', name: '屠夫骑士猎魔人', playerCount: 15, ruleKey: 'fifteen_butcher_knight_demon_hunter', sortWeight: 820, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 }, { roleKey: 'knight', count: 1 }, { roleKey: 'demon_hunter', count: 1 }, { roleKey: 'guard', count: 1 },
    { roleKey: 'wolf_normal', count: 4 }, { roleKey: 'butcher', count: 1 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'sixteen_player_standard', name: '16 人标准大板', playerCount: 16, ruleKey: 'sixteen_player_standard', sortWeight: 810, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 }, { roleKey: 'guard', count: 1 }, { roleKey: 'idiot', count: 1 }, { roleKey: 'knight', count: 1 },
    { roleKey: 'wolf_normal', count: 5 }, { roleKey: 'wolf_king', count: 1 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'eighteen_player_carnival', name: '18 人狂欢大板', playerCount: 18, ruleKey: 'eighteen_player_carnival', sortWeight: 800, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 }, { roleKey: 'guard', count: 1 }, { roleKey: 'knight', count: 1 }, { roleKey: 'dreamweaver', count: 1 },
    { roleKey: 'wolf_normal', count: 6 }, { roleKey: 'wolf_king', count: 1 }, { roleKey: 'villager', count: 5 },
  ] },
  { key: 'half_blood_twelve', name: '混血儿 12 人局', playerCount: 12, ruleKey: 'half_blood_twelve', sortWeight: 790, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 }, { roleKey: 'guard', count: 1 },
    { roleKey: 'wolf_normal', count: 4 }, { roleKey: 'villager', count: 3 }, { roleKey: 'half_blood', count: 1 },
  ] },
  { key: 'cupid_twelve', name: '丘比特 12 人局', playerCount: 12, ruleKey: 'cupid_twelve', sortWeight: 780, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 }, { roleKey: 'guard', count: 1 },
    { roleKey: 'wolf_normal', count: 3 }, { roleKey: 'wolf_beauty', count: 1 }, { roleKey: 'villager', count: 3 }, { roleKey: 'cupid', count: 1 },
  ] },
  { key: 'six_player_minimal', name: '6 人极简局', playerCount: 6, ruleKey: 'six_player_minimal', sortWeight: 770, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'wolf_normal', count: 2 }, { roleKey: 'villager', count: 3 },
  ] },
  { key: 'nine_player_mech_wolf', name: '9 人机械狼', playerCount: 9, ruleKey: 'nine_player_mech_wolf', sortWeight: 760, roles: [
    { roleKey: 'medium', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 },
    { roleKey: 'wolf_normal', count: 2 }, { roleKey: 'mech_wolf', count: 1 }, { roleKey: 'villager', count: 3 },
  ] },
  { key: 'twelve_miracle_merchant', name: '奇迹商人局', playerCount: 12, ruleKey: 'twelve_miracle_merchant', sortWeight: 750, roles: [
    { roleKey: 'seer', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 }, { roleKey: 'miracle_merchant', count: 1 },
    { roleKey: 'wolf_normal', count: 3 }, { roleKey: 'wolf_king', count: 1 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'twelve_bear_fox', name: '熊与子狐局', playerCount: 12, ruleKey: 'twelve_bear_fox', sortWeight: 740, roles: [
    { roleKey: 'bear', count: 1 }, { roleKey: 'fox_cub', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 },
    { roleKey: 'wolf_normal', count: 3 }, { roleKey: 'wolf_beauty', count: 1 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'twelve_gravekeeper_crow', name: '守墓人乌鸦局', playerCount: 12, ruleKey: 'twelve_gravekeeper_crow', sortWeight: 730, roles: [
    { roleKey: 'gravekeeper', count: 1 }, { roleKey: 'crow', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 },
    { roleKey: 'wolf_normal', count: 3 }, { roleKey: 'wolf_king', count: 1 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'twelve_dancer_white_cat', name: '舞者白猫局', playerCount: 12, ruleKey: 'twelve_dancer_white_cat', sortWeight: 720, roles: [
    { roleKey: 'dancer', count: 1 }, { roleKey: 'white_cat', count: 1 }, { roleKey: 'witch', count: 1 }, { roleKey: 'hunter', count: 1 },
    { roleKey: 'wolf_normal', count: 3 }, { roleKey: 'wolf_king', count: 1 }, { roleKey: 'villager', count: 4 },
  ] },
  { key: 'fifteen_awakened', name: '15 人觉醒局', playerCount: 15, ruleKey: 'fifteen_awakened', sortWeight: 710, roles: [
    { roleKey: 'awakened_seer', count: 1 }, { roleKey: 'awakened_witch', count: 1 }, { roleKey: 'awakened_guard', count: 1 }, { roleKey: 'awakened_knight', count: 1 },
    { roleKey: 'wolf_normal', count: 4 }, { roleKey: 'awakened_wolf_king', count: 1 }, { roleKey: 'villager', count: 6 },
  ] },
]

/** 根据种子构建版型快照（用于启动写入 / 管理端参考） */
export function buildSeedBoardSnapshot(seed: DealerBoardSeed, ruleDocId?: string | null): DealerBoardSnapshot & { ruleDocId?: string | null } {
  const roles: DealerBoardRole[] = seed.roles.map(entry => {
    const def = ROLE_MAP[entry.roleKey]
    if (!def) throw new Error('seed board role missing: ' + entry.roleKey)
    return { ...def, count: Math.max(1, entry.count), isCustom: false }
  })
  return {
    source: 'builtin',
    boardId: seedBoardId(seed.key),
    gameKey: 'werewolf',
    name: seed.name,
    playerCount: seed.playerCount,
    version: 1,
    roles,
    camps: summarizeCamps(roles),
    ...(ruleDocId ? { ruleDocId } : {}),
  }
}

/* ======================== 规则文档种子（14 篇，markdown） ======================== */

const md = (input: string | string[]) => (Array.isArray(input) ? input.join('\n') : input)

export const SEED_RULES: DealerRuleSeed[] = [
  {
    key: 'werewolf_basics',
    title: '狼人杀面杀基础规则',
    category: 'beginner',
    summary: '阵营目标、夜晚与白天流程、投票放逐与屠边/屠城口径，第一次面杀看这篇就够。',
    pinned: true,
    sortWeight: 1000,
    contentMd: md([
      '# 狼人杀面杀基础规则',
      '',
      '狼人杀是一款多人参与的阵营推理游戏。好人阵营通过发言、查验与投票找出狼人；狼人阵营在夜晚袭击好人，并在白天隐藏身份、干扰投票。',
      '',
      '## 一、阵营与胜负',
      '- **狼人阵营**：夜晚共同袭击一名玩家，逐步削减好人数量；常见胜利条件为「屠边」（淘汰全部神职或全部平民）或「屠城」（淘汰全部好人）。',
      '- **好人阵营**：神职使用技能获取信息或保护队友，平民通过发言与投票协助放逐狼人；放逐全部狼人即获胜。',
      '- **其他阵营**：如混血儿、丘比特等，胜利条件以本局版型规则为准，结束时由主持人判定胜利阵营。',
      '',
      '## 二、一局的基本流程',
      '1. 主持人创建牌局，选择版型，玩家点击空位落座。',
      '2. 人齐后主持人派发身份，每位玩家点击「查看身份」查看自己的身份牌。',
      '3. 夜晚阶段：狼人睁眼选择袭击目标，神职依次使用技能。',
      '4. 白天阶段：主持人宣布夜晚结果，玩家依次发言，随后投票放逐。',
      '5. 重复夜晚与白天，直到某一阵营达成胜利条件。',
      '',
      '## 三、面杀礼仪',
      '- 查看身份时请遮挡屏幕，不要向他人展示自己的身份牌。',
      '- 出局玩家不再发言，可参与赛后复盘。',
      '- 游戏结束后由主持人选择胜利阵营，系统自动完成星光加减分与投注结算。',
    ].join('\n')),
  },
  {
    key: 'dealer_player_guide',
    title: '发牌助手玩家指南',
    category: 'beginner',
    summary: '如何输入房号、点击落座、查看身份、投注与查看游戏记录。',
    pinned: false,
    sortWeight: 990,
    contentMd: md([
      '# 发牌助手玩家指南',
      '',
      '欢迎来到拾星趣局发牌助手！本指南帮助你在狼人杀面杀中快速上手。',
      '',
      '## 一、进入房间',
      '1. 打开小程序，在首页「游戏星轨」点击「发牌助手」。',
      '2. 点击「加入牌局」，输入主持人报出的 6 位数字房号，或直接打开主持人分享的卡片。',
      '3. 进入房间后**不会自动落座**，请点击一个带序号的空位完成落座。',
      '',
      '## 二、查看版型与身份',
      '- 房间顶部展示「人数 · 版型名」，点击即可查看本局详细的角色配置。',
      '- 主持人派发身份后，点击底部「查看身份」即可查看自己的身份牌。',
      '- 身份弹窗仅自己可见，查看后请及时收起，不要展示给其他玩家。',
      '',
      '## 三、开局前投注（可选）',
      '- 落座后、发牌前，可以押自己所在阵营获胜，多个星光档位可选。',
      '- 命中后按档位 2 倍返还星光（含本金）；未命中不返还；流局全额退回。',
      '- 派发身份后不可修改或撤回投注。',
      '',
      '## 四、赛后回顾',
      '- 对局结束后可在「游戏记录」查看本局版型、座次身份与自己的加减分。',
      '- 在「投注记录」查看每一笔投注的结果与收益明细。',
    ].join('\n')),
  },
  {
    key: 'dealer_host_guide',
    title: '发牌助手主持人指南',
    category: 'host',
    summary: '创建房间、选择版型、派发身份、流局、选择胜利阵营结算与再来一局全流程。',
    pinned: true,
    sortWeight: 980,
    contentMd: md([
      '# 发牌助手主持人指南',
      '',
      '创建房间的人自动成为主持人（法官）。主持人**不占带序号座位**，也不参与身份分配、投注与加减分。',
      '',
      '## 一、开房与版型',
      '1. 在发牌助手首页点击「创建牌局」，系统自动生成 6 位房号并分配默认版型。',
      '2. 把房号报给现场玩家，或点击房间右上角「分享」发送卡片。',
      '3. 点击底部「版型管理」可选择内置版型，也可以新建本地自定义板子。',
      '4. 更换版型时，如果新版型人数少于已落座玩家占用的最大座位号，需要先请对方换座或退出。',
      '',
      '## 二、派发身份',
      '- 所有带序号座位都坐满后，「派发身份」按钮才可点击。',
      '- 派发后座位、版型与投注锁定，身份随机分配且不可撤销。',
      '- 点击「身份一览」可以查看全桌身份分配，仅供主持人掌握现场情况。',
      '',
      '## 三、流局与结束对局',
      '- **流局**：本局不计胜负、不加减分，全部投注原路退回；身份作废并自动开启下一局准备。',
      '- **结束对局**：选择本局胜利阵营，胜利阵营每人加分、其余阵营每人扣分，已投注玩家同步结算。',
      '- 结算后可以点击「再来一局」保留座位继续，或「解散房间」结束牌局。',
      '',
      '## 四、主持小贴士',
      '- 请先确认大家已落座再派发身份，避免有人误坐。',
      '- 结算前确认胜利阵营，结算完成后不可修改。',
    ].join('\n')),
  },
  {
    key: 'host_script_reference',
    title: '面杀主持流程与话术参考',
    category: 'host',
    summary: '开场、夜间流程、宣布结果的标准流程与常用主持词参考。',
    pinned: false,
    sortWeight: 970,
    contentMd: md([
      '# 面杀主持流程与话术参考',
      '',
      '## 开场',
      '「请大家确认自己在座位坐好，看一眼房号。现在开始发牌，发牌后请不要把屏幕给别人看。」',
      '',
      '## 夜间流程',
      '1. 「天黑请闭眼。」',
      '2. 「狼人请睁眼，确认队友，选择今晚要袭击的玩家。」',
      '3. 「狼人请闭眼。预言家请睁眼，选择你要查验的玩家。」',
      '4. 「女巫请睁眼……守卫请睁眼……」（按本局版型顺序依次进行）',
      '5. 「天亮了，请睁眼。」',
      '',
      '## 白天流程',
      '- 宣布夜晚结果，说明出局玩家（不公布具体身份）。',
      '- 从指定玩家开始依次发言，控制单人发言时长。',
      '- 发言结束后组织投票，得票最多的玩家出局；平票则按本局规则处理。',
      '',
      '## 结算',
      '「本局好人阵营 / 狼人阵营获胜，请主持人点击结束对局并选择胜利阵营。」',
    ].join('\n')),
  },
  {
    key: 'role_quick_reference',
    title: '狼人杀角色能力速查表',
    category: 'role',
    summary: '按神职 / 狼人 / 平民 / 其他分类速查常用角色能力，面杀时快速确认。',
    pinned: false,
    sortWeight: 960,
    contentMd: md([
      '# 狼人杀角色能力速查表',
      '',
      '## 神职',
      '- 预言家：每晚查验一名玩家阵营。',
      '- 女巫：解药与毒药各一瓶。',
      '- 猎人：出局时可开枪带走一名玩家。',
      '- 守卫：每晚守护一名玩家。',
      '- 白痴：被放逐时翻牌免于出局。',
      '- 骑士：白天可决斗一名玩家。',
      '- 摄梦人：每晚摄梦一名玩家。',
      '- 通灵师：每晚查验玩家身份信息。',
      '',
      '## 狼人',
      '- 普通狼人：夜间共同袭击一名玩家。',
      '- 狼王：出局时可开枪带走一名玩家。',
      '- 狼美人：魅惑一名玩家，出局时其殉情。',
      '- 噩梦之影：恐惧一名玩家使其当夜技能失效。',
      '- 机械狼：可学习或复制出局玩家技能。',
      '',
      '## 平民与其他',
      '- 普通村民：无特殊技能，通过发言与投票找出狼人。',
      '- 混血儿：其他阵营，胜利条件跟随榜样阵营。',
      '',
      '> 各角色的具体判定细节以对应版型规则与现场主持人裁定为准。',
    ].join('\n')),
  },
  {
    key: 'divine_roles_guide',
    title: '常用神职角色详解',
    category: 'role',
    summary: '预言家、女巫、猎人、守卫、白痴、骑士、摄梦人、通灵师的能力与注意事项。',
    pinned: false,
    sortWeight: 950,
    contentMd: md([
      '# 常用神职角色详解',
      '',
      '## 预言家',
      '每晚可查验一名玩家的阵营（好人 / 狼人）。预言家需要在白天取得好人信任，带领好人找出狼人。',
      '',
      '## 女巫',
      '拥有解药与毒药各一瓶，每晚最多使用一瓶。首夜是否可以自救、是否允许对同一玩家使用双药，以本局版型规则为准。',
      '',
      '## 猎人',
      '出局时可开枪带走一名玩家。被女巫毒害时通常不可开枪，请主持人按版型规则判定。',
      '',
      '## 守卫',
      '每晚守护一名玩家免受狼人袭击，不可连续两晚守护同一人。同守同救的判定以版型规则为准。',
      '',
      '## 白痴',
      '被投票放逐时翻牌免于出局，之后保留发言权但失去投票权。',
      '',
      '## 骑士',
      '白天发言阶段可决斗一名玩家；对方为狼人则对方立即出局，否则骑士出局，每局限一次。',
      '',
      '## 摄梦人',
      '每晚选择一名玩家摄梦，被摄梦者当夜免疫狼人袭击；摄梦人出局时其摄梦对象一并出局（以版型规则为准）。',
      '',
      '## 通灵师',
      '每晚可查验玩家身份信息，常与女巫、守卫、猎人组成通灵师体系。',
    ].join('\n')),
  },
  {
    key: 'wolf_roles_guide',
    title: '常用狼人角色详解',
    category: 'role',
    summary: '普通狼人、狼王、狼美人、噩梦之影、机械狼的能力与狼队配合思路。',
    pinned: false,
    sortWeight: 940,
    contentMd: md([
      '# 常用狼人角色详解',
      '',
      '## 普通狼人',
      '夜间与狼队友共同睁眼，每夜共同袭击一名玩家；白天隐藏身份，通过发言与投票干扰好人。',
      '',
      '## 狼王',
      '出局时可开枪带走一名玩家，被女巫毒害时通常不可开枪。',
      '',
      '## 狼美人',
      '每晚可魅惑一名玩家，狼美人出局时被魅惑者殉情；不可连续魅惑同一人等限制以版型规则为准。',
      '',
      '## 噩梦之影',
      '每晚恐惧一名玩家，使其当夜技能失效；恐惧到狼人时是否生效以版型规则为准。',
      '',
      '## 机械狼',
      '可按版型规则学习或复制一名出局玩家的技能，是通灵师体系中常见的狼人配置。',
      '',
      '> 狼队配合：优先隐藏核心狼人，利用技能干扰神职查验与保护，夜间统一意见后再行动。',
    ].join('\n')),
  },
  {
    key: 'pre_witch_hunter_guard',
    title: '12 人预女猎守标准版规则',
    category: 'board',
    summary: '12 人经典版型：预言家、女巫、猎人、守卫对阵 4 狼，屠边局。',
    pinned: false,
    sortWeight: 930,
    contentMd: md([
      '# 12 人预女猎守标准版规则',
      '',
      '## 版型配置',
      '好人阵营 8 人：预言家、女巫、猎人、守卫、普通村民 ×4。',
      '狼人阵营 4 人：普通狼人 ×4。',
      '',
      '## 夜晚行动顺序（参考）',
      '1. 狼人共同选择袭击目标。',
      '2. 守卫选择守护目标（不可连续两晚守护同一人）。',
      '3. 女巫选择是否使用解药或毒药。',
      '4. 预言家查验一名玩家阵营。',
      '',
      '## 胜负条件',
      '- 屠边：狼人淘汰全部神职或全部平民即获胜；好人放逐全部狼人即获胜。',
      '- 同守同救、女巫首夜自救等细节由现场主持人按本局约定执行。',
    ].join('\n')),
  },
  {
    key: 'nightmare_dreamweaver',
    title: '13 人噩梦之影摄梦人版型规则',
    category: 'board',
    summary: '13 人进阶版型：噩梦之影 + 摄梦人 + 混血儿，三阵营对抗。',
    pinned: true,
    sortWeight: 920,
    contentMd: md([
      '# 13 人噩梦之影摄梦人版型规则',
      '',
      '## 版型配置',
      '- 狼人阵营 4 人：普通狼人 ×3、噩梦之影。',
      '- 好人阵营 8 人：预言家、女巫、猎人、摄梦人、普通村民 ×4。',
      '- 其他 1 人：混血儿。',
      '',
      '## 角色说明',
      '- **噩梦之影**：每晚恐惧一名玩家，使其当夜技能失效。',
      '- **摄梦人**：每晚摄梦一名玩家使其当夜免疫狼人袭击；摄梦人出局时其摄梦对象一并出局。',
      '- **混血儿**：首夜选择一名玩家作为榜样，胜利条件跟随榜样所在阵营，结束时由主持人判定胜利阵营。',
      '',
      '## 主持提示',
      '- 本局存在三个阵营，结束对局时请选择实际获胜的阵营。',
      '- 混血儿的胜负请结合其榜样阵营与现场规则判定。',
    ].join('\n')),
  },
  {
    key: 'mech_wolf_medium',
    title: '12 人机械狼通灵师版型规则',
    category: 'board',
    summary: '12 人通灵师体系：通灵师、女巫、守卫、猎人对抗 3 普通狼人 + 机械狼。',
    pinned: false,
    sortWeight: 910,
    contentMd: md([
      '# 12 人机械狼通灵师版型规则',
      '',
      '## 版型配置',
      '- 好人阵营 8 人：通灵师、女巫、守卫、猎人、普通村民 ×4。',
      '- 狼人阵营 4 人：普通狼人 ×3、机械狼。',
      '',
      '## 核心玩法',
      '- 机械狼可按版型规则学习或复制一名出局玩家的技能，好人需要辨别真假通灵师。',
      '- 通灵师与女巫、守卫、猎人配合，优先处理机械狼的伪装。',
      '',
      '## 胜负条件',
      '- 屠边：狼人淘汰全部神职或全部平民获胜；好人放逐全部狼人获胜。',
    ].join('\n')),
  },
  {
    key: 'mech_armor',
    title: '12 人机械装甲版型规则',
    category: 'board',
    summary: '12 人机械双狼版型：机械狼 + 装甲狼，考验好人的轮次与技能分配。',
    pinned: false,
    sortWeight: 900,
    contentMd: md([
      '# 12 人机械装甲版型规则',
      '',
      '## 版型配置',
      '- 好人阵营 8 人：通灵师、女巫、猎人、守卫、普通村民 ×4。',
      '- 狼人阵营 4 人：机械狼、装甲狼、普通狼人 ×2。',
      '',
      '## 角色说明',
      '- **机械狼**：可按版型规则学习或复制一名出局玩家技能。',
      '- **装甲狼**：拥有护甲，可抵挡一次伤害（以版型规则为准）。',
      '',
      '## 主持提示',
      '- 装甲狼的护甲判定与技能抵消顺序以现场约定为准。',
    ].join('\n')),
  },
  {
    key: 'crimson_hive',
    title: '12 人猩红蜂舞版型规则',
    category: 'board',
    summary: '12 人对抗版型：蜂之狂猎 + 猩红狼王，节奏紧凑的进阶对局。',
    pinned: false,
    sortWeight: 890,
    contentMd: md([
      '# 12 人猩红蜂舞版型规则',
      '',
      '## 版型配置',
      '- 好人阵营 8 人：预言家、女巫、守卫、蜂之狂猎、普通村民 ×4。',
      '- 狼人阵营 4 人：猩红狼王、普通狼人 ×3。',
      '',
      '## 角色说明',
      '- **蜂之狂猎**：追猎目标，命中狼人时触发额外效果（以版型规则为准）。',
      '- **猩红狼王**：猩红形态狼王，拥有强化出局技能（以版型规则为准）。',
      '',
      '## 主持提示',
      '- 出局技能连锁结算时请逐一确认，避免漏算。',
    ].join('\n')),
  },
  {
    key: 'fifteen_butcher_knight_demon_hunter',
    title: '15 人屠夫骑士猎魔人版型规则',
    category: 'board',
    summary: '15 人大板：预言家、女巫、猎人、骑士、猎魔人、守卫对抗 4 普通狼人 + 屠夫。',
    pinned: false,
    sortWeight: 880,
    contentMd: md([
      '# 15 人屠夫骑士猎魔人版型规则',
      '',
      '## 版型配置',
      '- 好人阵营 10 人：预言家、女巫、猎人、骑士、猎魔人、守卫、普通村民 ×4。',
      '- 狼人阵营 5 人：普通狼人 ×4、屠夫。',
      '',
      '## 角色说明',
      '- **骑士**：白天可决斗一名玩家，对方为狼人则立即出局，否则骑士出局。',
      '- **猎魔人**：每晚可狩猎一名玩家，命中狼人则对方出局（以版型规则为准）。',
      '- **屠夫**：狼人阵营强化角色（以版型规则为准）。',
      '',
      '## 主持提示',
      '- 15 人局发言轮次较长，建议主持人明确每位玩家的发言时限。',
    ].join('\n')),
  },
  {
    key: 'dealer_betting_guide',
    title: '发牌助手星光投注说明',
    category: 'beginner',
    summary: '开局前仅押自己获胜：多档位、2 倍返还、流局退回，以及每日投注上限说明。',
    pinned: false,
    sortWeight: 870,
    contentMd: md([
      '# 发牌助手星光投注说明',
      '',
      '发牌助手在开局前提供星光投注玩法，仅用于站内娱乐，星光值不可充值、提现或交易。',
      '',
      '## 投注规则',
      '- 仅已落座玩家可投注，且**只能押自己获胜**，不能押其他玩家或阵营。',
      '- 必须在主持人派发身份前投注；派发后投注窗口关闭。',
      '- 多个星光档位可选（默认 10 / 30 / 50 / 100 星光）。',
      '- 每轮最多 1 笔有效投注，派发前可修改档位或撤回；撤回后本局不可再次投注。',
      '',
      '## 结算规则',
      '- 本局你所在阵营获胜：按投注档位 **2 倍返还星光**（含本金，净赚 1 倍）。',
      '- 本局你所在阵营失败：投注星光不返还。',
      '- 主持人选择流局：投注星光全额退回。',
      '',
      '## 风控说明',
      '- 单用户每日投注总额上限默认 200 星光，超出后无法继续投注。',
      '- 主持人不能投注，也不参与胜负加减分。',
    ].join('\n')),
  },
  {
    key: 'extra_board_notes',
    title: '常见问题与版型速览',
    category: 'beginner',
    summary: '内置 30 套版型速览、人数与阵营说明，以及面杀常见问题解答。',
    pinned: false,
    sortWeight: 860,
    contentMd: md([
      '# 常见问题与版型速览',
      '',
      '## 内置版型速览',
      '- 6 人：极简入门局。',
      '- 8–10 人：预女猎 / 预女猎守，适合新手与小型聚会。',
      '- 11–13 人：狼王守卫、狼美人骑士、机械狼通灵师、噩梦之影摄梦人等主流面杀配置。',
      '- 14–18 人：大板与狂欢局，适合熟手与较大规模聚会。',
      '',
      '## 常见问题',
      '**Q：进入房间后为什么没有座位？**',
      'A：发牌助手不会自动落座，请点击带序号的空位完成落座。',
      '',
      '**Q：主持人可以坐进带序号的座位吗？**',
      'A：不可以。主持人负责发牌与结算，不参与本局身份与计分。',
      '',
      '**Q：可以修改内置版型吗？**',
      'A：小程序端只能查看与使用内置版型，不能删除或修改；主持人可以新建本地自定义板子，PC 管理员可在后台维护内置版型。',
    ].join('\n')),
  },
]

/** 按规则 key 建表：用于种子绑定版型 */
export const RULE_MAP: Record<string, DealerRuleSeed> = SEED_RULES.reduce(
  (m, r) => {
    m[r.key] = r
    return m
  },
  {} as Record<string, DealerRuleSeed>
)

/** 确定性种子 ID：前缀 + key，超长（>32 字符）时截断并追加 8 位 md5 摘要，保证可复现且入库不超长 */
function seedId(prefix: string, key: string): string {
  const raw = prefix + key
  if (raw.length <= 32) return raw
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { createHash } = require('crypto') as typeof import('crypto')
  const digest = createHash('md5').update(key).digest('hex').slice(0, 8)
  const keep = Math.max(1, 32 - prefix.length - 1 - digest.length)
  return prefix + key.slice(0, keep) + '_' + digest
}

export function seedRoleId(roleKey: string): string {
  return seedId('drr_', roleKey)
}
export function seedBoardId(key: string): string {
  return seedId('drb_', key)
}
export function seedRuleId(key: string): string {
  return seedId('drd_', key)
}

/** 任意可能的阵营中找出「有角色存在的阵营」（结束对局可选胜利阵营） */
export function campsOfBoard(board: unknown): DealerCampSummary[] {
  const roles =
    board && typeof board === 'object' && Array.isArray((board as Record<string, unknown>).roles)
      ? ((board as Record<string, unknown>).roles as Array<Record<string, unknown>>)
      : []
  return summarizeCamps(
    roles.map(r => ({ camp: String(r.camp || 'other'), count: Math.max(1, Math.floor(Number(r.count) || 1)) }))
  )
}
