/**
 * 五子棋机器人落子策略（玩家执黑 1，机器人执白 2）
 * - easy：已有棋子附近随机落子，命中必胜/必防点概率较低
 * - medium：攻防启发式评分，候选前几名中带少量随机
 * - hard：强化攻防权重 + 两层前瞻（落子后评估对手最佳反击）
 */
const SIZE = 15
const WIN_SCORE = 10_000_000

export type BotDifficulty = 'easy' | 'medium' | 'hard'

type Point = { x: number; y: number }

function inBounds(x: number, y: number) {
  return x >= 0 && y >= 0 && x < SIZE && y < SIZE
}

function lineScore(count: number, openEnds: number): number {
  if (count >= 5) return WIN_SCORE
  if (count === 4) return openEnds === 2 ? 500_000 : openEnds === 1 ? 50_000 : 0
  if (count === 3) return openEnds === 2 ? 20_000 : openEnds === 1 ? 2_000 : 0
  if (count === 2) return openEnds === 2 ? 800 : openEnds === 1 ? 100 : 0
  if (count === 1) return openEnds === 2 ? 30 : openEnds === 1 ? 5 : 0
  return 0
}

function dirScore(
  board: number[][],
  x: number,
  y: number,
  dx: number,
  dy: number,
  color: number
): number {
  let count = 1
  let openEnds = 0
  for (const sign of [1, -1]) {
    let nx = x + dx * sign
    let ny = y + dy * sign
    while (inBounds(nx, ny) && board[ny][nx] === color) {
      count++
      nx += dx * sign
      ny += dy * sign
    }
    if (inBounds(nx, ny) && board[ny][nx] === 0) openEnds++
  }
  return lineScore(count, openEnds)
}

/** 在空位 (x,y) 落 color 后的局面评分（只评估经过该点的四条线） */
function scorePoint(board: number[][], x: number, y: number, color: number): number {
  if (!inBounds(x, y) || board[y][x] !== 0) return -1
  board[y][x] = color
  const score =
    dirScore(board, x, y, 1, 0, color) +
    dirScore(board, x, y, 0, 1, color) +
    dirScore(board, x, y, 1, 1, color) +
    dirScore(board, x, y, 1, -1, color)
  board[y][x] = 0
  return score
}

/** 候选点：棋盘为空取天元，否则取已有棋子 2 格范围内的空位 */
function collectCandidates(board: number[][]): Point[] {
  let hasStone = false
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (board[y][x] !== 0) {
        hasStone = true
        break
      }
    }
    if (hasStone) break
  }
  if (!hasStone) return [{ x: 7, y: 7 }]
  const mark = new Set<string>()
  const points: Point[] = []
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (board[y][x] === 0) continue
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx
          const ny = y + dy
          if (!inBounds(nx, ny) || board[ny][nx] !== 0) continue
          const key = nx + ',' + ny
          if (mark.has(key)) continue
          mark.add(key)
          points.push({ x: nx, y: ny })
        }
      }
    }
  }
  return points
}

function bestThreatFor(board: number[][], color: number): number {
  const points = collectCandidates(board)
  let best = 0
  for (const p of points) {
    const s = scorePoint(board, p.x, p.y, color)
    if (s > best) best = s
  }
  return best
}

export function pickBotMove(board: number[][], difficulty: string): Point | null {
  const candidates = collectCandidates(board)
  if (!candidates.length) return null
  const bot = 2
  const human = 1
  const level = (difficulty === 'medium' || difficulty === 'hard' ? difficulty : 'easy') as BotDifficulty

  const winMove = candidates.find(p => scorePoint(board, p.x, p.y, bot) >= WIN_SCORE)
  const blockMove = candidates.find(p => scorePoint(board, p.x, p.y, human) >= WIN_SCORE)

  if (level === 'easy') {
    if (winMove && Math.random() < 0.5) return winMove
    if (blockMove && Math.random() < 0.35) return blockMove
    return candidates[Math.floor(Math.random() * candidates.length)]
  }

  if (winMove) return winMove
  if (blockMove) return blockMove

  const scored = candidates
    .map(p => ({
      ...p,
      attack: scorePoint(board, p.x, p.y, bot),
      defense: scorePoint(board, p.x, p.y, human),
    }))
    .sort((a, b) => b.attack + b.defense - (a.attack + a.defense))

  if (level === 'medium') {
    const pool = scored.slice(0, Math.min(3, scored.length))
    const roll = Math.random()
    const index = roll < 0.7 ? 0 : roll < 0.9 ? Math.min(1, pool.length - 1) : Math.min(2, pool.length - 1)
    return { x: pool[index].x, y: pool[index].y }
  }

  // hard：对候选前几名做一层对手反击评估
  const ranked = scored.slice(0, Math.min(8, scored.length))
  let best: Point = { x: ranked[0].x, y: ranked[0].y }
  let bestValue = -Infinity
  for (const p of ranked) {
    board[p.y][p.x] = bot
    const opponentThreat = bestThreatFor(board, human)
    board[p.y][p.x] = 0
    let value = p.attack * 1.05 + p.defense * 1.0 - opponentThreat * 0.9
    if (p.defense >= WIN_SCORE) value += 6_000_000
    if (opponentThreat >= WIN_SCORE) value -= 8_000_000
    if (value > bestValue) {
      bestValue = value
      best = { x: p.x, y: p.y }
    }
  }
  return best
}
