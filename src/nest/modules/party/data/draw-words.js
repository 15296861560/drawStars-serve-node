/**
 * 你画我猜服务端词库（PRD 4.4：按主题标签与难度分级）
 * 扩展版：6 主题 × 3 难度 × 12 词 = 216 词
 * 与前端 data/draw-words.js 保持同源（同一版本）
 */

const DRAW_WORDS = {
  生活日常: {
    easy: ['牙刷', '雨伞', '外卖', '口罩', '拖鞋', '钥匙', '闹钟', '纸巾', '水杯', '台灯', '剪刀', '硬币'],
    mid: ['健身环', '快递柜', '手机支架', '闹钟响了', '耳机', '充电宝', '行李箱', '晾衣架', '电饭煲', '空气炸锅', '扫地机器人', '电动牙刷'],
    hard: ['社死现场', '云养猫', '夜宵自由', '电子木鱼', '静音键盘', '懒人沙发', '摸鱼大师', '躺平青年', '外卖红包', '快递拆箱', '深夜emo', '周末治愈'],
  },
  自然星野: {
    easy: ['月亮', '彩虹', '萤火虫', '枫叶', '星星', '云朵', '海浪', '太阳', '雪花', '闪电', '小树', '小花'],
    mid: ['雪人', '流星雨', '潮汐', '极光', '北斗七星', '雨后彩虹', '火山喷发', '地震波', '太阳能板', '天文台', '银河望远镜', '日环食'],
    hard: ['银河旋臂', '月食', '海市蜃楼', '猫头鹰邮差', '黑洞吞噬', '暗物质云', '虫洞入口', '中子星合并', '星座连线', '星尘结晶', '星际灯塔', '宇宙回音'],
  },
  深夜食堂: {
    easy: ['泡面', '烤串', '奶茶', '火锅', '泡面', '汉堡', '薯条', '披萨', '寿司', '咖啡', '蛋糕', '鸡腿'],
    mid: ['关东煮', '糖葫芦', '小龙虾', '汉堡', '麻辣烫', '螺蛳粉', '炒饭', '饺子', '馄饨', '烧烤摊', '便利店', '深夜拉面'],
    hard: ['深夜忏悔锅', '灵魂烤冷面', '返场辣条', '月光吐司', '续命咖啡', '深夜泡面', '治愈关东煮', '回忆炒饭', '解忧烧烤', '勇气小龙虾', '晚安牛奶', '暖心拉面'],
  },
  星夜童话: {
    easy: ['魔法棒', '城堡', '南瓜车', '小飞象', '水晶鞋', '魔杖', '扫帚', '皇冠', '马车', '精灵', '巫师', '独角兽'],
    mid: ['美人鱼', '许愿池', '独角兽', '流星许愿', '魔法药水', '水晶球', '飞天扫帚', '魔法学院', '精灵森林', '许愿蜡烛', '星空地图', '月光宝石'],
    hard: ['星际快递', '银河音乐节', '颠倒星球', '星光发布会', '时空门', '记忆面包', '愿望成真机', '穿越戒指', '梦想飞船', '星星加工厂', '银河游乐园', '月光快递站'],
  },
  经典梗图: {
    easy: ['狗头', '滑稽', '笑哭', '点赞', '加油', '比心', 'OK', '握手', '拜拜', '鼓掌', '思考', '发呆'],
    mid: ['绝绝子', 'yyds', 'emo', '内卷', '躺平', '破防', '蚌埠住', '栓Q', '摆烂', '真香', '打工人', '尾款人'],
    hard: ['小丑竟是我自己', '咱就是说', '一整个爱住', '大无语事件', '谁懂啊', '救命啊', '我真的会谢', '笑死我了', '尊嘟假嘟', '泰裤辣', '蚌埠住了', '绝绝子子'],
  },
  职场打工人: {
    easy: ['电脑', '键盘', '咖啡', '会议', '打卡', '加班', '下班', '老板', '摸鱼', '周报', 'PPT', '微信'],
    mid: ['996', '内卷', '跳槽', '涨薪', '裁员', '摸鱼', '远程办公', '钉钉', 'OKR', 'KPI', '团建', '年会'],
    hard: ['打工是不可能的', '甲方爸爸', '乙方乙方', '需求变更', 'deadline', '周报写不完', '项目延期', '老板画饼', '会议轰炸', '改改改改改', '上线倒计时', 'bug复现'],
  },
}

const DRAW_THEMES = Object.keys(DRAW_WORDS)
const LEVEL_KEYS = ['easy', 'mid', 'hard']

/**
 * 抽一个词
 * @param {Object} opts { themes: string[] 单选或全量, level: 'easy'|'mid'|'hard', exclude: string[] 本场已用 }
 */
function pickDrawWord(opts) {
  const o = opts || {}
  const themes = (o.themes && o.themes.filter((t) => DRAW_WORDS[t])) || DRAW_THEMES
  const level = LEVEL_KEYS.indexOf(o.level) >= 0 ? o.level : LEVEL_KEYS[Math.floor(Math.random() * 3)]
  const theme = themes[Math.floor(Math.random() * themes.length)]
  const pool = (DRAW_WORDS[theme] || {})[level] || []
  const exclude = o.exclude || []
  const fresh = pool.length ? pool.filter((w) => exclude.indexOf(w) === -1) : pool
  const word = (fresh.length ? fresh : pool)[Math.floor(Math.random() * (fresh.length || pool.length || 1))]
  return { word, theme, level }
}

/** 随机难度抽词（演示用） */
function randomDrawWord() {
  return pickDrawWord({ level: LEVEL_KEYS[Math.floor(Math.random() * 3)] })
}

module.exports = { DRAW_WORDS, DRAW_THEMES, pickDrawWord, randomDrawWord }
