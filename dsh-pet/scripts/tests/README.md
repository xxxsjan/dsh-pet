# 脚本级回归（Electron / 指针 / 用户数据）

在 `dsh-pet/` 包目录运行：

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
npm run test:ui
```

Linux CI 缺少系统库时用 `pnpm exec playwright install --with-deps chromium`。

这些脚本测的是运行时外壳（桌面 Electron 窗口、X11 指针、用户数据目录等），只访问临时本机服务，
不读取或修改用户的真实配置。与 `npm test` 的 Node 单元测试分开运行。