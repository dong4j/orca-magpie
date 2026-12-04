# Magpie Routing for Orca

English · [简体中文](README.zh-CN.md)

View Magpie’s live routing, request history, and gateway usage in Orca’s native right sidebar. Switch between configured gateway instances without leaving Orca. This independently maintained plugin uses the Magpie v0.1.4916 interface and requires **Orca 1.4.287 or later**.

![Magpie’s live routing graph, routing decisions, and request list in the Orca sidebar](assets/orca-magpie-sidebar.webp)

## Installation

Enable plugins in Orca Settings, then run

```sh
orca plugin install dong4j/orca-magpie --json
```

On the first install, Orca returns `approval_required`. Review the publisher and the permissions below, then run the approval command in `error.data.command`. Open the panel from the right sidebar or run

```sh
orca plugin open dong4j.magpie-router --panel magpie-router --json
```

## Configuration and usage

Open **Manage Instances** at the top of the panel and enter a name and an HTTP or HTTPS gateway URL. Reverse-proxy paths are supported. A single URL can include both `?k=…&gateway_key=…`. **Open in Browser** keeps `k`, the path, and other query parameters while removing `gateway_key`. The sidebar uses the Gateway Key in the `Authorization: Bearer` header for routing and usage reads. Remote reads require a gateway configured for sharing. Editing the same address can reuse stored keys. Changing the gateway address unbinds the previous Gateway Key.

Loopback gateways expose the full live trace. Other gateways expose the routing events available through Magpie’s API. The **Usage** tab shows totals, trends, and rankings for the selected instance, with filters for period, provider, and computers when the gateway reports them.

## Worker network access and Orca permissions

The HTML sidebar runs in an isolated Orca frame. It sends named requests to the Node worker through Orca. The worker sends HTTP `GET` requests only to the selected gateway address, including any configured reverse-proxy path. All of its Magpie endpoints are under `/v1/magpie/`.

- `trace` for direct loopback gateways, or `route-events/snapshot` and `route-events` for a remote snapshot and server-sent events.
- `usage/requests` for request history and usage aggregates, and `quotas` and `quotas/history` for quota data.

The worker rejects redirects. It sends the Gateway Key only in the selected gateway’s `Authorization: Bearer` header. The Web Key is used for the browser sign-in URL when you choose **Open in Browser**. The worker makes no model requests, sends no telemetry, and runs no shell commands.

- `trusted-worker` runs the Node process that reads the gateway and loads its saved credentials on behalf of the isolated sidebar.
- `storage:own` persists instance names, addresses, the selected instance, and secret references across Orca restarts. Sidebar display preferences use the frame’s local storage.
- `secrets:own` stores and retrieves the Gateway Key and the Web Key separately using Orca’s encrypted secret store. The worker also uses it to delete a key when it is replaced or its instance is removed.

## Development and testing

Run these commands from the repository root. Orca generates `.orca/types/`. Type checking requires TypeScript 5.9 and Node.js type declarations.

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

The tests use temporary loopback HTTP fixtures to exercise the gateway protocol, instance switching, and usage reads. Use a read-only instance or test data for visual checks and save validation screenshots outside the repository. When reporting an issue, include the Orca version, sidebar width, and steps to reproduce. Omit gateway addresses, keys, and account details.

Orca binds development approval to the actual directory. To migrate a checkout that still loads from `magpie-router/`, remove the old path from **Development folders**, add the repository root, and review its approval request. Orca keeps saved instances under the same `local.magpie-router` identity. GitHub installs use the separate `dong4j.magpie-router` identity.

## Sources and license

The plugin code is [MIT-licensed](LICENSE). Assets in `src/routing/vendor/` come from Magpie `v0.1.4916` (`423341cc2d30290c32a1d0dcf4af9bb70e5208a4`) and retain the [upstream MIT license](src/routing/vendor/LICENSE) and [third-party notices](src/routing/vendor/THIRD_PARTY_NOTICES). The routing interface is adapted for Orca’s host, missing-data states, and read-only interactions. Brand icons belong to their respective owners.

[Magpie Stats API](https://usemagpie.ai/docs/remote#api) · [Upstream Routing source](https://github.com/yetone/magpie/blob/v0.1.4916/internal/gui/assets/plugins/routing/client.js) · [Orca HTML panel documentation](https://github.com/stablyai/orca/blob/v1.4.287/docs/reference/plugin-authoring.md#files-and-assets)
