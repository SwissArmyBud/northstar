# Family Office Investment Tracking & Planning — Technical Specification

**Status:** Initial implementation specification
**Audience:** Coding agent / engineering team
**Purpose:** Internal family-office app for consolidated investment visibility, historical tracking, income analysis, and trade planning.

---

## 1. Purpose and scope

A localhost web application that sits above one or more trust-manager/custodian platforms. It imports, normalizes, and presents their records for decision support. External statements remain the authoritative source for balances and positions.

Scale is modest: tens of holdings per account, a few accounts and groups, several years of history. Optimize for correctness and maintainability. No quant research — this is data sources and views.

**In scope:** multiple accounts; analytical investment groups (may span accounts); equities, ETFs, preferreds, fixed income, cash equivalents; statement snapshots; transaction and income history; daily market prices; portfolio and income reporting; proposed trades.

**Non-goals:** fiduciary/trust accounting, custody or order execution, tax preparation or authoritative tax lots, general ledger, real-time or high-frequency data, derivatives pricing/Monte Carlo/backtesting, legal ownership determinations. Never submit orders to brokers.

## 2. Resolved operator decisions

- **Ingestion:** statements are read from a local directory, which also holds a configuration file (app config, API tokens, group mappings).
- **Group allocation:** positions are assigned to groups by operator mapping in that config. Groups may span multiple accounts.
- **Currency:** USD only. No currency fields or conversion.
- **Benchmarks:** S&P 500, DJIA, Russell 2000.
- **Cost basis:** sourced from statements only.
- **Access/hosting:** single user, localhost only, no auth or roles. PostgreSQL runs in a local container; no hosted backup environment.

## 3. Technology stack

| Layer | Technology |
|---|---|
| Language / runtime | TypeScript on current Node.js LTS |
| API | Fastify |
| Database | PostgreSQL via Drizzle ORM (raw SQL where useful) |
| Validation | Zod |
| Frontend | Preact + TypeScript |
| Charts | Apache ECharts |
| Decimals | decimal.js (or equivalent) |
| Deployment | Docker Compose on localhost |

Modular monolith. No microservices, Redis, Kafka, separate analytics DB, or Python services. Frontend and backend may share domain types and Zod schemas; keep DB types distinct from domain types.

## 4. Domain model

### 4.1 Accounts
Externally administered account: ID, display name, external account identifier, type, optional metadata.

### 4.2 Investment groups
Analytical groupings (e.g. Income, Growth, Real Assets, Cash Reserves), not legal accounts: ID, name, description, status, optional target allocation, optional benchmark, account/position mapping. One account may hold several groups and a group may span accounts. Mapping must never double-count a position in consolidated totals.

### 4.3 Instruments
Types: common stock, ETF/mutual fund, preferred, bond, money market, cash, other. Fields: ID, name, type, nullable external identifiers (ticker, CUSIP, ISIN, FIGI), metadata. Ticker is not a unique identity — support ticker changes, reuse, and securities without tickers. Prefer stable identifiers.

### 4.4 Transactions and income
Types: buy, sell, deposit, withdrawal, transfer, dividend, interest, fee, reinvestment, corporate action, other.

Fields: ID, account, optional group, optional instrument, source record reference, external ID, type, trade/settlement/payment dates, quantity, price, gross amount, fees, net amount, description, import and reconciliation status, created timestamp, manual-adjustment metadata. Fields are nullable where sources omit them — preserve the original record and never fabricate values.

Income must distinguish declared, expected, received, reinvested, and accrued (if supplied). Dividends support declaration, ex, record, payment, and receipt dates; interest supports accrual period and payment date. A declared dividend is not cash received. A reinvestment must not be counted as both retained cash and a separate purchase.

### 4.5 Statement snapshots
Reported observations at an as-of date: source institution, account, date, cash balance, total value, and per-position quantity, price, market value, and cost basis. Multiple statements per account are allowed. Never overwrite snapshots with calculated values.

### 4.6 Market prices
Separate from statement valuations. Daily OHLC + volume per instrument; weekly and longer views are derived. Do not value holdings with adjusted close — keep adjusted series (for returns) distinct from unadjusted prices. The UI must show both reported and calculated values, with source and valuation date.

### 4.7 Trade plans
Proposed, unexecuted actions, stored separately from the transaction ledger and never affecting balances, holdings, income, or performance. Fields: name, description, account and/or group, instrument, buy/sell, quantity or dollar amount, assumed price, total value, notes.

## 5. Imports

Pipeline writes into canonical tables:

1. Read source file from the statements directory (or upload).
2. Parse into import records.
3. Validate required fields; flag unknown accounts/instruments.
4. Normalize to canonical form.
5. Commit accepted records in a single DB transaction.
6. Record import results.

