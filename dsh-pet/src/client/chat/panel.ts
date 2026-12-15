/**
 * 对话面板组件入口：把状态 hook 与渲染树接起来，并把「当前模型名」广播给宿主页面。
 *
 * 状态在 ./state、树在 ./view、样式在 ./panel-css；react 能力由宿主注入（见 ./runtime）。
 * 标题栏本身属于宿主页面（控制台的对话弹窗 / 设置页顶部），面板只负责算出模型名并通过
 * 事件通知出去，由宿主把它贴到标题旁边。
 * @module dsh-pet/src/client/chat/panel
 */
import { createPetChatState } from './state.ts';
import { buildPanel } from './view.ts';
import type { ChatPanelRuntime } from './runtime.ts';

export type { ChatPanelRuntime } from './runtime.ts';

/** 模型名变化事件：`detail.model` 就是标题栏要显示的文本（`window` 上派发）。 */
export const CHAT_MODEL_EVENT = 'pet-chat:model';

/** 供宿主在同事件没来得及监听时兜底读取的全局字段名。 */
export const CHAT_MODEL_GLOBAL = '__petChatModel';

/**
 * 造面板组件。
 *
 * @param rt - 注入的 react 能力。
 * @returns 无参组件：状态与动作都从 ./state 取，本身只多一步模型名的广播。
 */
export function makePetChatPanel(rt: ChatPanelRuntime): () => unknown {
  const useChatState = createPetChatState(rt);
  return function PetChatPanel(): unknown {
    const state = useChatState();
    rt.useEffect(() => {
      if (typeof window === 'undefined') return;
      (window as unknown as Record<string, unknown>)[CHAT_MODEL_GLOBAL] = state.modelName;
      window.dispatchEvent(new CustomEvent(CHAT_MODEL_EVENT, { detail: { model: state.modelName } }));
    }, [state.modelName]);
    return buildPanel(rt, state);
  };
}
