/**
 * 对话面板的 react 能力契约（由挂载方注入，不直接 import react）。
 *
 * `h` 就是 `react/jsx-runtime` 的 `jsx`：子节点只能放进 `props.children`，
 * 它的第三个参数是 key 而不是 children——传成变参会把内容静默丢掉（表现为整块空白）。
 * @module dsh-pet/src/client/chat/runtime
 */

/** 一个可渲染的组件：只要求接受属性，返回值交给 `h` 的宿主处理。 */
export type PanelComponent = (props: Record<string, unknown>) => unknown;

/**
 * 可注入的 UI 原语（可选）。不注入时面板按既有分支降级：
 * 确认弹窗退化为内联确认条，图片点开不放大。
 */
export interface PetChatUi {
  /** 确认弹窗。 */
  readonly Modal: PanelComponent;
  /** 按钮。 */
  readonly Button: PanelComponent;
  /** 原图灯箱：点击消息里的图片时用它。 */
  readonly ImageLightbox: PanelComponent;
}

/** 组件与 hook 需要的 react 子集。 */
export interface ChatPanelRuntime {
  /** 创建元素；子节点写进 `props.children`。 */
  h: (type: unknown, props?: Record<string, unknown> | null) => unknown;
  /** 状态。 */
  useState: <T>(init: T) => [T, (next: T | ((prev: T) => T)) => void];
  /** 副作用。 */
  useEffect: (effect: () => void | (() => void), deps: readonly unknown[]) => void;
  /** 跨渲染引用。 */
  useRef: <T>(initial: T) => { current: T };
  /** 可选的 UI 原语；缺失时确认弹窗退化为内联确认条。 */
  readonly ui?: PetChatUi;
}
