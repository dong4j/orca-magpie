# Magpie 路由

[English](README.md) · 简体中文

在 Orca 的原生右侧栏查看 Magpie 的实时路由、请求历史和网关用量，并在已配置的网关实例间切换。面板基于 Magpie v0.1.4916，需要 **Orca 1.4.287 或更新版本**。这是独立维护的插件。

![Orca 侧栏中的 Magpie 实时路由、路由过程与请求列表](assets/orca-magpie-sidebar.webp)

## 安装

在 Orca 设置中开启插件功能，然后运行

```sh
orca plugin install dong4j/orca-magpie --json
```

Orca 默认安装最新版本标签，没有版本标签时使用默认分支。需要指定版本时，可在 `dong4j/orca-magpie` 后加上 `@<标签或提交>`。下文的双地址表单需要安装包含该改动的版本。

首次安装时，Orca 会返回 `approval_required`。核对发布者与下面列出的访问权限，再按 `error.data.command` 给出的命令批准并完成安装。点击右侧栏的「Magpie」图标，或运行

```sh
orca plugin open dong4j.magpie-router --panel magpie-router --json
```

## 配置与使用

在面板顶部打开「管理实例」，填写名称和 **Gateway URL**，例如 `http://127.0.0.1:3425`。网关需要密钥时可附 `?gateway_key=…`，侧栏通过 `Authorization: Bearer` 请求头使用该密钥。跨机读取需要获准共享的网关。

「在浏览器打开」使用选填的 **Web URL**，例如 `http://127.0.0.1:3430`。网页登录需要密钥时可附 `?k=…`。两个地址都支持 HTTP、HTTPS、反代路径和普通查询参数。编辑同一地址时可省略已保存的密钥。修改地址只解绑该地址的密钥，清空 Web URL 会一起清除 Web Key。旧实例保留各自已保存的地址和密钥，可在表单里分别检查。

直连本机回环网关可读取完整实时 trace。远程网关和带反代路径的网关读取 Magpie 开放的路由事件，详情取决于网关返回的数据。底栏「用量」显示当前实例的汇总、趋势和排行，支持按时段、供应商和网关提供的电脑列表筛选。

面板自动跟随 Orca 界面语言。简体中文和繁体中文均显示简体中文，其余语言显示英文。

## Worker 网络访问与 Orca 权限

侧栏运行在 Orca 的隔离 HTML frame 中，通过 Orca 向 Node worker 发起预定义请求。Worker 只向当前选中的网关地址发出 HTTP `GET` 请求，包含配置中的反向代理路径。它访问的 Magpie 接口都在 `/v1/magpie/` 下。

- `trace` 用于直连回环网关。远程网关使用 `route-events/snapshot` 获取快照，并通过 `route-events` 读取服务端事件流。
- `usage/requests` 用于请求历史和用量汇总，`quotas` 和 `quotas/history` 用于读取额度及历史。

Worker 拒绝跟随重定向。Gateway Key 只放在发往当前网关的 `Authorization: Bearer` 请求头中。点击「在浏览器打开」时，Web Key 只用于构造浏览器登录链接。Worker 不发送模型请求、不上报遥测，也不执行 shell 命令。

- `trusted-worker` 让独立的 Node 进程代表隔离侧栏读取网关，并从 Orca 读取所需凭据。
- `storage:own` 持久化实例名称、地址、当前选中实例及密钥引用。侧栏的显示偏好由 frame 的本地存储保存。
- `secrets:own` 通过 Orca 的加密存储分别保存和读取 Gateway Key 与 Web Key，并在密钥被替换或实例移除时删除旧密钥。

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
