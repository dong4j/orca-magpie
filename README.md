# Magpie Router (Unofficial)

English · [简体中文](README.zh-CN.md)

View Magpie’s live routing, request history, and gateway usage in Orca’s native right sidebar. Switch between configured gateway instances without leaving Orca. This independently maintained plugin uses the Magpie v0.1.4916 interface and requires **Orca 1.4.287 or later**.


> Independent community plugin. Not affiliated with, endorsed by, or an official product of Magpie or Orca.

## Installation

Enable plugins in Orca Settings, then run

```sh
orca plugin install dong4j/orca-magpie --json
```

Orca selects the latest version tag, or the default branch if there are no version tags. To install a particular revision, append `@<tag-or-commit>` to `dong4j/orca-magpie`. The two address fields described below require a revision that includes them.

On the first install, Orca returns `approval_required`. Review the publisher and the permissions below, then run the approval command in `error.data.command`. Open the panel from the right sidebar or run

```sh
orca plugin open dong4j.magpie-router --panel magpie-router --json
```

## Quick start

First decide where Magpie runs: on this computer, or on another one. Commands, flags, and default ports can differ between Magpie versions and deployments, so check `magpie <command> --help` and [Magpie’s sharing docs](https://usemagpie.ai/docs/remote) instead of assuming the steps match your build, and use the address Magpie itself prints.

### View Magpie on this computer

1. Start Magpie: the desktop app or `magpie serve` runs the gateway, `magpie tui` while it is open. The default address is `http://127.0.0.1:3425`; a custom `--addr` or `MAGPIE_ADDR` moves it. `magpie healthcheck` exits 0 when the gateway answers.
2. The **Web URL** is optional. To use **Open in browser**, run `magpie web`: it prints a link like `http://127.0.0.1:3430/?k=<web-key>`. The `k` value is the web sign-in key, new on each run unless `MAGPIE_WEB_KEY` keeps one. Sitting at the desktop app’s own window, you can leave the Web URL empty.
3. In **Manage instances**, enter `http://127.0.0.1:3425` as the **Gateway URL** — loopback needs no Gateway Key — and, if you use the web page, the `?k=…` link as the **Web URL**.
4. A direct loopback gateway exposes the full live trace. A proxy or tunnel in front of the gateway on this computer counts as remote and then needs a key, like the next section.

### View a remote Magpie

1. On the Magpie computer, turn on **Settings → Network and sharing → Share on local network**. The Address row shows where other computers reach it, for example `http://192.0.2.10:3425`.
2. Make a key for the plugin: `magpie gateway-key add orca --read-only` prints an `sk-magpie-key-…` value. Read-only is enough, because the panel only reads routing events, usage, and quotas, and a read-only key can spend nothing.
3. The remote **Web URL** is optional too: `magpie web --lan` serves the page to the network (anyone with the link can change settings; `--tls-cert`/`--tls-key` serves HTTPS) and prints its own `?k=…` link. As a service, `magpie daemon status` prints the link; in Docker, take `k` from `docker logs magpie`.
4. On the Orca computer, enter the Gateway URL with the key, for example `http://192.0.2.10:3425/?gateway_key=sk-magpie-key-…`, and the `?k=…` link as the Web URL. Saving moves each key into Orca’s encrypted secret store.
5. A remote gateway, or one under a reverse-proxy path, reads the routing events Magpie’s API exposes instead of the full trace: the panel shows what the gateway reports.

### Addresses and keys

- The **Gateway URL** is what the panel reads (`/v1/magpie/…`). The **Web URL** is only the page **Open in browser** opens; without it, the panel still works.
- The **Web Key** in `?k=…` signs a browser into Magpie’s page; the **Gateway Key** in `?gateway_key=…` authorizes the panel’s HTTP reads. Different doors, different credentials — neither substitutes for the other.
- A loopback gateway (`127.0.0.1`, `localhost`, `[::1]`, no reverse-proxy path) needs no key and shows the full trace. A remote or reverse-proxied gateway needs a Gateway Key from a shared gateway and shows the routing events it exposes.

**Configuration and usage** below details the form.

## Configuration and usage

Open **Manage instances** at the top of the panel and enter a name and a **Gateway URL**, for example `http://127.0.0.1:3425`. Add `?gateway_key=…` if the gateway requires a key. The sidebar uses that key in the `Authorization: Bearer` header. Remote reads require a gateway configured for sharing.

The optional **Web URL**, for example `http://127.0.0.1:3430`, is used by **Open in browser**. Add `?k=…` if the web interface requires a sign-in key. Both fields support HTTP, HTTPS, reverse-proxy paths, and ordinary query parameters. You can omit saved keys when editing the same addresses. Changing an address unbinds its own key. Clearing the Web URL also clears its key. Existing instances keep their saved addresses and keys. Open the form to review each field.

Direct loopback gateways expose the full live trace. Remote gateways and gateways under a reverse-proxy path use the routing events available through Magpie’s API. The **Usage** tab shows totals, trends, and rankings for the selected instance, with filters for period, provider, and computers when the gateway reports them.

The live graph separates requests by source computer and agent host when a local Magpie gateway reports them. In **Request history**, expand a request to see each attempt's requested, sent and confirmed service tiers when available.

The panel follows Orca’s interface language. All Chinese locales use Simplified Chinese. Other locales use English.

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
