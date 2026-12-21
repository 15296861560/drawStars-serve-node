import type { AiMessage } from '../ai-assistant.types'

/** 技能执行身份：来自 accessToken 解析的 uid + RBAC 权限快照 */
export interface AiSkillAuth {
  uid: string
  roleCodes: string[]
  permissions: string[]
}

export interface AiSkillContext {
  conversationId: string
  auth: AiSkillAuth
  /** 执行过程提示（SSE thinkingDelta / 消息 payload.thinking） */
  onProgress?: (text: string) => void
}

/** 技能工具：对 LLM 暴露为 OpenAI function calling 工具 */
export interface AiSkillTool {
  name: string
  /** 过程提示使用的中文名 */
  label: string
  description: string
  /** JSON Schema（type=object） */
  parameters: Record<string, unknown>
  /** 任一权限码满足即可；为空表示仅需登录 */
  permissions?: string[]
  execute(args: Record<string, unknown>, ctx: AiSkillContext): Promise<unknown>
}

/** 技能定义：一组围绕同一业务域的工具 */
export interface AiSkill {
  id: string
  name: string
  description: string
  /** 意图路由：用户输入命中后启用该技能，把工具交给 LLM 自主调用 */
  intentRe: RegExp
  /** 附加到系统提示词的使用说明 */
  promptHint: string
  tools: AiSkillTool[]
}

export type AiSkillReply = Omit<AiMessage, 'id' | 'createdAt'>