**Adapters:** a simple interface per CSV format provided by the trust manager, covering file type/version, parsing, field mapping, account/instrument identification, and transaction-type mapping. Build only for the files actually provided; no universal extraction framework. Keep source-specific parsing out of domain logic.

## 6. Calculations

**Numerics:** PostgreSQL `NUMERIC` for all quantities and amounts; arbitrary-precision decimals in code; decimals serialized as strings in APIs. Never use JS `Number` for money, prices, quantities, or returns. No intermediate rounding; round only at display/report boundaries, with the policy documented.

**Core functions** (deterministic, unit-tested):
- Position value = quantity × selected price; cash and account totals.
- Allocation percentages and holding weights by group/account.
- Unrealized gain/loss from statement cost basis.
- Income by instrument, group, account, and period; trailing twelve months; forward estimates with stated assumptions.
- Historical value series for portfolio and holdings; benchmark comparisons.

**Performance:** never show an undefined "return." Label each metric: simple value change, TWR, MWR/IRR, income return, price return, total return, unrealized gain/loss — offered only where data quality supports it.

**Granularity:** daily prices and snapshots are sufficient; derive weekly/monthly/quarterly/annual. Keep statement dates as supplied.

## 7. User interface

- **Overview:** consolidated value, account/group summaries, cash and allocation, recent income, historical value chart.
- **Accounts:** list and detail, latest statement date/value, cash and holdings, snapshot history.
- **Groups:** holdings and cash, historical value and income, benchmark and cross-group comparison.
- **Instruments:** identifiers, positions by account/group, price history, calculated value, income history and expectations, transactions, concentration.
- **Income:** dividend/interest history, monthly/quarterly/annual and TTM summaries, clearly labeled forward estimates, breakdowns by account/group/instrument.
- **Trade planning:** create/edit proposed trades; preview cash, holdings, and allocation impact.
- **Imports:** import status and validation messages, mapped/unmapped accounts and instruments, source-record drill-down, review and acceptance.

## 8. Architecture

Modules: `accounts`, `groups`, `instruments`, `transactions`, `income`, `snapshots`, `market-data`, `imports`, `portfolio`, `trade-planning`.

Use DB transactions for imports and any multi-record financial operation. Background work (price ingestion, large-file parsing, derived calculations, income estimates, reconciliation, periodic summaries) runs as in-app tasks backed by PostgreSQL tables.

## 9. Testing

Plausible-looking financial output can still be wrong. Required unit tests with fixed, hand-verified fixtures (including fractional shares, negative cash, splits):

- Decimal arithmetic and rounding.
- Position quantity and cash movement.
- Dividend/interest classification and reinvestment.
- Parser fixtures for each source format.
- Account/group allocation reconciliation.
- Snapshot history preservation.
- Trade-plan isolation from actual data.

Do not rely on end-to-end UI tests for financial correctness.

## 10. Phases

1. **Foundation:** project setup, schema and migrations, accounts/groups/instruments, decimal utilities.
2. **Imports:** first statement and transaction adapters, account/position snapshots, import review UI.
3. **Visibility:** holdings and consolidated views, snapshot history, price ingestion, reported vs calculated values, charts.
4. **Income:** event history, summaries, TTM, forward estimates, reinvestment handling.
5. **Trade planning:** proposed trades, cash/allocation impact, current vs hypothetical comparison.
6. **Refinement:** more adapters, benchmarks, export.

Deliver a working vertical slice with one real source format before generalizing.

## 11. Acceptance criteria (first release)

1. Accounts and groups can be created.
2. A statement can be imported, reviewed, and accepted, producing account and position snapshots.
3. Transaction history can be imported and mapped to normalized activity.
4. Income events are viewable by account, group, instrument, and date.
5. Portfolio views distinguish reported from calculated values.
6. Market prices are stored and used for labeled calculated valuations.
7. Trade plans show impact without altering actual holdings or balances.
8. Calculations are decimal-safe and covered by automated tests.

## 12. Guidance for the coding agent

Before implementing: propose the initial schema and explain account/group/position allocation semantics; flag unresolved business rules instead of inventing them; get approval on the phased plan before broad architectural changes.

While implementing: prefer explicit domain models over abstraction; keep original imported data and provenance; never infer missing fields or legal/accounting facts; never overwrite source observations; keep proposed trades separate from actual activity; use migrations and reproducible fixtures; never connect to brokers or send financial data externally.

---

**Design principle:** A transparent analytical layer over externally administered accounts. Preserve facts, make calculations reproducible, label estimates and hypotheticals, and never blur reported data with calculated values.
