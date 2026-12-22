import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { serializeBigInt } from '../../../lib/serialize'
import Notify from '../../../public/provider/notify'

/** 公告发送渠道码（PC 端多选提交）：mp=小程序 mg=小游戏 pc=PC端 all=全部渠道 */
export const NOTICE_CHANNEL_CODES = ['mp', 'mg', 'pc', 'all'] as const
export type NoticeChannelCode = (typeof NOTICE_CHANNEL_CODES)[number]

/** 渠道码 → 中文标签（管理端列表展示用） */
export const NOTICE_CHANNEL_LABELS: Record<string, string> = {
  mp: '小程序',
  mg: '小游戏',
  pc: 'PC端',
  all: '全部渠道',
}

/** 公告内容类型 → 中文标签（客户端列表展示用） */
const NOTICE_TYPE_LABELS: Record<string, string> = {
  link: '外链',
  rich: '富文本',
  other: '其他',
}

type NoticeBody = {
  id?: number | string
  title?: string
  content?: string
  type?: string
  icon?: string
  status?: string
  pushNotify?: boolean
  channels?: string | string[]
  targetUserIds?: string | number | Array<string | number>
  create_time?: number | string
  update_time?: number | string
}

/** 指定接收用户 ID 归一化：数组/逗号串/单值 → 去重后的正整数数组 */
function normalizeTargetUserIds(input?: unknown): number[] {
  const raw = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(',')
      : input != null
        ? [input]
        : []
  const ids = raw
    .map(v => Number(String(v ?? '').trim()))
    .filter(n => Number.isInteger(n) && n > 0)
  return Array.from(new Set(ids))
}

/** 解析数据库中的 target_user_ids（JSON 数组串，兼容逗号分隔） */
function parseTargetUserIds(raw?: string | null): number[] {
  const text = String(raw || '').trim()
  if (!text) return []
  try {
    const parsed = JSON.parse(text)
    if (Array.isArray(parsed)) return normalizeTargetUserIds(parsed)
  } catch {
    /* 兼容逗号分隔存量值 */
  }
  return normalizeTargetUserIds(text)
}

/** 渠道码归一化：数组/逗号串 → 去重后的合法码数组；空选兜底全部渠道 */
function normalizeChannels(input?: string | string[]): string[] {
  const raw = Array.isArray(input) ? input : String(input || '').split(',')
  const codes = Array.from(
    new Set(
      raw
        .map((c) => String(c || '').trim())
        .filter((c) => NOTICE_CHANNEL_CODES.includes(c as never))
    )
  )
  return codes.length ? codes : ['all']
}

