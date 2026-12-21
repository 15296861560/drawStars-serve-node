import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../../prisma/prisma.service'
import { RbacService } from '../../rbac/rbac.service'
import type { AiSkill, AiSkillTool } from './ai-skill.types'

/** 菜单管理权限码（与 MenuController / 前端 menuManage 页面保持一致） */
export const MENU_PERM = {
  list: ['system:menu:list', 'system:role:bind', 'system:role:list'],
  create: ['system:menu:create'],
  update: ['system:menu:update'],
  delete: ['system:menu:delete']
} as const

const TYPE_LABEL: Record<number, string> = { 1: '目录', 2: '菜单', 3: '按钮' }

type MenuRow = {
  id: bigint
  parentId: bigint
  name: string
  type: number
  path: string | null
  component: string | null
  permission: string | null
  icon: string | null
  client: string | null
  moduleCode: string | null
  isTab: number | null
  sort: number
  visible: number
  status: number
}

/** 允许的菜单字段（LLM 传参 → RbacService.createMenu/updateMenu） */
interface MenuPayload {
  parentId?: number
  name?: string
  type?: number
  path?: string
  component?: string
  permission?: string
  icon?: string
  client?: string
  moduleCode?: string
  isTab?: number
  sort?: number
  visible?: number
  status?: number
}

type CreateMenuPayload = MenuPayload & { name: string; type: number }

function asString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value).trim()
  }
  return undefined
}

function asInt(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const num = Number(value)
  return Number.isInteger(num) ? num : undefined
}

/** 兼容 0/1、true/false、是/否 */
function asFlag(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value === 'boolean') return value ? 1 : 0
  if (value === '是' || value === 'true') return 1
  if (value === '否' || value === 'false') return 0
  const num = Number(value)
  if (num === 0 || num === 1) return num
  throw new Error(`${field} 仅支持 0/1（true/false）`)
}

/** 兼容 1/2/3 及 目录/菜单/按钮 */
function asMenuType(value: unknown, field = 'type'): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value === 'string') {
    const key = value.trim().toLowerCase()
    const alias: Record<string, number> = {
      目录: 1,
      菜单: 2,
      按钮: 3,
      directory: 1,
      menu: 2,
      button: 3
    }
    if (alias[key] !== undefined) return alias[key]
  }
  const num = Number(value)
  if (num === 1 || num === 2 || num === 3) return num
  throw new Error(`${field} 仅支持 1 目录 / 2 菜单 / 3 按钮`)
}

function toMenuView(row: MenuRow, parentName?: string) {
  return {
    id: Number(row.id),
    parentId: Number(row.parentId),
    parentName: parentName ?? '',
    name: row.name,
    type: row.type,
    typeLabel: TYPE_LABEL[row.type] ?? String(row.type),
    path: row.path,
    component: row.component,
    permission: row.permission,
    icon: row.icon,
    client: row.client ?? 'pc',
    moduleCode: row.moduleCode,
    isTab: row.isTab ?? 0,
    sort: row.sort,
    visible: row.visible,
    status: row.status
  }
}

/**
 * 菜单配置技能：把「菜单配置」页面的能力沉淀为 AI 助手可调用的工具。
 * 权限与 MenuController 对齐：list / create / update / delete 分别校验对应权限码。
 */
@Injectable()
export class MenuConfigSkill {
  readonly skill: AiSkill

  constructor(
    private readonly prisma: PrismaService,
    private readonly rbac: RbacService
  ) {
    this.skill = this.buildSkill()
  }

