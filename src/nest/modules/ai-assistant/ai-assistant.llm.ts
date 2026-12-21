import { Injectable } from '@nestjs/common'
import { ChatOpenAI } from '@langchain/openai'
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage
} from '@langchain/core/messages'
import type { AiMessage } from './ai-assistant.types'
import {
  AiAssistantConfigService,
  type AiLlmConfig
} from './ai-assistant.config.service'

export type LlmStreamChunk = {
  kind: 'thinking' | 'answer'
  text: string
}

/** LLM 可调用的工具定义（OpenAI function calling 形态） */
export interface LlmToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface LlmToolRunOptions {
  /** 追加到系统提示词后的技能说明 */
  systemPromptAppend?: string
  onToolCall?: (name: string, args: Record<string, unknown>) => void
}

export interface LlmToolRunResult {
  text: string
  usedTools: string[]
  error?: string
}

/** 工具调用最大轮次（防止模型循环调用） */
const MAX_TOOL_ROUNDS = 5
/** 单次工具结果回填 LLM 的最大字符数 */
const MAX_TOOL_OUTPUT_CHARS = 12_000

@Injectable()
export class AiAssistantLlmService {
  constructor(private readonly aiConfig: AiAssistantConfigService) {}

  async isEnabled(): Promise<boolean> {
    return this.aiConfig.isLlmEnabled()
  }

  private createModel(cfg: AiLlmConfig, streaming = false) {
    return new ChatOpenAI({
      apiKey: cfg.apiKey,
      model: cfg.model,
      temperature: 0.6,
      streaming,
      /** 兼容 OpenAI 代理；Responses API 在部分网关下会返回空 generations */
      useResponsesApi: false,
      ...(cfg.baseUrl
        ? { configuration: { baseURL: cfg.baseUrl.replace(/\/$/, '') } }
        : {})
    })
  }

  private historyToMessages(history: AiMessage[]): BaseMessage[] {
    return history
      .filter(m => m.role === 'user' || m.role === 'assistant')
      .slice(-20)
      .map(m =>
        m.role === 'user'
          ? new HumanMessage(m.content)
          : new AIMessage(m.content.replace(/<[^>]+>/g, ' ').slice(0, 2000))
      )
  }

  private extractText(content: unknown): string {
    if (typeof content === 'string') return content.trim()
    if (Array.isArray(content)) {
      return content
        .map(part =>
          typeof part === 'string'
            ? part
            : part && typeof part === 'object' && 'text' in part
              ? String((part as { text?: string }).text ?? '')
              : ''
        )
        .join('')
        .trim()
    }
    return String(content ?? '').trim()
  }

  private extractChunkText(chunk: unknown): string {
    if (chunk == null) return ''
    if (typeof chunk === 'string') return chunk
    if (typeof chunk === 'object') {
      const obj = chunk as Record<string, unknown>
      if (typeof obj.text === 'string' && obj.text) return obj.text
      if ('content' in obj) return this.extractText(obj.content)
    }
    return ''
  }

  private extractReasoningChunkText(chunk: unknown): string {
    if (chunk == null || typeof chunk !== 'object') return ''
    const obj = chunk as Record<string, unknown>
    const kwargs = obj.additional_kwargs as Record<string, unknown> | undefined
    if (kwargs) {
      if (typeof kwargs.reasoning_content === 'string') {
        return kwargs.reasoning_content
      }
      if (typeof kwargs.reasoning === 'string') {
        return kwargs.reasoning
      }
    }
    if (Array.isArray(obj.content)) {
      return obj.content
        .map(part => {
          if (!part || typeof part !== 'object') return ''
          const block = part as { type?: string; text?: string }
          if (block.type === 'reasoning' && block.text) return block.text
          return ''
        })
        .join('')
    }
    return ''
  }

  private formatError(error: unknown): string {
    if (error && typeof error === 'object' && 'error' in error) {
      const nested = (error as { error?: { message?: string } }).error
      if (nested?.message) return nested.message
    }
    if (error instanceof Error) return error.message
    return String(error)
  }

  private async *yieldTextInSteps(
    text: string,
    kind: LlmStreamChunk['kind'] = 'answer'
  ): AsyncGenerator<LlmStreamChunk> {
    const step = Math.max(1, Math.ceil(text.length / 48))
    for (let i = 0; i < text.length; i += step) {
      yield { kind, text: text.slice(i, i + step) }
    }
  }

  private buildPromptMessages(
    cfg: AiLlmConfig,
    userText: string,
    history: AiMessage[],
    fileExcerpt?: string
  ): BaseMessage[] {
    let human = userText
    if (fileExcerpt) {
      human = `用户上传了文件，解析摘要如下：\n${fileExcerpt}\n\n用户问题：${userText || '请总结该文件'}`
    }
    return [
      new SystemMessage(cfg.systemPrompt),
      ...this.historyToMessages(history),
      new HumanMessage(human)
    ]
  }

