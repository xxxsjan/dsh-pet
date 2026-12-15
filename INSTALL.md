# 安装（dsh-pet）

> 返回 [README](README.md)

本仓库**不以 npm 包发布**，也不再作为插件装进其它宿主。两种拿到桌宠的方式：用 GitHub Release 绿色包，或从源码构建后自己跑。

## 前置要求

- **绿色包**：不需要 Node.js，Electron 运行时已打进包里。
- **源码构建**：Node.js ≥ 22.12（见 `package.json` 的 `engines`）。

```sh
node -v   # 确认 Node.js 版本够新
```

## 绿色包（Release）

1. 到 [Releases](https://github.com/PC2005-cloud/dsh-pet/releases) 页面挑一个版本，下载它的 `dsh-pet-win-x64.zip`（固定名）；
2. 解压到任意目录，例如 `D:\dsh-pet`；
3. 双击目录里的 `dsh-pet.exe`。

关闭窗口即退出。Release 只提供 **Windows x64**；macOS / Linux 请从源码构建（见下）。

## 从源码构建与启动

`lib/` 构建产物不入库，clone 后需要先构建：

```sh
# ① clone 本仓库，进入工程目录
git clone https://github.com/PC2005-cloud/dsh-pet.git
cd dsh-pet/dsh-pet

# ② 安装依赖
npm install

# ③ 构建（完整 lib：tsdown → lib + 桌面共享核心）
npm run build

# ④ 启动
npm run standalone     # Node 形态：本机服务 + 桌宠窗口
```

可选参数：`npm run standalone -- --check`（只体检）、`npm run standalone -- --port 3100`。`Ctrl+C` 或 `POST /shutdown` 退出。

> 注：`npm run build`（即 `scripts/prepare.js`）才产出**完整可运行**的 lib——除 tsdown 外还构建桌面共享核心（`shared-core.js`）；裸 `tsdown` 会缺桌面运行时。

## 打包成 exe

```sh
npm run ensure:electron   # 首次：解析本机 Electron 解压目录（没有则下载到 ~/.dsh/electron）
npm run dist              # electron-builder 打包
```

产物在 `dist-app/win-unpacked/`，双击其中的 `dsh-pet.exe` 即可运行。**只出「解包目录」一种形态**（绿色版），不出 nsis 安装包——要分发就把整个目录压成 zip。

- 本机找不到 Electron 解压目录时 `dist` 会直接失败并提示先跑 `ensure:electron`（可用 `DSH_PET_ELECTRON_DIST` 指向现成目录）；CI 里设 `DSH_PET_ALLOW_ELECTRON_DOWNLOAD=1` 让它自行下载。
- 发版由 `v*` tag 触发 `.github/workflows/release-app.yml`：构建后把固定名 `dsh-pet-win-x64.zip` 挂到该 tag 的 Release 上（不创建 Release、不改更新日志）。

## 首次启动你会看到什么

1. **宠物直接落在桌面上**（透明置顶小窗，默认配置 `display: "both"` 会同时开桌面窗）。
2. **本机没有 Electron 时可自动补一份**——`npm run standalone` 走的是桌面 Helper，缺运行时会在控制台打印下载进度（落在 `~/.dsh/electron`，同一版本只下一次；默认走 npmmirror 镜像）：

   ```
   [dsh-pet] Electron not found, downloading to <用户目录>/.dsh/electron/electron.exe ...
   [dsh-pet] Electron not found, downloading v43.3.0 (win32-x64) ...
   [dsh-pet] downloading 42.3MB / 104.1MB
   [dsh-pet] download complete (37.5s), extracting to <用户目录>/.dsh/electron ...
   ```

   这一步在**后台**进行，要等多久取决于网速（几十秒到几分钟），期间不用管它。

3. **想改显示位置或大小**：右键宠物 →「桌宠控制台」打开本机设置页，或直接改配置文件（见下）。

> 已经装过 Electron（或设了 `DSH_PET_ELECTRON_PATH` 指向现成可执行文件）时，第 2 步会跳过。下载失败只影响桌面窗口；网络受限时可以设 `DSH_PET_ELECTRON_MIRROR` 换镜像、`DSH_PET_ELECTRON_VERSION` 指定版本，重启后再试。

## 能力边界

- **可用**：动画链、点击/拖拽/甩抛、右键菜单、多开、自定义动画与表情包、pet pack、OBS 浏览器源。
- **需要自配**：余额、碎碎念、对话与语音——在设置页填自己的服务商地址与密钥（密钥只存本机）。
- **不可用**：依赖宿主会话事件的工作状态联动与「任务完成」系统通知——独立运行没有会话事件源，相关接口返回带 `reason` 的结构化失败（见 [openapi.yaml](openapi.yaml)）。
- **配置**：`$DSH_HOME/dsh-pet/main-config.jsonc` → 包内默认。
- **端口**：默认 3080（占用则顺延）。

## 下一步

- 大小、位置、多开、物理参数等配置：见 [CONFIG.md](CONFIG.md)
- 想自己生成一只宠物：见 [MAKE-YOUR-OWN-PET.md](MAKE-YOUR-OWN-PET.md)
