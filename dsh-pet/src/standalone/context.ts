/**
 * 独立模式的宿主上下文：把宿主半侧需要的少量能力（日志、effect、可选服务、路由注册）拼出来。
 *
 * 路由表仍由宿主半侧提供；不实现窗口逻辑，HTTP 边界由 ./server 提供。
 * 必须始终成立：替身只显式失败，effect 单项失败不拖垮整个应用。
 * @module dsh-pet/src/standalone/context
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

import { createLlmFacade, createOfflineLlm, type StandaloneModelService } from './llm-facade.ts';

/** 独立模式下余额路由报出的未登记服务商 id。 */
export const STANDALONE_PROVIDER = 'standalone';

/** 独立模式的日志接口，与宿主半侧对 ctx.logger 的使用面一致。 */
export interface StandaloneLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  debug(message: string): void;
}

/** 插件注册到 ctx.webServer 的一条路由。 */
export interface RegisteredRoute {
  /** prefix 或 exact，原样透传。 */
  kind: string;
  /** 路由路径；独立模式按它匹配，不硬编码前缀。 */
  path: string;
  /** 真实 Node HTTP handler，自行写响应头与正文。 */
  handler: (req: IncomingMessage, res: ServerResponse) => unknown;
}

/** 创建伪 ctx 的选项。 */
export interface StandaloneContextOptions {
  /** 端口或端口取值函数，用于拼桌面 Helper 的配置地址。 */
  port: number | (() => number);
  /** 日志出口。 */
  logger: StandaloneLogger;
  /** 路由收集数组；服务与 apply 共用同一个数组。 */
  routes?: RegisteredRoute[];
  /** 可选的 AI 服务，缺失时模型能力明确不可用。 */
  ai?: StandaloneModelService;
  /** 给地址附加访问凭据的包装；page 可指定独立页面段，缺省走旧设置页。 */
  authenticatedUrl?: (baseUrl: string, page?: string) => string;
  /**
   * 关掉整个独立模式进程的能力（桌面 Helper 托盘的「退出」）。
   *
   * 只有独立模式提供：DSH 内的桌面模式不挂这个字段，关掉整个 DSH 不该由一只宠物决定。
   */
  shutdown?: (reason: string) => void;
}

/** 伪 ctx 与它的生命周期。 */
export interface StandaloneContext {
  /** 交给 apply 的伪 ctx。 */
  ctx: Record<string, unknown>;
  /** apply 期间注册的路由，按注册顺序。 */
  routes: RegisteredRoute[];
  /** 初始化期间被记录下来的异常，每项都已打日志。 */
  failures: string[];
  /** 释放全部 effect：停桌面 Helper、清周期定时器。 */
  dispose(): Promise<void>;
}

/**
 * webServer 替身：宿主半侧按前缀注册路由，独立模式的 server 再按同一份数组匹配。
 *
 * 端口用 getter 读取：服务先监听、端口确定之后才 apply，构造时取值会固定成 0。
 */
function createWebServer(routes: RegisteredRoute[], portOf: () => number) {
  return {
    get port(): number {
      return portOf();
    },
    register(spec: RegisteredRoute): () => void {
      routes.push({ kind: spec.kind, path: spec.path, handler: spec.handler });
      return () => {
        const index = routes.findIndex((route) => route.handler === spec.handler);
        if (index >= 0) routes.splice(index, 1);
      };
    },
  };
}

/**
 * effect 语义：跑一次注册函数并收集它返回的释放函数。
 * 单项失败只记录并打日志，不让整个应用起不来。
 */
function createEffectRunner(
  disposers: Array<() => unknown>,
  failures: string[],
  logger: StandaloneLogger,
): (fn: () => unknown) => unknown {
  return (fn) => {
    try {
      const dispose = fn();
      if (typeof dispose === 'function') disposers.push(dispose as () => unknown);
      return dispose;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(message);
      logger.error(`初始化某项失败（已跳过）：${message}`);
      return undefined;
    }
  };
}

/**
 * 创建独立模式的宿主上下文。
 * @param options - 端口、日志器与可选的路由收集数组。
 * @returns 上下文对象、路由列表、初始化失败记录与释放函数。
 */
export function createStandaloneContext(options: StandaloneContextOptions): StandaloneContext {
  const { logger, ai } = options;
  const routes = options.routes ?? [];
  const failures: string[] = [];
  /** effect 释放函数，后注册先释放。 */
  const disposers: Array<() => unknown> = [];
  let disposed = false;

  const portOf = (): number => (typeof options.port === 'function' ? options.port() : options.port);
  const webServer = createWebServer(routes, portOf);

  const context: Record<string, unknown> = {
    effect: createEffectRunner(disposers, failures, logger),
    /** 软取可选能力：伪 ctx 上的属性即服务（standaloneAi / shutdownApp / speechToText 等）。 */
    get(name: string): unknown {
      return context[name];
    },
    logger,
    webServer,
    connection: { authenticatedUrl: options.authenticatedUrl ?? ((baseUrl: string): string => baseUrl) },
    // 注：回落实现忽略 page（伪 ctx 无令牌包装能力）；真实安全实现见 request-security.ts。
    ...(ai
      ? {
          standaloneAi: {
            isReady: () => ai.isReady(),
            // 余额走独立模式自己的服务商与密钥：DSH 的 credential store 与账号服务在这里都不在场。
            balanceAuth: () => ai.balanceAuth(),
          },
        }
      : {}),
    // 托盘退出的能力开关：宿主路由只看这个字段在不在，停机实现由 cli.ts 提供。
    ...(options.shutdown ? { shutdownApp: options.shutdown } : {}),
    agentDefaultModel: {
      currentSelection: (): { provider: string; model: string } =>
        ai?.currentSelection() ?? { provider: STANDALONE_PROVIDER, model: '' },
    },
    llm: ai ? createLlmFacade(ai) : createOfflineLlm(),
  };

  return {
    ctx: context,
    routes,
    failures,
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      ai?.dispose();
      for (const dispose of disposers.splice(0).reverse()) {
        try {
          await dispose();
        } catch (error) {
          logger.warn(`释放某项失败：${error instanceof Error ? error.message : String(error)}`);
        }
      }
    },
  };
}