  private buildSkill(): AiSkill {
    const tools: AiSkillTool[] = [
      {
        name: 'list_menus',
        label: '查询菜单列表',
        description:
          '查询后台 RBAC 菜单列表（目录/菜单/按钮），支持按关键词、类型、状态、可见性、父级过滤。修改前先用它确认菜单 id 与当前值。',
        permissions: [...MENU_PERM.list],
        parameters: {
          type: 'object',
          properties: {
            keyword: {
              type: 'string',
              description: '按名称/路径/权限码/组件模糊搜索'
            },
            type: {
              type: 'integer',
              enum: [1, 2, 3],
              description: '1 目录 / 2 菜单 / 3 按钮'
            },
            status: {
              type: 'integer',
              enum: [0, 1],
              description: '1 启用 / 0 停用'
            },
            visible: {
              type: 'integer',
              enum: [0, 1],
              description: '1 显示 / 0 隐藏'
            },
            parentId: {
              type: 'integer',
              description: '父级菜单 id，0 表示顶级'
            }
          }
        },
        execute: args => this.listMenus(args)
      },
      {
        name: 'create_menu',
        label: '新增菜单',
        description:
          '新增目录/菜单/按钮。type 必填（1 目录 / 2 菜单 / 3 按钮），name 必填；可指定 parentId、path、component、permission、icon、client、moduleCode、isTab、sort、visible、status。',
        permissions: [...MENU_PERM.create],
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '菜单名称' },
            type: {
              type: 'integer',
              enum: [1, 2, 3],
              description: '1 目录 / 2 菜单 / 3 按钮'
            },
            parentId: { type: 'integer', description: '父级菜单 id，0 为顶级' },
            path: { type: 'string', description: '路由路径，如 /home/xxx' },
            component: { type: 'string', description: '前端组件路径（可选）' },
            permission: {
              type: 'string',
              description: '权限码，如 system:user:create'
            },
            icon: { type: 'string', description: '图标名' },
            client: {
              type: 'string',
              enum: ['pc', 'mobile', 'all'],
              description: '适用端，默认 pc'
            },
            moduleCode: { type: 'string', description: '移动端模块编码' },
            isTab: { type: 'integer', enum: [0, 1], description: '是否页签' },
            sort: { type: 'integer', description: '排序值，越小越靠前' },
            visible: {
              type: 'integer',
              enum: [0, 1],
              description: '1 显示 / 0 隐藏'
            },
            status: {
              type: 'integer',
              enum: [0, 1],
              description: '1 启用 / 0 停用'
            }
          },
          required: ['name', 'type']
        },
        execute: args => this.createMenu(args)
      },
      {
        name: 'update_menu',
        label: '修改菜单',
        description:
          '修改已有菜单的任意字段（id 必填）：改名、改路径/组件/权限码/图标、调整父级 parentId、排序 sort、可见性 visible、状态 status 等。',
        permissions: [...MENU_PERM.update],
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'integer', description: '要修改的菜单 id' },
            parentId: { type: 'integer', description: '新的父级菜单 id' },
            name: { type: 'string', description: '新的菜单名称' },
            type: {
              type: 'integer',
              enum: [1, 2, 3],
              description: '1 目录 / 2 菜单 / 3 按钮'
            },
            path: { type: 'string', description: '路由路径' },
            component: { type: 'string', description: '前端组件路径' },
            permission: { type: 'string', description: '权限码' },
            icon: { type: 'string', description: '图标名' },
            client: {
              type: 'string',
              enum: ['pc', 'mobile', 'all'],
              description: '适用端'
            },
            moduleCode: { type: 'string', description: '移动端模块编码' },
            isTab: { type: 'integer', enum: [0, 1], description: '是否页签' },
            sort: { type: 'integer', description: '排序值，越小越靠前' },
            visible: {
              type: 'integer',
              enum: [0, 1],
              description: '1 显示 / 0 隐藏'
            },
            status: {
              type: 'integer',
              enum: [0, 1],
              description: '1 启用 / 0 停用'
            }
          },
          required: ['id']
        },
        execute: args => this.updateMenu(args)
      },
      {
        name: 'move_menu',
        label: '移动菜单',
        description:
          '调整菜单顺序或层级：把菜单 id 移动到目标菜单 targetId 的 before（前面）/ after（后面）/ inside（内部作为子级），同父级下自动重排 sort。',
        permissions: [...MENU_PERM.update],
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'integer', description: '要移动的菜单 id' },
            targetId: { type: 'integer', description: '目标菜单 id' },
            position: {
              type: 'string',
              enum: ['before', 'after', 'inside'],
              description: 'before 前面 / after 后面 / inside 作为子级'
            }
          },
          required: ['id', 'targetId', 'position']
        },
        execute: args => this.moveMenu(args)
      },
      {
        name: 'delete_menu',
        label: '删除菜单',
        description:
          '删除指定 id 的菜单；若存在子菜单会被拒绝（需先处理子菜单）。删除不可恢复，调用前先确认 id。',
        permissions: [...MENU_PERM.delete],
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'integer', description: '要删除的菜单 id' }
          },
          required: ['id']
        },
        execute: args => this.deleteMenu(args)
      }
    ]

    return {
      id: 'menu-config',
      name: '菜单配置',
      description:
        '查询、新增、修改、移动、删除后台 RBAC 菜单（目录/菜单/按钮）',
      intentRe: /菜单|子菜单|菜单栏|侧边栏|权限码|目录结构|菜单配置|菜单管理/,
      promptHint: [
        '【技能：菜单配置（menu-config）】',
        '当用户要求查看、新增、修改、移动/排序、隐藏/显示、停用/启用、改名或删除后台菜单（目录/菜单/按钮）时，使用提供的菜单工具完成操作。',
        '- 修改/删除前必须先调用 list_menus 确认菜单 id、父级与当前值，禁止猜测 id。',
        '- 用户说「隐藏/显示」对应 visible=0/1；「停用/启用」对应 status=0/1；「挪到某菜单前面/后面/下面」使用 move_menu。',
        '- 字段约定：type 1=目录 2=菜单 3=按钮；client 为 pc/mobile/all；sort 越小越靠前。',
        '- 操作完成后用简洁中文列出变更的菜单（id、名称、变更内容），不要编造未执行的变更；工具返回错误时如实说明原因。'
      ].join('\n'),
      tools
    }
  }

  private async loadRows(): Promise<MenuRow[]> {
    return this.prisma.client.sysMenu.findMany({
      orderBy: [{ sort: 'asc' }, { id: 'asc' }]
    })
  }

  private async listMenus(args: Record<string, unknown>) {
    const rows = await this.loadRows()
    const nameById = new Map(rows.map(r => [Number(r.id), r.name]))
    const keyword = (asString(args.keyword) || '').toLowerCase()
    const type = asMenuType(args.type)
    const status = asFlag(args.status, 'status')
    const visible = asFlag(args.visible, 'visible')
    const parentId = asInt(args.parentId)

    const matched = rows.filter(row => {
      if (keyword) {
        const hay = [
          row.name,
          row.path,
          row.permission,
          row.component,
          row.moduleCode
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        if (!hay.includes(keyword)) return false
      }
      if (type !== undefined && row.type !== type) return false
      if (status !== undefined && row.status !== status) return false
      if (visible !== undefined && row.visible !== visible) return false
      if (parentId !== undefined && Number(row.parentId) !== parentId) {
        return false
      }
      return true
    })

    const items = matched
      .slice(0, 300)
      .map(row => toMenuView(row, nameById.get(Number(row.parentId)) || ''))

    return { total: rows.length, matched: items.length, items }
  }

  private validateParent(
    rows: MenuRow[],
    parentId: number,
    selfId?: number
  ): MenuRow | null {
    if (parentId === 0) return null
    if (selfId !== undefined && parentId === selfId) {
      throw new Error('父级不能是菜单自身')
    }
    const parent = rows.find(r => Number(r.id) === parentId)
    if (!parent) throw new Error(`父级菜单 ${parentId} 不存在`)
    if (parent.type === 3) throw new Error('按钮类型菜单不能作为父级')
    if (selfId !== undefined) {
      const descendants = this.collectDescendantIds(rows, selfId)
      if (descendants.has(parentId)) {
        throw new Error('不能把菜单移动到自己的子菜单下')
      }
    }
    return parent
  }

  private collectDescendantIds(rows: MenuRow[], rootId: number): Set<number> {
    const childrenMap = new Map<number, number[]>()
    for (const row of rows) {
      const pid = Number(row.parentId)
      const list = childrenMap.get(pid) || []
      list.push(Number(row.id))
      childrenMap.set(pid, list)
    }
    const result = new Set<number>()
    const stack = [rootId]
    while (stack.length) {
      const current = stack.pop() as number
      for (const child of childrenMap.get(current) || []) {
        if (!result.has(child)) {
          result.add(child)
          stack.push(child)
        }
      }
    }
    return result
  }

  private parseCreatePayload(args: Record<string, unknown>): CreateMenuPayload {
    const name = asString(args.name)
    if (!name) throw new Error('name 不能为空')
    const type = asMenuType(args.type)
    if (type === undefined) throw new Error('type 不能为空')

    const payload: CreateMenuPayload = { name, type }
    const parentId = asInt(args.parentId)
    if (parentId !== undefined) {
      if (parentId < 0) throw new Error('parentId 不能为负数')
      payload.parentId = parentId
    }
    const path = asString(args.path)
    if (path !== undefined) payload.path = path
    const component = asString(args.component)
    if (component !== undefined) payload.component = component
    const permission = asString(args.permission)
    if (permission !== undefined) payload.permission = permission
    const icon = asString(args.icon)
    if (icon !== undefined) payload.icon = icon
    const client = asString(args.client)
    if (client !== undefined) payload.client = client
    const moduleCode = asString(args.moduleCode)
    if (moduleCode !== undefined) payload.moduleCode = moduleCode
    const isTab = asFlag(args.isTab, 'isTab')
    if (isTab !== undefined) payload.isTab = isTab
    const sort = asInt(args.sort)
    if (sort !== undefined) payload.sort = sort
    const visible = asFlag(args.visible, 'visible')
    if (visible !== undefined) payload.visible = visible
    const status = asFlag(args.status, 'status')
    if (status !== undefined) payload.status = status
    return payload
  }

  private async createMenu(args: Record<string, unknown>) {
    const payload = this.parseCreatePayload(args)
    const rows = await this.loadRows()
    this.validateParent(rows, payload.parentId ?? 0)

    const res = await this.rbac.createMenu(payload)
    if (!res.status) throw new Error(res.msg || '创建菜单失败')
    return { menu: res.data }
  }

  private parseUpdatePayload(args: Record<string, unknown>): MenuPayload {
    const payload: MenuPayload = {}
    const parentId = asInt(args.parentId)
    if (parentId !== undefined) {
      if (parentId < 0) throw new Error('parentId 不能为负数')
      payload.parentId = parentId
    }
    const name = asString(args.name)
    if (name !== undefined) {
      if (!name) throw new Error('name 不能为空')
      payload.name = name
    }
    const type = asMenuType(args.type)
    if (type !== undefined) payload.type = type
    const path = asString(args.path)
    if (path !== undefined) payload.path = path
    const component = asString(args.component)
    if (component !== undefined) payload.component = component
    const permission = asString(args.permission)
    if (permission !== undefined) payload.permission = permission
    const icon = asString(args.icon)
    if (icon !== undefined) payload.icon = icon
    const client = asString(args.client)
    if (client !== undefined) payload.client = client
    const moduleCode = asString(args.moduleCode)
    if (moduleCode !== undefined) payload.moduleCode = moduleCode
    const isTab = asFlag(args.isTab, 'isTab')
    if (isTab !== undefined) payload.isTab = isTab
    const sort = asInt(args.sort)
    if (sort !== undefined) payload.sort = sort
    const visible = asFlag(args.visible, 'visible')
    if (visible !== undefined) payload.visible = visible
    const status = asFlag(args.status, 'status')
    if (status !== undefined) payload.status = status
    return payload
  }

  private async updateMenu(args: Record<string, unknown>) {
    const id = asInt(args.id)
    if (id === undefined || id <= 0) throw new Error('缺少有效的菜单 id')
    const payload = this.parseUpdatePayload(args)
    if (!Object.keys(payload).length) throw new Error('没有需要更新的字段')

    const rows = await this.loadRows()
    const row = rows.find(r => Number(r.id) === id)
    if (!row) throw new Error(`菜单 ${id} 不存在`)
    if (payload.parentId !== undefined) {
      this.validateParent(rows, payload.parentId, id)
    }

    const res = await this.rbac.updateMenu({ id, ...payload })
    if (!res.status) throw new Error(res.msg || '更新菜单失败')
    return { menu: res.data }
  }

  private async moveMenu(args: Record<string, unknown>) {
    const id = asInt(args.id)
    const targetId = asInt(args.targetId)
    if (id === undefined || id <= 0) throw new Error('缺少有效的菜单 id')
    if (targetId === undefined || targetId <= 0) {
      throw new Error('缺少有效的目标菜单 targetId')
    }
    const position = asString(args.position) || 'after'
    if (!['before', 'after', 'inside'].includes(position)) {
      throw new Error('position 仅支持 before / after / inside')
    }
    if (id === targetId) throw new Error('不能移动到自身')

    const rows = await this.loadRows()
    const menu = rows.find(r => Number(r.id) === id)
    const target = rows.find(r => Number(r.id) === targetId)
    if (!menu) throw new Error(`菜单 ${id} 不存在`)
    if (!target) throw new Error(`目标菜单 ${targetId} 不存在`)

    const descendants = this.collectDescendantIds(rows, id)
    let newParentId: number
    let orderedSiblingIds: number[]

    if (position === 'inside') {
      if (target.type === 3) throw new Error('按钮类型菜单不能作为父级')
      if (descendants.has(targetId)) {
        throw new Error('不能把菜单移动到自己的子菜单下')
      }
      newParentId = targetId
      const siblings = rows.filter(
        r => Number(r.parentId) === targetId && Number(r.id) !== id
      )
      orderedSiblingIds = [...siblings.map(r => Number(r.id)), id]
    } else {
      newParentId = Number(target.parentId)
      if (newParentId === id || descendants.has(newParentId)) {
        throw new Error('不能把菜单移动到自己的子菜单下')
      }
      const siblings = rows.filter(
        r => Number(r.parentId) === newParentId && Number(r.id) !== id
      )
      const targetIndex = siblings.findIndex(r => Number(r.id) === targetId)
      const insertAt = position === 'before' ? targetIndex : targetIndex + 1
      orderedSiblingIds = siblings.map(r => Number(r.id))
      orderedSiblingIds.splice(insertAt, 0, id)
    }

    const sortById = new Map<number, number>()
    orderedSiblingIds.forEach((menuId, index) => {
      sortById.set(menuId, (index + 1) * 10)
    })

    let affected = 0
    for (const menuId of orderedSiblingIds) {
      const row = rows.find(r => Number(r.id) === menuId)
      if (!row) continue
      const nextSort = sortById.get(menuId) as number
      const nextParentId = menuId === id ? newParentId : Number(row.parentId)
      if (Number(row.parentId) === nextParentId && row.sort === nextSort) {
        continue
      }
      const res = await this.rbac.updateMenu({
        id: menuId,
        parentId: nextParentId,
        sort: nextSort
      })
      if (!res.status) throw new Error(res.msg || `调整菜单 ${menuId} 排序失败`)
      affected += 1
    }

    return {
      moved: {
        id,
        name: menu.name,
        parentId: newParentId,
        sort: sortById.get(id)
      },
      affected
    }
  }

  private async deleteMenu(args: Record<string, unknown>) {
    const id = asInt(args.id)
    if (id === undefined || id <= 0) throw new Error('缺少有效的菜单 id')
    const rows = await this.loadRows()
    const row = rows.find(r => Number(r.id) === id)
    if (!row) throw new Error(`菜单 ${id} 不存在`)
    const res = await this.rbac.deleteMenu(id)
    if (!res.status) throw new Error(res.msg || '删除菜单失败')
    return { deleted: true, id, name: row.name }
  }
}
