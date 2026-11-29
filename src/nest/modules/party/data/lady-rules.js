/**
 * 小姐牌服务端规则表（PRD 4.5，纯前端规则引擎、离线可玩）
 * - 基础牌组：52 张（4 花色 × 13 点数），拼 2 张 Joker 扩展为 54 张模式
 * - 2–10 为 v1.0 内置规则；A/K/Q/J 为运营后台补位玩法，此为默认文案
 * - 客户端会优先从这里拉规则，失败回落本地同源版本（同源版本可离线玩）
 * 与前端 data/lady-rules.js 保持同源（同一版本）
 */

/** 规则表：2–10 内置 + A/K/Q/J 补位 */
const LADY_RULES = [
  {
    value: '2', label: '小姐', emoji: '👑', text: '小姐驾到',
    tip: '抽到者成为本局「小姐」：任何人喊「小姐」时需接受本局惩罚',
    category: 'special',
  },
  {
    value: '3', label: '逛三园', emoji: '🌳', text: '星海三园',
    tip: '轮流说「XX园里有XX」，3 秒接不上者判负',
    category: 'quick',
  },
  {
    value: '4', label: '神经病', emoji: '🌀', text: '星星走神',
    tip: '抽到者说「我是一颗走神的星星」并摆手，其他人跟着做，最慢者判负',
    category: 'atmosphere',
  },
  {
    value: '5', label: '照相机', emoji: '📸', text: '定格星光',
    tip: '全员比剪刀手定格 5 秒，最先动者判负',
    category: 'still',
  },
  {
    value: '6', label: '我从来不', emoji: '🙅', text: '星语禁区',
    tip: '抽到者说「我从来不X」，之后轮流接，接不上者判负',
    category: 'talk',
  },
  {
    value: '7', label: '7 的倍数', emoji: '7️⃣', text: '七拍星律',
    tip: '从抽到者开始轮流报数，7 的倍数或含 7 改拍手，错者判负',
    category: 'quick',
  },
  {
    value: '8', label: '厕所卡', emoji: '🚻', text: '银河驿站',
    tip: '本轮抽到者只能用「我要上厕所」发言，说漏嘴判负',
    category: 'limit',
  },
  {
    value: '9', label: '指挥令', emoji: '➡️', text: '星轨指挥',
    tip: '抽到者说「左 / 右 / 左左 / 右右」指挥下一位的视线方向，错者判负',
    category: 'quick',
  },
  {
    value: '10', label: '小星星', emoji: '⭐', text: '我是你的小星星',
    tip: '说「我是X的小星星」并指名接龙，转完一圈，卡壳者判负',
    category: 'talk',
  },
  {
    value: 'A', label: '王牌星愿', emoji: '🌠', text: '王牌星愿',
    tip: '补位玩法：说出一个小星愿，全场为 TA 应援一次',
    category: 'custom', custom: true,
  },
  {
    value: 'K', label: '国王巡夜', emoji: '🤴', text: '国王巡夜',
    tip: '补位玩法：成为本回合国王，点名一人回答一个温柔问题',
    category: 'custom', custom: true,
  },
  {
    value: 'Q', label: '王后加冕', emoji: '👑', text: '王后加冕',
    tip: '补位玩法：指名两人互说一句夸奖，由全场检验诚意',
    category: 'custom', custom: true,
  },
  {
    value: 'J', label: '小丑信使', emoji: '🃏', text: '小丑信使',
    tip: '补位玩法：以小丑舞步把一句土味情话传给右手边的人',
    category: 'custom', custom: true,
  },
]

/** Joker 特殊牌（joker=true 时加入） */
const LADY_JOKERS = [
  {
    key: 'joker_big', value: 'BJ', label: '流星雨', emoji: '☄️', text: '流星雨来了',
    tip: '全场起立数星星，最后坐下者接受本局惩罚',
    category: 'special', isJoker: true,
  },
  {
    key: 'joker_small', value: 'SJ', label: '免罚星', emoji: '🛡️', text: '免罚星护体',
    tip: '持有者本局可免除一次惩罚，用后弃置',
    category: 'shield', isJoker: true,
  },
]

module.exports = { LADY_RULES, LADY_JOKERS }
