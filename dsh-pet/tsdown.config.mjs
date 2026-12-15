// tsdown 配置（src → lib 产物）
//
// 入口只剩独立运行的那几份（无插件宿主 / 无浏览器半侧）：
//   1) 独立模式入口（standalone → lib/standalone.js）—— Node 形态的本机服务 + 桌面窗口。
//   2) 独立应用入口（app → lib/app.js）—— 单进程 Electron 应用。
//   3) 独立控制台的对话面板、OBS 浏览器源页面、设置页外壳（浏览器端产物）。
// 宿主半侧不再静态 import 任何 DSH 包（llm 消息契约见 src/host/llm-messages.ts），
// @deepseek-ai/* 一律不出现在产物里。
import { defineConfig } from 'tsdown';

/** 各份配置共用的编译口径 */
const shared = {
  format: ['esm'],
  platform: 'node',
  target: 'es2020',
  dts: false,
  outDir: 'lib',
  clean: false,
};

export default defineConfig([
  {
    ...shared,
    // 独立模式只在 Node ≥ 22.12 上运行（package.json 的 engines 已声明），因此目标可以是 es2022：
    // es2020 目标会把 class field 一类语法降级成 `_defineProperty(...)`，进而把
    // `@oxc-project/runtime` 拖成一条裸 import —— 那个包不在本包依赖里，装好的用户跑起来会
    // ERR_MODULE_NOT_FOUND。提到 es2022 后这类降级辅助整体消失（浏览器端产物仍是 es2020）。
    target: 'es2022',
    entry: {
      standalone: 'src/standalone/cli.ts',
    },
    external: [/^@electron\//, /^node:/],
  },
  {
    ...shared,
    // 独立应用入口（`lib/app.js`）：一个 Electron 进程里跑「本机服务 + 宿主半边 + 桌面窗口」。
    // 口径与 standalone 一致，只多外部化 `electron` —— 它由 Electron 自己的模块加载器提供，
    // 进包反而会炸。
    target: 'es2022',
    entry: {
      app: 'src/app/main.ts',
    },
    // zod 打进包：应用产物要做到「不依赖 node_modules」，而配置校验每次启动都要用。
    // openai / @anthropic-ai/sdk 同样必须打进包：它们由 src/standalone/ai-transport.ts 顶层静态
    // import，而 electron-builder 的 files 白名单不带 node_modules；留成外部裸 import 时，产物
    // 一旦离开项目目录（例如解压到 Downloads）就会 ERR_MODULE_NOT_FOUND。
    // @electron/get 与 @electron-internal/extract-zip 保持外部——它们只在「下载 Electron」时被
    // 动态解析，应用模式永远不走那条路（见 src/host/helper-process.ts 的 import 注释）。
    noExternal: [
      /^zod$/,
      /^openai$/,
      /^@anthropic-ai\/sdk$/,
      // 语音合成：运行时才 import，但应用产物无 node_modules，必须内联。
      // ws 必须单独列出：tsdown 默认把 dependencies 全部外部化，edge-tts 内联后它的 `require('ws')`
      // 仍是裸引用——装到没有 node_modules 的目录里，朗读就报 Cannot find module 'ws'。
      /^@andresaya\/edge-tts$/,
      /^ws$/,
      // 抖音弹幕：pako 解 gzip、protobufjs 解包消息体，均由宿主半边的 danmaku 模块静态 import。
      // 它们同样是 dependencies，默认会被外部化；应用产物无 node_modules，必须内联。
      /^pako$/,
      /^protobufjs(\/|$)/,
    ],
    external: ['electron', /^@electron\//, /^node:/],
  },
  {
    ...shared,
    // 独立模式设置页里的对话面板（lib/chat-panel.js）：跑在浏览器里，既没有宿主注入也没有
    // node_modules，所以 react / react-dom 必须打进产物。
    // platform 覆盖成 browser，否则 tsdown 会按 node 口径解析并留下 node: 内置依赖。
    platform: 'browser',
    target: 'es2020',
    entry: {
      'chat-panel': 'src/standalone/settings-page/chat-mount.ts',
    },
    noExternal: [/^react(\/|$)/, /^react-dom(\/|$)/],
    external: [/^node:/],
    // 与 client 同理：设置页刷新会重跑脚本，包一层 IIFE 免得顶层声明重复触发 SyntaxError。
    outputOptions: { banner: ';(()=>{', footer: '})();' },
  },
  {
    ...shared,
    // OBS 浏览器源页面（lib/obs-page.js）：跑在 OBS 内嵌 Chromium 里，只读 /config 与 /state。
    // 与 client 同理：页面刷新会重跑脚本，包一层 IIFE 免得顶层声明重复触发 SyntaxError。
    // 头像式的纯浏览器实现，不引入 react，也无 node 运行时依赖。
    platform: 'browser',
    target: 'es2022',
    entry: {
      'obs-page': 'src/obs/main.ts',
    },
    external: [/^node:/],
    outputOptions: { banner: ';(()=>{', footer: '})();' },
  },
  {
    ...shared,
    // 设置页 HTML/CSS/JS 外壳（lib/settings-shell.js）：与 app/standalone 解耦，
    // watch 只更新本文件时本机服务按 mtime 热读，刷新设置页即可，不必重启 Electron。
    target: 'es2022',
    entry: {
      'settings-shell': 'src/standalone/settings-shell.ts',
    },
    external: [/^node:/],
  },
]);