  /**
   * 数据问数 NL2SQL（PRD 4.5.3）：按白名单数据字典生成候选只读 SQL。
   * 生成结果仍须经过词法校验器（ai-assistant.data-query.service）方可执行。
   */
  async generateSql(question: string, tableDict: string): Promise<string> {
    const cfg = await this.aiConfig.getLlmConfig()
    if (!cfg.apiKey) return ''

    const messages: BaseMessage[] = [
      new SystemMessage(
        [
          '你是数据查询 SQL 生成器。仅输出一条 MySQL 只读查询 SQL（以 SELECT 开头），不要输出任何解释、注释或 Markdown 代码块。',
          '规则：',
          '1. 只能查询数据字典中列出的表；可在这些表之间 JOIN。',
          '2. 时间条件使用 NOW()/CURDATE()/DATE_SUB() 等函数推算，不要编造参数。',
          '3. 所有输出列必须加中文别名（例如：SELECT COUNT(*) AS `总数`）。',
          '4. 结尾不写分号；禁止任何写操作与注释。',
          "5. 若无法只用数据字典中的表回答，输出：SELECT 'CANNOT_ANSWER' AS `提示`"
        ].join('\n')
      ),
      new HumanMessage(
        `可查询表结构数据字典：\n${tableDict}\n\n用户问题：${question}`
      )
    ]

    try {
      const model = this.createModel(cfg)
      const response = await model.invoke(messages)
      return this.extractText(response.content)
    } catch (error) {
      console.error('[ai-assistant] NL2SQL error:', this.formatError(error))
      return ''
    }
  }

  /**
   * 带工具的对话（AI 技能）：模型按需发起 function calling，
   * 由 executeTool 执行后回填结果，循环直到模型给出最终回复。
   */
  async chatWithTools(
    userText: string,
    history: AiMessage[],
    tools: LlmToolDefinition[],
    executeTool: (
      name: string,
      args: Record<string, unknown>
    ) => Promise<string>,
    opts: LlmToolRunOptions = {}
  ): Promise<LlmToolRunResult> {
    const cfg = await this.aiConfig.getLlmConfig()
    if (!cfg.apiKey || !tools.length) return { text: '', usedTools: [] }

    const model = this.createModel(cfg)
    if (typeof model.bindTools !== 'function') {
      return { text: '', usedTools: [], error: 'model does not support tools' }
    }
    const boundModel = model.bindTools(
      tools.map(tool => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters
        }
      }))
    )

    const systemPrompt = opts.systemPromptAppend
      ? `${cfg.systemPrompt}\n\n${opts.systemPromptAppend}`
      : cfg.systemPrompt
    const messages: BaseMessage[] = [
      new SystemMessage(systemPrompt),
      ...this.historyToMessages(history),
      new HumanMessage(userText)
    ]

    const usedTools: string[] = []
    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        const response = await boundModel.invoke(messages)
        const toolCalls = (response as AIMessage).tool_calls || []
        if (!toolCalls.length) {
          return { text: this.extractText(response.content), usedTools }
        }
        messages.push(response)
        for (let index = 0; index < toolCalls.length; index++) {
          const call = toolCalls[index]
          const callId = call.id || `call_${round}_${index}`
          const args = (call.args || {}) as Record<string, unknown>
          usedTools.push(call.name)
          opts.onToolCall?.(call.name, args)
          let output: string
          try {
            output = await executeTool(call.name, args)
          } catch (error) {
            output = JSON.stringify({
              ok: false,
              error: this.formatError(error)
            })
          }
          messages.push(
            new ToolMessage({
              content: output.slice(0, MAX_TOOL_OUTPUT_CHARS),
              tool_call_id: callId,
              name: call.name
            })
          )
        }
      }

      // 超过最大轮次：基于已执行结果收尾，不再提供工具
      const finalResponse = await model.invoke([
        ...messages,
        new HumanMessage(
          '请基于以上工具执行结果，用简洁中文直接回复用户，不要再调用工具。'
        )
      ])
      return { text: this.extractText(finalResponse.content), usedTools }
    } catch (error) {
      const message = this.formatError(error)
      console.error('[ai-assistant] LLM tool call error:', message)
      return { text: '', usedTools, error: message }
    }
  }

  async chat(
    userText: string,
    history: AiMessage[],
    fileExcerpt?: string
  ): Promise<string> {
    const cfg = await this.aiConfig.getLlmConfig()
    if (!cfg.apiKey) return ''

    const model = this.createModel(cfg)
    const messages = this.buildPromptMessages(
      cfg,
      userText,
      history,
      fileExcerpt
    )

    try {
      const response = await model.invoke(messages)
      return this.extractText(response.content)
    } catch (error) {
      console.error('[ai-assistant] LLM error:', this.formatError(error))
      return ''
    }
  }

  async *streamChat(
    userText: string,
    history: AiMessage[],
    fileExcerpt?: string
  ): AsyncGenerator<LlmStreamChunk> {
    const cfg = await this.aiConfig.getLlmConfig()
    if (!cfg.apiKey) return

    const messages = this.buildPromptMessages(
      cfg,
      userText,
      history,
      fileExcerpt
    )

    let yieldedAnswer = false

    try {
      const model = this.createModel(cfg, true)
      const stream = await model.stream(messages)
      for await (const chunk of stream) {
        const reasoning = this.extractReasoningChunkText(chunk)
        if (reasoning) {
          yield { kind: 'thinking', text: reasoning }
        }
        const piece = this.extractChunkText(chunk)
        if (piece) {
          yieldedAnswer = true
          yield { kind: 'answer', text: piece }
        }
      }
    } catch (error) {
      console.error('[ai-assistant] LLM stream error:', this.formatError(error))
    }

    if (!yieldedAnswer) {
      const full = await this.chat(userText, history, fileExcerpt)
      if (full) {
        yield* this.yieldTextInSteps(full, 'answer')
      }
    }
  }
}