/** 富文本 → 纯文本摘要（客户端列表/详情不带 HTML 渲染器，取纯文本兜底） */
function stripHtml(html: string | null): string {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

@Injectable()
export class NoticeManageService {
  constructor(private readonly prisma: PrismaService) {}

  private toRow(row: {
    id: bigint
    title: string
    content: string | null
    type: string | null
    icon: string | null
    status: string | null
    channels: string | null
    targetUserIds: string | null
    createTime: bigint | null
    updateTime: bigint | null
  }) {
    return serializeBigInt({
      id: Number(row.id),
      title: row.title,
      content: row.content,
      type: row.type,
      icon: row.icon,
      status: row.status,
      // 渠道码逗号串 → 数组（管理端多选回填 / 列表展示直接用）
      channels: (row.channels || 'all')
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean),
      // 指定接收用户 ID 数组；空数组表示全部用户
      targetUserIds: parseTargetUserIds(row.targetUserIds),
      create_time: row.createTime != null ? Number(row.createTime) : null,
      update_time: row.updateTime != null ? Number(row.updateTime) : null
    })
  }

  async list(params: {
    title?: string
    type?: string
    status?: string
    curPage?: string | number
    pageSize?: string | number
  }) {
    const curPage = Math.max(1, Number(params.curPage) || 1)
    const pageSize = Math.min(100, Math.max(1, Number(params.pageSize) || 10))
    const where: Prisma.NoticeWhereInput = {}

    if (params.title?.trim()) {
      where.title = { contains: params.title.trim() }
    }
    if (params.type) where.type = params.type
    if (params.status) where.status = params.status

    const [total, rows] = await Promise.all([
      this.prisma.client.notice.count({ where }),
      this.prisma.client.notice.findMany({
        where,
        skip: (curPage - 1) * pageSize,
        take: pageSize,
        orderBy: { id: 'desc' }
      })
    ])

    return {
      status: true,
      msg: 'ok',
      data: {
        records: rows.map(r => this.toRow(r)),
        total,
        curPage,
        pageSize
      }
    }
  }

  /**
   * 通知指定用户选择：按关键词（姓名/手机/邮箱/账号别名/ID）分页搜索候选用户
   * - ids 传入时按 id 批量回填，忽略关键词与分页
   * - keyword 为空：按 id 倒序浏览最近用户（分页）
   * - 纯数字：精确命中的 id / 手机号优先，再接模糊匹配结果
   * - 非纯数字：至少 2 个字符才做模糊搜索（避免单字符 LIKE 全表扫描）
   * 返回 { list, page, pageSize, hasMore }
   */
  async searchUsers(
    keyword?: string,
    ids?: string,
    page?: string | number,
    pageSize?: string | number
  ) {
    const select = {
      id: true,
      name: true,
      phone: true,
      email: true,
      accountAlias: true,
      avatar: true
    }
    const idList = String(ids || '')
      .split(',')
      .map(v => Number(v.trim()))
      .filter(n => Number.isInteger(n) && n > 0)
    if (idList.length) {
      const rows = await this.prisma.client.user.findMany({
        where: { deletedAt: null, id: { in: idList.map(id => BigInt(id)) } },
        select,
        orderBy: { id: 'desc' }
      })
      return {
        status: true,
        msg: 'ok',
        data: {
          list: rows.map(u => serializeBigInt({ ...u })),
          page: 1,
          pageSize: rows.length || 20,
          hasMore: false
        }
      }
    }

    const kw = String(keyword || '').trim()
    const curPage = Math.max(1, Number(page) || 1)
    const size = Math.min(50, Math.max(1, Number(pageSize) || 20))
    if (kw && !/^\d+$/.test(kw) && kw.length < 2) {
      return {
        status: true,
        msg: 'ok',
        data: { list: [], page: curPage, pageSize: size, hasMore: false }
      }
    }

    const isNumeric = /^\d+$/.test(kw)
    const numericId =
      isNumeric && kw.length <= 18 ? (() => {
        try {
          return BigInt(kw)
        } catch {
          return null
        }
      })() : null

    // 纯数字关键词：id / 手机号精确命中置顶（仅第 1 页占位，跨页用 exactIds 从模糊结果中剔除防重复）
    let exactRows: Array<{
      id: bigint
      name: string | null
      phone: string | null
      email: string | null
      accountAlias: string | null
      avatar: string | null
    }> = []
    if (isNumeric) {
      const exactOr: Prisma.UserWhereInput[] = [{ phone: kw }]
      if (numericId !== null) exactOr.unshift({ id: numericId })
      exactRows = await this.prisma.client.user.findMany({
        where: { deletedAt: null, OR: exactOr },
        select,
        orderBy: { id: 'desc' },
        take: size
      })
    }
    const exactIds = exactRows.map(r => r.id)

    let fuzzyWhere: Prisma.UserWhereInput
    if (kw) {
      const or: Prisma.UserWhereInput[] = [
        { name: { contains: kw } },
        { phone: { contains: kw } },
        { email: { contains: kw } },
        { accountAlias: { contains: kw } }
      ]
      if (numericId !== null) or.push({ id: numericId })
      fuzzyWhere = {
        deletedAt: null,
        OR: or,
        ...(exactIds.length ? { NOT: { id: { in: exactIds } } } : {})
      }
    } else {
      fuzzyWhere = { deletedAt: null }
    }

    // 虚拟合并：「精确命中 + 模糊/全部结果」，按页偏移切片，额外多取 1 条判断 hasMore
    const offset = (curPage - 1) * size
    const exactPart =
      offset < exactRows.length
        ? exactRows.slice(offset, offset + size)
        : []
    const fuzzyOffset = Math.max(0, offset - exactRows.length)
    const remaining = size - exactPart.length
    const fuzzyRows =
      remaining >= 0
        ? await this.prisma.client.user.findMany({
            where: fuzzyWhere,
            select,
            orderBy: { id: 'desc' },
            skip: fuzzyOffset,
            take: remaining + 1
          })
        : []
    const fuzzyPart = fuzzyRows.slice(0, remaining)
    const hasMore = fuzzyRows.length > fuzzyPart.length
    const list = exactPart.concat(fuzzyPart)

    return {
      status: true,
      msg: 'ok',
      data: {
        list: list.map(u => serializeBigInt({ ...u })),
        page: curPage,
        pageSize: size,
        hasMore
      }
    }
  }

  async detail(id: number) {
    const row = await this.prisma.client.notice.findUnique({
      where: { id: BigInt(id) }
    })
    if (!row) {
      return { status: false, msg: '通知不存在', data: [] }
    }
    return { status: true, msg: 'ok', data: [this.toRow(row)] }
  }

  async create(body: NoticeBody, operatorId?: string | number) {
    if (!body.title?.trim()) {
      return { status: false, msg: '标题不能为空', data: null }
    }
    const now = Date.now()
    const channels = normalizeChannels(body.channels)
    const targetUserIds = normalizeTargetUserIds(body.targetUserIds)
    const row = await this.prisma.client.notice.create({
      data: {
        title: body.title.trim(),
        content: body.content || null,
        type: body.type || 'rich',
        icon: body.icon || null,
        status: body.status || 'published',
        channels: channels.join(','),
        // 空数组 → null，表示发送给全部用户
        targetUserIds: targetUserIds.length
          ? JSON.stringify(targetUserIds)
          : null,
        createTime: BigInt(now),
        updateTime: BigInt(now)
      }
    })

    if (
      body.pushNotify !== false &&
      (body.status || 'published') === 'published'
    ) {
      await this.pushAsInAppNotify(row, operatorId, channels, targetUserIds)
    }

    return { status: true, msg: '创建成功', data: this.toRow(row) }
  }

  async update(body: NoticeBody) {
    if (!body.id) {
      return { status: false, msg: '缺少通知 id', data: null }
    }
    const data: Prisma.NoticeUpdateInput = { updateTime: BigInt(Date.now()) }
    if (body.title !== undefined) data.title = body.title
    if (body.content !== undefined) data.content = body.content || null
    if (body.type !== undefined) data.type = body.type || null
    if (body.icon !== undefined) data.icon = body.icon || null
    if (body.status !== undefined) data.status = body.status || null
    if (body.channels !== undefined) {
      data.channels = normalizeChannels(body.channels).join(',')
    }
    if (body.targetUserIds !== undefined) {
      const targetUserIds = normalizeTargetUserIds(body.targetUserIds)
      data.targetUserIds = targetUserIds.length
        ? JSON.stringify(targetUserIds)
        : null
    }
    const row = await this.prisma.client.notice.update({
      where: { id: BigInt(body.id) },
      data
    })
    return { status: true, msg: '更新成功', data: this.toRow(row) }
  }

  async remove(id: number) {
    const row = await this.prisma.client.notice.findUnique({
      where: { id: BigInt(id) },
      select: { id: true, title: true, content: true, type: true }
    })
    await this.prisma.client.notice.delete({ where: { id: BigInt(id) } })
    if (row) {
      // 同步清理已推送到站内信的通知，避免删除后仍可见
      await Notify.deleteNoticeNotify([
        {
          id: Number(row.id),
          title: row.title,
          content: row.content,
          type: row.type
        }
      ]).catch((error: unknown) => {
        console.error('[notice] 清理站内信失败', error)
      })
    }
    return { status: true, msg: '删除成功', data: true }
  }

  async batchDelete(ids: Array<number | string>) {
    const list = (ids || []).map(Number).filter(Boolean)
    if (!list.length) {
      return { status: false, msg: '未选择数据', data: null }
    }
    const rows = await this.prisma.client.notice.findMany({
      where: { id: { in: list.map(id => BigInt(id)) } },
      select: { id: true, title: true, content: true, type: true }
    })
    await this.prisma.client.notice.deleteMany({
      where: { id: { in: list.map(id => BigInt(id)) } }
    })
    if (rows.length) {
      // 同步清理已推送到站内信的通知，避免删除后仍可见
      await Notify.deleteNoticeNotify(
        rows.map(row => ({
          id: Number(row.id),
          title: row.title,
          content: row.content,
          type: row.type
        }))
      ).catch((error: unknown) => {
        console.error('[notice] 清理站内信失败', error)
      })
    }
    return { status: true, msg: '删除成功', data: true }
  }

  /**
   * 公开公告列表（小程序 / 小游戏 / PC 客户端共用）：
   * 仅返回已发布且 channels 命中请求渠道的公告（channels 含 all 即全渠道可见）。
   * 响应为客户端直用形状：{ list: [{ id, title, summary, content, type, typeLabel, publishedAt }] }
   */
  async publicList(channel?: string, userId?: number | string | null) {
    const code = NOTICE_CHANNEL_CODES.includes(String(channel) as never)
      ? String(channel)
      : 'all'
    const uid = Number(userId) || 0
    const rows = await this.prisma.client.notice.findMany({
      where: {
        status: 'published',
        OR: [{ channels: { contains: 'all' } }, { channels: { contains: code } }]
      },
      orderBy: [{ id: 'desc' }, { createTime: 'desc' }],
      take: 100
    })
    // 指定用户通知仅对目标用户可见；未指定用户的通知对所有人可见
    const visibleRows = rows
      .filter(row => {
        const targets = parseTargetUserIds(row.targetUserIds)
        return !targets.length || (uid > 0 && targets.includes(uid))
      })
      .slice(0, 50)
    return {
      status: true,
      msg: 'ok',
      data: {
        list: visibleRows.map(row => ({
          id: Number(row.id),
          title: row.title,
          // 纯文本兜底：客户端无富文本渲染器，摘要 + 详情同源
          summary: stripHtml(row.content).slice(0, 60),
          content: stripHtml(row.content),
          type: row.type || 'rich',
          typeLabel: NOTICE_TYPE_LABELS[row.type || 'rich'] || '公告',
          publishedAt: row.createTime != null ? Number(row.createTime) : 0
        }))
      }
    }
  }

  /**
   * 将公告推送给站内信：
   * - targetUserIds 非空：仅推送给指定用户（过滤掉已删除/不存在账号）
   * - targetUserIds 为空：推送给全部用户
   * 渠道码写入 payload 供渠道侧过滤
   */
  private async pushAsInAppNotify(
    row: {
      id: bigint
      title: string
      content: string | null
      type: string | null
    },
    operatorId?: string | number,
    channels: string[] = ['all'],
    targetUserIds: number[] = []
  ) {
    try {
      const users = await this.prisma.client.user.findMany({
        where: targetUserIds.length
          ? { id: { in: targetUserIds.map(id => BigInt(id)) }, deletedAt: null }
          : { deletedAt: null },
        select: { id: true },
        take: targetUserIds.length ? undefined : 2000
      })
      if (!users.length) return
      const payload = JSON.stringify({
        // 关联公告 id，删除公告时据此清理对应站内信
        noticeId: Number(row.id),
        title: row.title,
        // 保留完整富文本，供站内信详情渲染
        content: row.content || row.title,
        noticeType: row.type,
        channels: channels
      })
      await Notify.sendNotifyToUsers({
        sendId: operatorId || 0,
        receiveIds: users.map(u => Number(u.id)),
        notifyType: 'notice',
        notifyMsg: payload
      })
    } catch {
      /* ignore push failures so notice create still succeeds */
    }
  }
}