/**
 * 模型调用的最小消息契约：消息工厂、流式文本拼装与 reasoning 标识。
 *
 * 以前这些来自宿主（`@deepseek-ai/dsh-llm`），独立运行不再有那个包，改由本仓库自己定义。
 * 形状与调用侧一致即可：消息只有角色 / 内容 / 来源，拼装器只收集文本块。
 * @module dsh-pet/src/host/llm-messages
 */

/** 一条消息：角色、内容与来源（来源用于让模型区分「谁说的」）。 */
export interface LlmMessage {
  /** 说话方。 */
  role: 'user' | 'assistant';
  /** 内容块（文本、图片等，原样透传给模型）。 */
  content: unknown;
  /** 来源标记（例如插件来源或具体宠物）。 */
  source: unknown;
}

/** 创建用户消息。 */
export function createUserMessage(input: { content: unknown; source: unknown }): LlmMessage {
  return { role: 'user', content: input.content, source: input.source };
}

/** 创建助手消息。 */
export function createAssistantMessage(input: { content: unknown; source: unknown }): LlmMessage {
  return { role: 'assistant', content: input.content, source: input.source };
}

/** 文本块：拼装器的唯一输出形状。 */
export interface TextBlock {
  /** 块类型。 */
  type: 'text';
  /** 拼好的正文。 */
  text: string;
}

/** 流终止块：说明这条流为什么结束（取消 / 上限 / 出错）。 */
export interface FinishBlock {
  /** 终止原因。 */
  kind?: string;
  /** 出错时的细节。 */
  failure?: unknown;
}

/** 流式文本拼装：收集 `type: 'text'` 的块，其他类型忽略。 */
export class BlockAssembler {
  /** 已收集的文本片段。 */
  private readonly chunks: string[] = [];

  /** 流的终止块：当前 provider 不产出它，缺省即 undefined（`noTextReason` 据此给兜底文案）。 */
  finish: FinishBlock | undefined;

  /**
   * 收集一个块。
   * @param chunk - 模型流里的一个块；文本块（`text` / 流式 `text-delta`）收进正文，
   *   带 `kind` 的终止块记到 {@link finish}。
   */
  push(chunk: unknown): void {
    if (chunk === null || typeof chunk !== 'object') return;
    const block = chunk as {
      type?: unknown;
      text?: unknown;
      kind?: unknown;
      failure?: unknown;
      reason?: { kind?: unknown; failure?: unknown };
    };
    if (block.type === 'text' || block.type === 'text-delta') {
      if (typeof block.text === 'string') this.chunks.push(block.text);
      return;
    }
    // 终止块有两种写法：`{ type: 'finish', reason: { kind, failure } }` 与直接给 `{ kind, failure }`。
    // `noTextReason` 只认扁平形状，所以这里统一压平。
    if (block.type === 'finish') {
      this.finish = {
        kind: typeof block.reason?.kind === 'string' ? block.reason.kind : undefined,
        failure: block.reason?.failure,
      };
      return;
    }
    if (typeof block.kind === 'string') this.finish = { kind: block.kind, failure: block.failure };
  }

  /**
   * 返回当前拼装结果。
   * @returns 只有一个文本块（没有文本时为空数组）。
   */
  blocks(): TextBlock[] {
    const text = this.chunks.join('');
    return text === '' ? [] : [{ type: 'text', text }];
  }
}

/**
 * reasoning effort 标识工厂：本仓库只用到 `'off'`，原样返回即可。
 * @param id - effort 标识。
 * @returns 同一个值。
 */
export function ReasoningEffortId(id: string): string {
  return id;
}
