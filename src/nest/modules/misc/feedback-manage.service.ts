/**
 * 意见反馈管理（PC 管理端读取端）：
 * - list：分页查询小程序/小游戏/PC端提交的反馈（status 过滤，默认 open 在前）
 * - updateStatus：处理状态流转 open → processing → closed
 * 数据源为 mobileFeedback 表（移动端 /api/party/feedback 提交落库，与本模块同库）。
 */
import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'

@Injectable()
export class FeedbackManageService {
  constructor(private readonly db: PrismaService) {}

  async list(query: Record<string, string>): Promise<{
    status: boolean
    msg: string
    data: {
      list: Array<Record<string, unknown>>
      total: number
      page: number
      pageSize: number
    }
  }> {
    const page = Math.max(1, Number(query.page) || 1)
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20))
    const status = query.status && query.status !== 'all' ? query.status : undefined
    const keyword = (query.keyword || '').trim()

    const where: Record<string, unknown> = {}
    if (status) where.status = status
    if (keyword) where.content = { contains: keyword }

    const [rows, total] = await Promise.all([
      this.db.client.mobileFeedback.findMany({
        where,
        orderBy: [{ status: 'asc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize
      }),
      this.db.client.mobileFeedback.count({ where })
    ])

    const STATUS_LABEL: Record<string, string> = {
      open: '待处理',
      processing: '处理中',
      closed: '已关闭'
    }

    return {
      status: true,
      msg: 'ok',
      data: {
        list: rows.map(r => ({
          id: r.id.toString(),
          userId: r.userId != null ? r.userId.toString() : null,
          content: r.content,
          contact: r.contact || '',
          diagnosticsJson: r.diagnosticsJson || '',
          status: r.status || 'open',
          statusLabel: STATUS_LABEL[r.status || 'open'] || r.status || 'open',
          createTime:
            r.createTime != null ? new Date(Number(r.createTime)).toISOString() : ''
        })),
        total,
        page,
        pageSize
      }
    }
  }

  async updateStatus(
    id: number,
    status: string
  ): Promise<{ status: boolean; msg: string; data: unknown }> {
    const allowed = ['open', 'processing', 'closed']
    if (!allowed.includes(status)) {
      return { status: false, msg: '非法状态', data: null }
    }
    const row = await this.db.client.mobileFeedback.findUnique({ where: { id: BigInt(id) } })
    if (!row) return { status: false, msg: '反馈不存在', data: null }
    await this.db.client.mobileFeedback.update({
      where: { id: BigInt(id) },
      data: { status }
    })
    return { status: true, msg: 'ok', data: { id, status } }
  }
}