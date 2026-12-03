# Magpie 路由

在 Orca 1.4.287 的原生右侧栏运行 Magpie v0.1.4916 的 Routing 页，支持切换 Studio、MBP 等已配置实例。HTML 资源由 Orca 的隔离 frame 本地加载，访问网关的只有 Node worker。

## 本机加载

在 `magpie-router` 目录运行以下命令。Orca 若返回 `approval_required`，先核对它列出的 Node worker、插件专属存储和加密 secrets 权限，再执行 `error.data.command` 给出的批准命令。

```sh
orca plugin dev load . --json
orca plugin open local.magpie-router --panel magpie-router --json
```

实例支持 HTTP、HTTPS 和反向代理路径。在 URL 中以 `?gateway_key=…` 提交网关密钥，以 `?k=…` 提交 Magpie Web 登录链接。Orca 分开加密保存密钥，编辑时只显示地址，同一地址省略密钥可继续使用已有凭据。修改网关地址会解除原网关密钥的绑定。Magpie Web Key 仅用于网页登录，跨机读取路由需要获准共享的网关及 Gateway Key。使用面板中的官方页面入口时，浏览器负责 Magpie 登录。

实例选择和管理在顶部，路由区段导航常驻底部。原生侧栏的图标使用 Magpie 官方小尺寸轮廓（本地 `src/routing/vendor/icons/magpie.svg`），将相同曲线写为 Orca 支持的单色填充路径。

本机直连回环读取完整实时 trace。其他地址读取官方路由事件。远程事件只报告已观察的供应商和尝试，网关不会提供完整候选、账号、决策理由、会话或回放数据。底栏「用量」显示当前实例网关返回的汇总、趋势与排行，其覆盖范围取决于网关和密钥权限。「在浏览器打开」使用实例已配置的 Magpie Web 登录链接。往日完整历史、报文、归档和控制写操作在面板中标出限制。

## 检查

```sh
orca plugin validate . --json
orca plugin check . --json
orca plugin test . --json
orca plugin shot local.magpie-router --panel magpie-router --json
```

两类网关协议和实例切换由临时回环 HTTP fixtures 验证。原版固定为 `v0.1.4916` (`423341cc2d30290c32a1d0dcf4af9bb70e5208a4`)。`src/routing/vendor` 保留上游源码、静态图标、MIT 许可和第三方声明。Routing `client.js` 改动集中在宿主挂载、缺数据状态和只读交互。`app.js` 不启动原版窗口导航，独立页面入口保留为官方链接。

[Magpie Stats API](https://usemagpie.ai/docs/remote#api) · [上游 Routing](https://github.com/yetone/magpie/blob/v0.1.4916/internal/gui/assets/plugins/routing/client.js) · [Orca HTML 面板协议](https://github.com/stablyai/orca/blob/v1.4.287/docs/reference/plugin-authoring.md#files-and-assets)
