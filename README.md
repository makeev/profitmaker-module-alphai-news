# AlphAI News for Profitmaker

Assign this widget to a chart group in the [Profitmaker](https://github.com/suenot/profitmaker) SolidJS terminal. It shows up to eight stories about the selected crypto asset from the last 24 hours. Headlines link to the original publishers. The brief and article timestamps are in UTC.

Built by a maintainer of [AlphAI](https://alphai.io). This independent module uses [Profitmaker SDK 2](https://github.com/suenot/profitmaker/blob/71cb111c3c03763080e81100f58864e6b582c995/docs/modules.md#frontend-modules-for-the-solidjs-terminal-sdk-2). It requires the SolidJS client in `packages/web`. The legacy React client cannot load this build.

## Build from source

Use Node 24, Bun 1.4.5 and a local Profitmaker checkout. This module uses the SDK and dependencies from the host workspace. It has no npm release.

1. From the Profitmaker root, run `bun install --frozen-lockfile` before adding the module.
2. Place this source tree at `modules/alphai-news` so that `modules/alphai-news/package.json` contains the manifest.
3. Run the checks from the Profitmaker root.

```sh
cd modules/alphai-news
bun run typecheck
bun run test
```

The test command runs the backend tests, builds both bundles and mounts the built frontend in jsdom. All requests use fixtures. No API key is needed. To rebuild alone, run `bun run build` inside the module. Installing dependencies again after adding the module can change the host lockfile.

The frontend exports one SDK 2 module with the widget type `alphai-news.brief`. It uses the DOM directly. The SDK's backend types still reference `@types/react`. The manifest format stays at version 1 and `minTerminalApi` requires `>=2.0.0`.

## Load the widget

Use a trusted personal Profitmaker server. Every signed-in user of that server shares the same AlphAI key and quota.

1. Set `ALPHAI_API_KEY` in the **Profitmaker server** environment using your usual secret manager. Get your own key from [AlphAI](https://alphai.io/developers). Keep it out of client settings, build variables, shell history and Git.
2. With the server and database configured, run the following from the Profitmaker root. If you already load other development modules, append the absolute path to the colon-separated list.

```sh
export PROFITMAKER_DEV_MODULES="$PWD/modules/alphai-news"
bun run server:dev
```

3. In a separate shell, start the SolidJS client from the Profitmaker root. On 3.48.0 the root `dev` script starts the React client, so select the web package explicitly.

```sh
cd packages/web
bun run dev
```

4. Connect the web client to your server and sign in. Right-click the workspace, choose **Modules → AlphAI News** and assign it to the chart's group. If it is missing, check the Module Store for a loading error.

The development path works on [3.48.0](https://github.com/suenot/profitmaker/commit/71cb111c3c03763080e81100f58864e6b582c995) with SDK 2.0.0 and [3.55.0](https://github.com/suenot/profitmaker/commit/76bdbec8f8743d53fc8a763a74680bbf7eea7fcd) with SDK 2.1.0. Tests used the module host and server routes with fixture sessions and news responses. The 3.48.0 server's npm installer still checks the older 1.0.0 API.

## What leaves the terminal

The widget calls `ctx.fetch('/brief?symbol=…', { signal })`. Profitmaker adds the module prefix `/api/modules/alphai-news` and the user's sign-in. Only the server sends the AlphAI Bearer key to `https://api.alphai.io/api/news/brief/`, with one normalized ticker, `hours=24` and `limit=8`. The module requests only the network permission. It reads no positions, balances or exchange credentials.

| Group symbol | News ticker |
| --- | --- |
| `BTCUSDT`, `BTC/USDT`, `BTC/USDT:USDT` | `BTC-USD` |
| `ETHUSDT`, `ETH/USDC`, `ETH/USD` | `ETH-USD` |
| Bare tickers, other quotes or unrecognized formats | No request |

News is about the base asset. USD, USDT and USDC pairs share one brief. Spot and perpetual contracts use the same coverage. There is no exchange-specific filter. A ticker can be unsupported, and an empty brief only means there were no matching events in that ranked selection. The widget uses the `events` section and groups entries by `story_id`. The 24-hour window uses publication time and ends when AlphAI generates the brief.

## Refresh and limits

The group subscription sends the current selection on mount. After 300 ms with the same selection, the widget loads its brief. There is no background polling. Switching or clearing the instrument removes the old stories and errors immediately. Profitmaker aborts the browser request when the group changes or the widget closes. A shared server request can still finish and populate the cache.

The server keeps up to 100 briefs in memory and reuses a brief for 15 minutes. **Refresh** can fetch a new one after one minute. Concurrent requests for the same asset share one call. A 429 pauses upstream requests for the indicated wait. If a refresh fails, the same asset's previous brief stays visible with its timestamp and a warning.

The [free plan](https://alphai.io/terms) allows personal evaluation at 20 requests per minute and 100 per day. Changing assets frequently can consume the allowance. Review the terms before offering the data to other users.

The code is licensed under MIT. This license covers the module code only. Provider data and the host application retain their own terms.
