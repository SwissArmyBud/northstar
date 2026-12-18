# Northstar

A decidedly non-cloud, 100% spec/[vibe-coded](https://en.wikipedia.org/wiki/Vibe_coding) family office investment tracking suite. Highly modular design and functional financial units to support the use of an AI agent and coding harness for implementing real-time changes when new application features are required.

## Concept

See the [spec](docs/software-spec.md) - **Northstar** is meant to provide answers to family offices when cross-account holdings complicate financial monitoring or planning tasks. 

![Overview: consolidated value, income, value over time against the S&P 500, DJIA and Russell 2000, and trailing performance](docs/img/screenshot-overview-main.png)

*The Overview, using the example data in `data/`: consolidated value from the latest Stifel statement, a value-over-time chart with index benchmarks rebased to the first statement shown, and trailing total return.*

## Layout

- `backend/` — Fastify + Drizzle (PostgreSQL) + Zod API, TypeScript
- `frontend/` — Preact + Vite UI, TypeScript
- `docker-compose.yml` — Postgres, backend, frontend (nginx)

## Run everything in Docker

```sh
docker compose up -d --build
```

- UI: http://127.0.0.1:8080
- API: http://127.0.0.1:3000/api/health
- Postgres: `127.0.0.1:5433` (override with `DB_PORT`)

## Data imports (Stifel)

Northstar is built Stifel-first: the importers read **Stifel's "My Holdings" and "My Activity" CSV exports**, and that is the only custodian format supported today. The rest of the system (storage, valuation, market data, groups, performance) doesn't depend on Stifel, because imports go through custodian adapters; other custodians can be added as adapters (see *Other custodians* below).

On startup the backend applies DB migrations, then imports CSVs from the data folder (`./data`, mounted read-only at `/data` in Docker; `DATA_DIR` to override, `IMPORT_ON_STARTUP=false` to disable):

- `data/statements/MyHoldings-MM-DD-YY.csv` — Stifel holdings export (adapter `stifel-holdings-v1`): position snapshots; as-of date comes from the file name. One statement per account per date; a second one for the same date is rejected, never overwritten. Cash sweep rows ("Cash and Equivalents" / "Cash Product", no Symbol/CUSIP/Quantity/Price) are stored as cash balances identified by their description: amount only, no invented quantity or price. They count at face value in calculated values and are held flat in performance figures.
- `data/activity/MyActivity-MM-DD-YY.csv` — Stifel activity export (adapter `stifel-activity-v1`): transactions. Rows older than the newest transaction date already in the DB are skipped; rows on that date are imported unless already present (dedupe by source `Id`, or a content hash when there is none). The cutoff is global across accounts because Stifel exports are consolidated (every account in every file).
- `data/taxlots/MyUnrealizedTaxLots-MM-DD-YY.csv` — Stifel unrealized gain/loss export (adapter `stifel-taxlots-v1`): open tax lots with cost basis, open date and holding term; as-of date comes from the file name. Each file is a full snapshot and only the newest one is used. One snapshot per date, never overwritten. Unrealized gain/loss on the Overview and group pages is the holding's reported market value (latest statement) minus the lots' cost basis. A holding whose lots don't add up to the statement quantity, within rounding of 0.1 units or $1 (whichever allows more; a buy or sell in between is larger), shows "lots differ" and is left out of the totals, as is a holding with no lots ("no basis"); the totals name what they leave out. The file's own price, market value and gain columns are stored but not used.

Files are tracked by SHA-256, so unchanged files are never re-imported. Each file commits atomically; any invalid row fails the whole file (see the Imports table in the UI). `POST /api/imports/scan` rescans without restarting.

To replace an imported file (e.g. a corrected re-export for the same dates), click **Remove** on its row on the Imports page (`DELETE /api/imports/:id`), then **Rescan data folder**. Removal deletes the statements/positions, transactions or tax lots that import created; the history row is kept, marked "removed".

### What is Stifel-specific

Users should know where Stifel's conventions show through:

- **File names and columns:** files are recognized by their `MyHoldings-` / `MyActivity-` / `MyUnrealizedTaxLots-` names and required Stifel column headers; a file no adapter recognizes is listed on the Imports page as failed ("no adapter recognizes this file").
- **Security types** come from Stifel's product type labels (e.g. "Common Stock", "Exchange Traded Funds", "Mutual Funds", "UIT", "Cash Product").
- **Cash** is Stifel's sweep rows (see above), and **preferred tickers** use Stifel's notation (`WFC'L`), which is translated for market data.
- **Reported values** (statement prices, market values, estimated annual income) are Stifel's own figures, and the UI labels them as such ("Reported values from the Stifel statement", "Stifel estimate").

### Other custodians

Each format is an adapter in `backend/src/imports/adapters/` that recognizes its files (`matches(fileName, header)`) and turns rows into the common position or transaction records (`StatementAdapter` / `ActivityAdapter` / `TaxLotAdapter` in `backend/src/imports/types.ts`). Adding a custodian means writing its adapters and registering them in `ADAPTERS` in `runner.ts`; everything downstream works unchanged. Two things would need revisiting for a second custodian alongside Stifel: the global activity cutoff above (it assumes one consolidated source, so it would need to be per source) and the Stifel wording in the UI.

## Market data

Daily prices and distributions for held securities come from three sources. Each security is matched to one of them, its history is stored locally, and calculated values, performance figures and charts use that stored history. Everything downstream reads only that stored history, never a source directly, so sources can be added without changing valuation, performance or charts (see *Adding a data source*).

| Source | Covers | Matched by | Sent to the source |
|---|---|---|---|
| **Alpaca** | Stocks, ETFs, preferreds; also the Research tab and the benchmark ETFs | CUSIP, then statement ticker (automatic) | CUSIPs and tickers |
| **Tiingo** | Mutual funds | Statement ticker (automatic) | Tickers |
| **First Trust** | First Trust UITs | CUSIP → fund id, mapped by hand in config | Fund ids |

Securities none of them cover (other UITs, bonds) are valued at their statement price and left out of performance figures (listed under the table); the Imports page marks them **not on Alpaca**. Cash has no market data and counts at face value.

### Setup

`cp data/config.example.json data/config.json` (git-ignored) and fill in what you use. Only Alpaca is required; Tiingo and First Trust are optional. The file is read per request, so no restart is needed.

```json
{
  "alpaca": { "keyId": "…", "secretKey": "…" },
  "tiingo": { "apiToken": "…" },
  "firstTrust": { "30346N158": 20711 }
}
```

Credentials can also come from the environment: `ALPACA_KEY_ID` / `ALPACA_SECRET_KEY`, `TIINGO_API_TOKEN`.

### How a security is matched

Every held security except cash is matched once, in this order, and the match is stored and shown on the Imports page (e.g. "Alpaca: WFC.PRL", "First Trust: FNUELX"):

1. **First Trust mapping** — its CUSIP is listed under `firstTrust` in config (an explicit mapping wins).
2. **Alpaca by CUSIP** — Alpaca's asset lookup (the trading API, same keys).
3. **Alpaca by ticker** — the statement ticker, converting Stifel's preferred notation (`WFC'L` → `WFC.PRL`).
4. **Tiingo by ticker** — only if a Tiingo token is configured (Tiingo has no CUSIP lookup).
5. Otherwise **not on Alpaca**: statement price only.

**Refresh history** on the Imports page matches every security again and re-downloads its full history window, overwriting the stored closes.

### Alpaca

A free Alpaca account and API key. Besides stored history for stocks, ETFs and preferreds, Alpaca serves the Research tab (quotes, daily history, corporate actions, Alpaca-listed securities only) and the benchmark ETFs (SPY, DIA, IWM).

![Research tab: current price, price change by period, daily close chart, dividends and splits for DGRO](docs/img/screenshot-research.png)

*The Research tab for DGRO, one of the held ETFs. Only the looked-up symbol is sent to Alpaca.*

Free-plan behaviour: current price tries the 15-minute-delayed consolidated feed, falling back to IEX (real-time, single exchange); daily history uses the consolidated feed (falls back to IEX). Research responses are cached for 5 minutes. All Alpaca calls share one throttle; a 429 waits for the reset and retries. Corporate actions whose CUSIP differs from the security's are skipped and flagged (possible ticker reuse).

Optional `alpaca` settings:

| Key | Default | Meaning |
|---|---|---|
| `historyYears` | `5` | Rolling history depth to store (applies to Tiingo and First Trust too) |
| `historyStart` | — | Fixed start date (`YYYY-MM-DD`); overrides `historyYears` |
| `requestsPerMinute` | `150` | Throttle (Basic plan limit is 200) |

Moving the start earlier backfills the gap on the next sync.

### Tiingo (mutual funds)

A free Tiingo account and API token. Gives daily NAV plus distributions (`divCash`) and splits. Only tried for securities Alpaca doesn't list. The free plan allows 50 requests/hour and 1,000/day; the sync stays under `tiingo.requestsPerHour` (default 45). If the limit is hit anyway, that security shows an error and is retried on its next sync.

### First Trust (UITs)

Read from First Trust's public trust pages (ftportfolios.com): daily NAV from the price history page, distributions from the distributions page. There is no API and no automatic lookup, so each trust is mapped by hand under `firstTrust`: CUSIP → fund id (the `fundid` in the trust's page URL, e.g. `…/dpsummary.aspx?fundid=20667`). Trusts mature and roll into new series with new CUSIPs: add a line for the new series (the matured one can stay). A new mapping is picked up on that security's next sync (**Sync now** on the Imports page, or the hourly check).

- **Price:** NAV (what units redeem at) is the stored close; the public offer price is not used.
- **Distributions:** income plus any principal per unit, stored as cash dividends with the record date as the ex-date. Amounts are estimates until the record date, so later ones are picked up after it.
- **Terminated trusts:** First Trust marks a matured trust "(Terminated)". Its last NAV is final, and the principal paid out at termination is stored separately, not as a dividend, so total return doesn't count the trust's value twice (any income in that last payment still counts). The Imports page shows a warning that the trust has terminated, and the sync stops asking First Trust about it.
- **Requests:** at most one check per trading day per trust, one request a second: the months not yet stored (the first sync reads the trust's whole life, one request per month) plus the distributions page.
- **Safety:** the sync checks that the page lists the security's CUSIP, so a wrong fund id is an error, not someone else's prices. If First Trust changes its pages, the parsers fail and the security shows an error on the Imports page instead of storing bad numbers; values then use the last stored NAV.

### Sync

- **When:** as soon as an import identifies a new security, on startup, and hourly for anything last synced over 6 hours ago. The Overview shows a "syncing" badge while it runs; progress, per-security detail and the **Sync now** / **Refresh history** buttons are on the Imports page.
- **What:** raw (unadjusted) daily closes for completed sessions only (`market_prices`), plus dividends, splits and UIT termination payouts (`corporate_actions`). A NAV posted this evening is stored on the next day's sync, so every source and the benchmarks end on the same date. Holdings are valued with raw closes; charts use split-adjusted closes derived from stored splits.

### Adding a data source

New connectors (another fund family's site, a paid price feed, a bond pricing service) plug in at the sync layer. Unlike import adapters there is no registry yet; a source is wired in by hand:

1. **Client** — a module in `backend/src/marketdata/` (like `tiingo.ts` or `firsttrust.ts`) that fetches daily prices and distributions, with its own rate limit and its own config section in `data/config.json`. It should send only public identifiers (tickers, CUSIPs, fund ids).
2. **Matching** — add the source to `MarketSource` / `SOURCE_LABEL` in `sync.ts` and to `resolveMarketSymbol`, at the right place in the match order (an explicit config mapping first, automatic lookups after).
3. **Storing** — a `syncFrom…` function that writes raw daily closes to `market_prices` (completed sessions only, `feed` = the source name) and distributions/splits to `corporate_actions` (`source` = the source name, a stable `source_id` per event). That's the whole contract: once the rows are there, valuation, performance, benchmarks and charts use them like any other source.
4. **UI labels** — the source name in `SOURCE_LABEL` in `frontend/src/pages/Imports.tsx` and `Holdings.tsx`; leave it out of the Research tab, which is Alpaca-only.

Parse defensively: if a response isn't what's expected, fail the security (it shows an error on the Imports page and keeps its last stored price) rather than store questionable numbers.

## Investment groups

Groups are a `groups` list in `data/config.json`; edits apply on the next page load.

```json
"groups": [
  { "name": "Income", "description": "Dividend payers", "targetPct": 40, "securities": ["VYM", "SCHD"] },
  { "name": "Growth", "targetPct": 60, "securities": ["VIG", "DGRO"] },
  { "name": "Strategy", "targetPct": 20, "securities": ["WFC'L", "30346N158"] },
  { "name": "Cash", "targetPct": 10, "cash": true, "securities": [] }
]
```

- Each security belongs to at most one group, listed by ticker or CUSIP (case-insensitive). Cash balances have neither, so one group can claim all of them with `"cash": true`. Anything not listed is **Unassigned**, so group totals always add up to the consolidated total.
- The mapping has no dates: the current mapping applies to all history, so moving a security restates past group values too.
- `description` and `targetPct` (0–100) are optional; with a target, the Groups page shows the difference from it in percentage points.
- A security in two groups, a duplicate group name or a group called "Unassigned" is an error: the mapping is not applied (everything shows as Unassigned) and the error is shown on the Groups page and the Overview. Listing a ticker you don't hold yet is only a warning.

![Overview Groups and Holdings tables: market value, share against target, income and estimated yield per group and per holding](docs/img/screenshot-overview-holdings.png)

*Groups and holdings on the Overview: each group's share against its target, and each holding's reported value alongside its value at the latest market close.*

![Income group page: market value, share of portfolio, value over time, performance against benchmarks, holdings and income by month](docs/img/screenshot-groups.png)

*A group's own page (Income): its value over time, performance against the benchmarks, holdings with their individual returns, and income by month.*

## Trade calculator

A what-if page: enter buys and sells (shares or dollars) and see each account's cash before and after. It warns when an account would overspend its cash or sell more than it holds. Sells fund buys in the same account only.

- Cash and quantities come from the latest statement, so later trades aren't reflected. Fees, tax and settlement timing aren't included.
- Prices fill in from the latest stored close, or the statement price when there is none. Tickers you don't hold are looked up through Alpaca (only the ticker is sent). Any price can be overwritten.
- **Gain/loss on sells** is proceeds minus the cost basis of the tax lots sold, oldest first, split into long and short term as reported in the lot file. A sale the lots don't cover gets no figure. It's an estimate, not a tax calculation.
- **Download trades** saves a plain text list, sells then buys: last 4 of the account, description, ticker (CUSIP if there is none), shares or dollars, and approximate total. Unfinished trades are left out.
- Nothing is saved in the app: the trades stay in the browser and are cleared when you leave the page.

## Tests

```sh
cd backend && npm test
cd frontend && node --test "test/**/*.test.ts"    # trade calculator arithmetic
```

## Local development

```sh
docker compose up -d db
cd backend && npm install && npm run dev     # http://127.0.0.1:3000
cd frontend && npm install && npm run dev    # http://127.0.0.1:5173, proxies /api to :3000
```

Stop the `backend` container first (`docker compose stop backend`) or run the dev backend on another port (`PORT=3100`, with `API_URL=http://127.0.0.1:3100` for Vite).

### Performance

The Groups page shows trailing 30/90/180/360-day total return for the consolidated portfolio and each group (each group page breaks it down by security). It is the return of the **current holdings** (latest statement quantities) at split-adjusted daily closes, plus cash dividends with ex-dates in the period (not reinvested), value-weighted. It is not adjusted for trades during the period. A security with no market data, or no close within 7 days of a period's start, is left out of that period and listed under the table.

Benchmark lines show the S&P 500, DJIA and Russell 2000 through the ETFs that track them (SPY, DIA, IWM; Alpaca has no index data), on the same total-return basis and end date. They are fetched from Alpaca when a performance panel loads and cached for 6 hours; they are not stored or treated as holdings. The Overview's Value over time chart shows the same three ETFs on the statement dates, rebased to the portfolio's value on the first date that has a close (one dollar axis; price only). A statement date uses that day's close, or the last close up to 4 days earlier (weekends, holidays); later than that it is a gap.
