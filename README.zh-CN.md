# Magpie Router (Unofficial)

[English](README.md) · 简体中文

在 Orca 的原生右侧栏查看 Magpie 的实时路由、请求历史和网关用量，并在已配置的网关实例间切换。面板基于 Magpie v0.1.4916，需要 **Orca 1.4.287 或更新版本**。这是独立维护的插件。


> 本插件由社区独立维护，并非 Magpie 或 Orca 官方产品，未获得其背书，也不代表其官方立场。

## 安装

在 Orca 设置中开启插件功能，然后运行

```sh
orca plugin install dong4j/orca-magpie --json
```

Orca 默认安装最新版本标签，没有版本标签时使用默认分支。需要指定版本时，可在 `dong4j/orca-magpie` 后加上 `@<标签或提交>`。下文的双地址表单需要安装包含该改动的版本。

首次安装时，Orca 会返回 `approval_required`。核对发布者与下面列出的访问权限，再按 `error.data.command` 给出的命令批准并完成安装。点击右侧栏的「Magpie Router (Unofficial)」图标，或运行

```sh
orca plugin open dong4j.magpie-router --panel magpie-router --json
```

## 快速入手

先分清 Magpie 在哪运行：本机，还是另一台电脑。不同版本、不同部署的命令、参数和默认端口可能不同，请先用 `magpie <command> --help` 查看帮助，并参考 [Magpie 共享文档](https://usemagpie.ai/docs/remote)，地址以 Magpie 实际打印的为准。

### 查看本机 Magpie

1. 启动 Magpie：桌面 App 或 `magpie serve` 会运行网关，`magpie tui` 在其运行期间提供网关。默认地址 `http://127.0.0.1:3425`；自定义的 `--addr` 或 `MAGPIE_ADDR` 会改动它。`magpie healthcheck` 退出码为 0 表示网关已就绪。
2. **Web URL** 可选。需要「在浏览器打开」时运行 `magpie web`，它会打印形如 `http://127.0.0.1:3430/?k=<web-key>` 的链接。`k` 是网页登录密钥，每次运行都会更换；设置 `MAGPIE_WEB_KEY` 可固定一个。就在桌面 App 窗口里操作时，Web URL 可以不填。
3. 在「管理实例」中把 **Gateway URL** 填为 `http://127.0.0.1:3425`（回环无需 Gateway Key）；使用网页界面时，把带 `?k=…` 的链接填为 **Web URL**。
4. 直连回环网关可读取完整实时 trace。若在本机给网关套了代理或隧道，Magpie 会将其视为远程，此时需要密钥，见下一节。

### 查看远程 Magpie

1. 在 Magpie 所在电脑开启「Settings → Network and sharing → Share on local network」（设置中的网络共享）。地址行显示其他电脑的访问地址，例如 `http://192.0.2.10:3425`。
2. 为插件创建密钥：`magpie gateway-key add orca --read-only` 会打印 `sk-magpie-key-…` 形式的密钥。只读即可：面板只读取路由事件、用量与额度，而只读密钥不能产生任何调用。
3. 远程 **Web URL** 同样可选：`magpie web --lan` 把网页共享到局域网（任何拿到链接的人都能修改设置；`--tls-cert`/`--tls-key` 可启用 HTTPS），并打印自己的 `?k=…` 链接。作为服务运行时 `magpie daemon status` 打印链接；Docker 部署从 `docker logs magpie` 读取 `k`。
4. 在 Orca 所在电脑，把 **Gateway URL** 填为带密钥的地址，例如 `http://192.0.2.10:3425/?gateway_key=sk-magpie-key-…`，把带 `?k=…` 的链接填为 Web URL。保存后每个密钥分别转入 Orca 的加密存储。
5. 远程网关或带反代路径的网关读取 Magpie API 开放的路由事件，而非完整 trace：面板显示的是网关返回的数据。

### 地址与密钥

- **Gateway URL** 是面板读取数据（`/v1/magpie/…`）的地址；**Web URL** 只是「在浏览器打开」的目标页面，不填不影响面板。
- Web URL 中的 **Web Key**（`?k=…`）用于浏览器登录 Magpie 网页；Gateway URL 中的 **Gateway Key**（`?gateway_key=…`）用于面板的 HTTP 读取。入口不同、凭据不同，互不替代。
- 回环网关（`127.0.0.1`、`localhost`、`[::1]`，且无反代路径）无需密钥并显示完整 trace；远程或反代网关需要在共享网关上创建的 Gateway Key，且只显示其开放的路由事件。

**配置与使用**一节说明表单细节。

## 配置与使用

在面板顶部打开「管理实例」，填写名称和 **Gateway URL**，例如 `http://127.0.0.1:3425`。网关需要密钥时可附 `?gateway_key=…`，侧栏通过 `Authorization: Bearer` 请求头使用该密钥。跨机读取需要获准共享的网关。

「在浏览器打开」使用选填的 **Web URL**，例如 `http://127.0.0.1:3430`。网页登录需要密钥时可附 `?k=…`。两个地址都支持 HTTP、HTTPS、反代路径和普通查询参数。编辑同一地址时可省略已保存的密钥。修改地址只解绑该地址的密钥，清空 Web URL 会一起清除 Web Key。旧实例保留各自已保存的地址和密钥，可在表单里分别检查。

直连本机回环网关可读取完整实时 trace。远程网关和带反代路径的网关读取 Magpie 开放的路由事件，详情取决于网关返回的数据。底栏「用量」显示当前实例的汇总、趋势和排行，支持按时段、供应商和网关提供的电脑列表筛选。

本机网关提供来源信息时，实时路由图按来源电脑和 Agent 宿主区分请求。在「请求历史」中展开一条请求，可查看网关记录的请求档位、发送档位和供应商确认的实际档位。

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
