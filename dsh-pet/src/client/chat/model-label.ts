/**
 * 对话模型名的取值口径：宠物单独指定的 chatModel 优先，否则用当前连接的模型。
 *
 * 与宿主生成侧的候选链同口径（见 host/model-selection.ts）：`chatModel` 里 model 非空
 * 就是覆盖，两处都空才回落到「当前连接的模型」。
 * @module dsh-pet/src/client/chat/model-label
 */
import type { CurrentModel } from './api.ts';

/** 面板标题旁展示的模型名：优先该宠物自己的 chatModel，其次当前连接的模型，都没有则提示未配置。 */
export function chatModelLabel(
  pet: { chatModel?: { provider?: unknown; model?: unknown } } | undefined,
  current: CurrentModel | null,
): string {
  const own = typeof pet?.chatModel?.model === 'string' ? pet.chatModel.model.trim() : '';
  if (own !== '') return own;
  const fallback = typeof current?.model === 'string' ? current.model.trim() : '';
  return fallback !== '' ? fallback : '未配置模型';
}
