import { Injectable } from '@nestjs/common'
import { MenuConfigSkill } from './menu-config.skill'
import type { AiSkill, AiSkillAuth, AiSkillTool } from './ai-skill.types'

/**
 * AI 技能注册表：集中管理可被 AI 助手调用的业务技能。
 * 新增技能：实现一个技能类并在此注册即可（意图路由 + 工具暴露 + 权限过滤）。
 */
@Injectable()
export class AiSkillRegistry {
  private readonly skills: AiSkill[]

  constructor(menuConfigSkill: MenuConfigSkill) {
    this.skills = [menuConfigSkill.skill]
  }

  /** 按用户输入做意图路由，命中后启用对应技能 */
  match(text: string): AiSkill[] {
    const input = (text || '').trim()
    if (!input) return []
    return this.skills.filter(skill => skill.intentRe.test(input))
  }

  /** 当前身份可用的工具：按权限过滤，LLM 只会看到有权限的工具 */
  authorizedTools(skills: AiSkill[], auth: AiSkillAuth | null): AiSkillTool[] {
    if (!auth?.uid) return []
    return skills
      .flatMap(skill => skill.tools)
      .filter(tool => this.hasPermission(tool, auth))
  }

  hasPermission(tool: AiSkillTool, auth: AiSkillAuth | null): boolean {
    if (!auth?.uid) return false
    if (auth.roleCodes.includes('super_admin')) return true
    const required = tool.permissions || []
    if (!required.length) return true
    return required.some(code => auth.permissions.includes(code))
  }

  findTool(skills: AiSkill[], name: string): AiSkillTool | null {
    for (const skill of skills) {
      const tool = skill.tools.find(item => item.name === name)
      if (tool) return tool
    }
    return null
  }

  promptHint(skills: AiSkill[]): string {
    return skills.map(skill => skill.promptHint).join('\n\n')
  }
}
