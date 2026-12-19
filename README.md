# AlphAI News for Profitmaker

A standalone widget for the React client in [Profitmaker](https://github.com/suenot/profitmaker). Assign it to a chart group to see up to eight recent stories about the selected crypto asset. Each headline opens the publisher's article. The publication times and the time of the brief are shown in UTC.

Built by a maintainer of [AlphAI](https://alphai.io). This is an independent integration targeting Profitmaker's v1 module API.

## Install from source

Use a working local Profitmaker checkout with its server and database configured. The module needs Bun, Node 24 and the SDK workspace in that checkout. Tested against [Profitmaker 3.14.0 at b9270c9](https://github.com/suenot/profitmaker/commit/b9270c942d3fcfc169dcfcd10cbe7000f75ce7eb). It has no npm release.

From the Profitmaker root, install the host dependencies before adding the module. The host already includes the build and test dependencies.

```sh
bun install --frozen-lockfile
git clone https://github.com/makeev/profitmaker-module-alphai-news.git modules/alphai-news
(cd modules/alphai-news && bun run typecheck && bun run test)
```

The test script runs the backend checks, builds both bundles and exercises the built widget in jsdom. No live key is needed. To rebuild alone, run `bun run build` inside the module. Adding a local workspace can change the host lockfile on a subsequent install. Keep those local workspace changes out of upstream PRs.

## Start the widget

1. Obtain your own [AlphAI API key](https://alphai.io/developers). Set `ALPHAI_API_KEY` in the **Profitmaker server** environment using your usual secret manager. Keep it out of client settings, build variables, shell history and Git.
2. In the server shell, from the Profitmaker root, set the module path and launch the server. If other development modules are already configured, append this absolute path with a colon separator.
3. Start the client in a second shell with `bun dev`. Connect it to that Profitmaker server and sign in. Add **Modules → AlphAI News** from the workspace menu and assign it to the same group as a chart.

```sh
export PROFITMAKER_DEV_MODULES="$PWD/modules/alphai-news"
bun server:dev
```

## What leaves the terminal

The widget uses the host's authenticated fetch for `/api/modules/alphai-news/brief`. The backend requests `https://api.alphai.io/api/news/brief/` with the normalized ticker, a 24-hour window and a limit of eight. Only the server sends the AlphAI Bearer key. The module requests the network permission and does not read positions, balances or exchange credentials. The server key and quota are shared by users of this installation. Use a trusted personal server for evaluation.

| Group symbol | News ticker |
| --- | --- |
| `BTCUSDT`, `BTC/USDT`, `BTC/USDT:USDT` | `BTC-USD` |
| `ETH/USDC`, `ETH/USD` | `ETH-USD` |
| Bare tickers, other quotes or unrecognized formats | No request |

News is about the base asset. USD, USDT and USDC pairs share one brief. Spot and perpetual contracts use the same coverage. There is no exchange-specific filter. A ticker can be unsupported, and an empty brief only means there were no matching events in that ranked selection. The widget uses the `events` section and groups entries by `story_id`.

## Refresh and limits

A selection change loads its brief after a short debounce. There is no background polling. The server keeps up to 100 briefs in memory and reuses a brief for 15 minutes. **Refresh** can fetch a new one after one minute. Concurrent requests for the same asset share one call. A 429 pauses upstream requests for the indicated wait. If a refresh fails, the previous brief stays visible with its timestamp and a warning.

The [free plan](https://alphai.io/terms) allows personal evaluation at 20 requests per minute and 100 per day. Changing assets frequently can consume the allowance. Review the terms before offering the data to other users.

The code is licensed under MIT. This license covers the module code only. Provider data and the host application retain their own terms.
