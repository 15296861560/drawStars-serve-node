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
  create_time?: number | string
  update_time?: number | string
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
    const row = await this.prisma.client.notice.create({
      data: {
        title: body.title.trim(),
        content: body.content || null,
        type: body.type || 'rich',
        icon: body.icon || null,
        status: body.status || 'published',
        channels: channels.join(','),
        createTime: BigInt(now),
        updateTime: BigInt(now)
      }
    })

    if (
      body.pushNotify !== false &&
      (body.status || 'published') === 'published'
    ) {
      await this.pushAsInAppNotify(row, operatorId, channels)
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
    const row = await this.prisma.client.notice.update({
      where: { id: BigInt(body.id) },
      data
    })
    return { status: true, msg: '更新成功', data: this.toRow(row) }
  }

  async remove(id: number) {
    await this.prisma.client.notice.delete({ where: { id: BigInt(id) } })
    return { status: true, msg: '删除成功', data: true }
  }

  async batchDelete(ids: Array<number | string>) {
    const list = (ids || []).map(Number).filter(Boolean)
    if (!list.length) {
      return { status: false, msg: '未选择数据', data: null }
    }
    await this.prisma.client.notice.deleteMany({
      where: { id: { in: list.map(id => BigInt(id)) } }
    })
    return { status: true, msg: '删除成功', data: true }
  }

  /**
   * 公开公告列表（小程序 / 小游戏 / PC 客户端共用）：
   * 仅返回已发布且 channels 命中请求渠道的公告（channels 含 all 即全渠道可见）。
   * 响应为客户端直用形状：{ list: [{ id, title, summary, content, type, typeLabel, publishedAt }] }
   */
  async publicList(channel?: string) {
    const code = NOTICE_CHANNEL_CODES.includes(String(channel) as never)
      ? String(channel)
      : 'all'
    const rows = await this.prisma.client.notice.findMany({
      where: {
        status: 'published',
        OR: [{ channels: { contains: 'all' } }, { channels: { contains: code } }]
      },
      orderBy: [{ id: 'desc' }, { createTime: 'desc' }],
      take: 50
    })
    return {
      status: true,
      msg: 'ok',
      data: {
        list: rows.map(row => ({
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

  /** 将公告推送给全部用户的站内信（渠道码写入 payload 供渠道侧过滤） */
  private async pushAsInAppNotify(
    row: {
      title: string
      content: string | null
      type: string | null
    },
    operatorId?: string | number,
    channels: string[] = ['all']
  ) {
    try {
      const users = await this.prisma.client.user.findMany({
        where: { deletedAt: null },
        select: { id: true },
        take: 2000
      })
      const payload = JSON.stringify({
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