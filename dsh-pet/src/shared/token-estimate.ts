/**
 * 对话 token 的粗估：无分词器依赖，只服务诊断日志与界面展示，不是服务商账单。
 *
 * 口径：CJK / 全角一带按约 1 token/字，其余（拉丁、数字、标点、空格）按约 4 字符/token。
 * @module dsh-pet/src/shared/token-estimate
 */

/** 粗估一段文本约多少输入 token。 */
export function estimateInputTokens(text: string): number {
  let units = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    units += code > 0x2e80 ? 1 : 0.25;
  }
  return Math.ceil(units);
}

/** 每条消息的角色包裹开销（粗估，与文本估算相加得到整次请求的近似值）。 */
export const MESSAGE_FRAMING_TOKENS = 4;
