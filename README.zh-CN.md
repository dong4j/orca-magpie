# Magpie 路由

[English](README.md) · 简体中文

在 Orca 的原生右侧栏查看 Magpie 的实时路由、请求历史和网关用量，并在已配置的网关实例间切换。面板基于 Magpie v0.1.4916，需要 **Orca 1.4.287 或更新版本**。这是独立维护的插件。

![Orca 侧栏中的 Magpie 实时路由、路由过程与请求列表](assets/orca-magpie-sidebar.webp)

## 安装

在 Orca 设置中开启插件功能，然后运行

```sh
orca plugin install dong4j/orca-magpie --json
```

首次安装时，Orca 会返回 `approval_required`。核对发布者与下面列出的访问权限，再按 `error.data.command` 给出的命令批准并完成安装。点击右侧栏的「Magpie 路由」图标，或运行

```sh
orca plugin open dong4j.magpie-router --panel magpie-router --json
```

## 配置与使用

在面板顶部打开「管理实例」，填写名称和 HTTP 或 HTTPS 网关地址。地址支持反向代理路径。一个 URL 可以同时包含 `?k=…&gateway_key=…`。浏览器链接保留 `k`、路径和其他普通参数，并移除 `gateway_key`。侧栏读取路由与用量时通过 `Authorization: Bearer` 使用 Gateway Key。跨机读取需要获准共享的网关。编辑同一地址可沿用已保存的密钥，修改网关地址会解除原密钥的绑定。

本机回环地址可读取完整实时 trace。其他地址读取 Magpie 开放的路由事件，详情取决于网关返回的数据。底栏「用量」显示当前实例的汇总、趋势和排行，支持按时段、供应商和网关提供的电脑列表筛选。「在浏览器打开」使用实例配置的 Magpie Web 登录链接。

## Orca 权限

- `trusted-worker` 在独立的 Node worker 中向所选网关发起只读请求。HTML 面板由 Orca 的隔离 frame 加载，通过宿主与 worker 通信。
- `storage:own` 保存插件自己的实例配置和面板偏好。
- `secrets:own` 通过 Orca 加密保存该插件的 Gateway Key 与 Web Key。

## 开发与验证

从仓库根目录运行以下命令。`.orca/types/` 由本机 Orca 生成。TypeScript 静态检查需要 TypeScript 5.9 和 Node.js 类型声明。

```sh
orca plugin types . --json
npm install --no-save --no-package-lock typescript@5.9.3 @types/node@22
npx tsc -p .
orca plugin validate . --json
orca plugin check . --json
orca plugin test . --json
orca plugin dev load . --json
orca plugin open local.magpie-router --panel magpie-router --json
```

测试用临时回环 HTTP fixtures 验证网关协议、实例切换和用量读取。视觉验收请使用只读实例或测试数据，把验收截图保存到仓库外。提交问题时请附 Orca 版本、面板宽度和复现步骤，省略网关地址、密钥与账号信息。

如果旧检出仍在使用 `magpie-router/` 开发目录，Orca 会按真实路径校验开发授权。迁移时，在 Orca 的「开发目录」中移除旧路径，添加仓库根目录并审核新的路径授权。使用相同的 `local.magpie-router` 键可继续使用 Orca 中保存的实例。GitHub 安装使用独立的 `dong4j.magpie-router` 键。

## 来源与许可

插件代码使用 [MIT 许可](LICENSE)。`src/routing/vendor/` 中的资源固定来自 Magpie `v0.1.4916`（`423341cc2d30290c32a1d0dcf4af9bb70e5208a4`），按 [上游 MIT 许可](src/routing/vendor/LICENSE) 和 [第三方声明](src/routing/vendor/THIRD_PARTY_NOTICES) 保留归属。路由页的宿主挂载、数据缺失状态和只读交互针对 Orca 做了适配。各品牌图标归各自权利人所有。

[Magpie Stats API](https://usemagpie.ai/docs/remote#api) · [上游 Routing](https://github.com/yetone/magpie/blob/v0.1.4916/internal/gui/assets/plugins/routing/client.js) · [Orca HTML 面板协议](https://github.com/stablyai/orca/blob/v1.4.287/docs/reference/plugin-authoring.md#files-and-assets)
