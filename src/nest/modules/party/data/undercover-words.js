/**
 * 派对卧底服务端词库（PRD 4.4：相近词语义迷惑，服务端下发防作弊）
 * 每对 = { civ: 平民词, spy: 卧底词 }，两词语义相近但不同；
 * 分 6 主题 × 3 难度（easy/mid/hard），共 48 对，可按需扩展。
 * 文案合规：不含 PRD 7.3 禁用词（棋牌/下注/筹码/充值/提现 等）。
 */

const UNDERCOVER_WORDS = {
  生活日常: {
    easy: [
      { civ: '牙膏', spy: '牙刷' },
      { civ: '毛巾', spy: '浴巾' },
      { civ: '雨伞', spy: '雨衣' },
    ],
    mid: [
      { civ: '眼镜', spy: '墨镜' },
      { civ: '沙发', spy: '床' },
      { civ: '电视', spy: '投影' },
    ],
    hard: [
      { civ: '空调', spy: '风扇' },
      { civ: '冰箱', spy: '冰柜' },
    ],
  },
  美食饮品: {
    easy: [
      { civ: '包子', spy: '饺子' },
      { civ: '月饼', spy: '粽子' },
      { civ: '奶茶', spy: '咖啡' },
    ],
    mid: [
      { civ: '火锅', spy: '麻辣烫' },
      { civ: '烧烤', spy: '炸串' },
      { civ: '汉堡', spy: '三明治' },
    ],
    hard: [
      { civ: '螺蛳粉', spy: '酸辣粉' },
      { civ: '关东煮', spy: '串串香' },
    ],
  },
  出行交通: {
    easy: [
      { civ: '高铁', spy: '飞机' },
      { civ: '公交', spy: '地铁' },
      { civ: '自行车', spy: '电动车' },
    ],
    mid: [
      { civ: '出租车', spy: '网约车' },
      { civ: '轮船', spy: '帆船' },
      { civ: '摩托车', spy: '电瓶车' },
    ],
    hard: [
      { civ: '热气球', spy: '滑翔伞' },
      { civ: '直升机', spy: '无人机' },
    ],
  },
  数码社交: {
    easy: [
      { civ: '手机', spy: '平板' },
      { civ: '微信', spy: 'QQ' },
      { civ: '耳机', spy: '音箱' },
    ],
    mid: [
      { civ: '微博', spy: '小红书' },
      { civ: '淘宝', spy: '拼多多' },
      { civ: '相机', spy: '摄影机' },
    ],
    hard: [
      { civ: '抖音', spy: '快手' },
      { civ: '智能手表', spy: '手环' },
    ],
  },
  美妆穿搭: {
    easy: [
      { civ: '口红', spy: '腮红' },
      { civ: '皮鞋', spy: '运动鞋' },
      { civ: '衬衫', spy: 'T恤' },
    ],
    mid: [
      { civ: '背包', spy: '手提包' },
      { civ: '面霜', spy: '乳液' },
      { civ: '香水', spy: '香薰' },
    ],
    hard: [
      { civ: '连衣裙', spy: '半身裙' },
      { civ: '高跟鞋', spy: '松糕鞋' },
    ],
  },
  自然户外: {
    easy: [
      { civ: '月亮', spy: '星星' },
      { civ: '大海', spy: '湖泊' },
      { civ: '森林', spy: '草原' },
    ],
    mid: [
      { civ: '露营', spy: '野餐' },
      { civ: '滑雪', spy: '滑冰' },
      { civ: '爬山', spy: '徒步' },
    ],
    hard: [
      { civ: '潜水', spy: '冲浪' },
      { civ: '极光', spy: '彩虹' },
    ],
  },
}

const UNDERCOVER_THEMES = Object.keys(UNDERCOVER_WORDS)
const LEVEL_KEYS = ['easy', 'mid', 'hard']

/** 把某主题某难度的词对池展平为 {civ, spy, theme, level} 列表 */
function flattenPool(themes) {
  const list = []
  for (const theme of themes) {
    const bucket = UNDERCOVER_WORDS[theme] || {}
    for (const level of LEVEL_KEYS) {
      const pairs = bucket[level] || []
      for (const pair of pairs) {
        list.push({ civ: pair.civ, spy: pair.spy, theme, level })
      }
    }
  }
  return list
}

/**
 * 抽一对卧底词
 * @param {Object} opts { themes: string[] 可选, level: 'easy'|'mid'|'hard' 可选, exclude: string[] 本场已用过的平民词 }
 * @returns {{ civ: string, spy: string, theme: string, level: string }}
 */
function pickUndercoverPair(opts) {
  const o = opts || {}
  const themes = (o.themes && o.themes.filter((t) => UNDERCOVER_WORDS[t])) || UNDERCOVER_THEMES
  const level = LEVEL_KEYS.indexOf(o.level) >= 0 ? o.level : null
  const exclude = o.exclude || []

  // 先按难度过滤池；难度未指定则全池随机
  let pool = flattenPool(themes)
  if (level) pool = pool.filter((p) => p.level === level)
  if (!pool.length) pool = flattenPool(themes) // 指定难度无词时回退全池

  const fresh = pool.length ? pool.filter((p) => exclude.indexOf(p.civ) === -1) : pool
  const finalPool = fresh.length ? fresh : pool
  const pick = finalPool[Math.floor(Math.random() * finalPool.length)]
  return { civ: pick.civ, spy: pick.spy, theme: pick.theme, level: pick.level }
}

/** 词对总数（自检用） */
function countUndercoverPairs() {
  return flattenPool(UNDERCOVER_THEMES).length
}

module.exports = {
  UNDERCOVER_WORDS,
  UNDERCOVER_THEMES,
  UNDERCOVER_LEVELS: LEVEL_KEYS,
  pickUndercoverPair,
  countUndercoverPairs,
}
