# Shared builder API contract — draft for team review

Status: Proposed contract v0.2 (20 Des 2026) aligned to PRD v1.7; P0 scope accepted by Ilyas, review concrete DTOs on 21 Des before cross-module coding. Existing app has browser simulation and DB schema, no verified server route implementation. Routes and types below are proposed unless already specified by [PRD](../PRD-AI-Headquarters-Tech-League-2026.md). Role/tools, job contracts and implementation interfaces are summarized below; [jobdesk](../JOBDESK-TIM.md).

## Contract artifacts and Swagger UI

- [OpenAPI 3.1.1](openapi.json) is the machine-readable draft for the HTTP boundary (39 paths, 45 operations). It specifies method, input/response schema, example, errors, session-cookie security, role/owner and priority metadata. v0.2 adds role-filtered context/insight/outcome metadata to existing HTTP responses; shared memory writes remain internal trusted services. Proposed field names, cookie, idempotency header, statuses and SSE framing need builder review; this is a design contract, with no verified route execution yet.
- [Swagger UI](swagger.html) renders the OpenAPI file as interactive documentation. Local preview uses the official Swagger UI distribution pinned at 5.36.0. The browser loads only the spec and viewer from a dedicated local folder; remote schema validation and Try it out are disabled while routes are still proposed.
- This Markdown contract remains the narrative reference for ownership, mandatory BOM, business invariants, tool/service/job contracts and the review agenda. HTTP payload and status definitions live in OpenAPI; change both documents if affected and regenerate/check consumer DTOs against the reviewed spec. Do not publish the private dataset link or secrets.

Preview locally on Windows PowerShell from the repo root:

```powershell
$preview = Join-Path $env:TEMP 'aihq-swagger-preview'
New-Item -ItemType Directory -Path $preview -Force | Out-Null
Copy-Item -LiteralPath docs/api/openapi.json,docs/api/swagger.html -Destination $preview -Force
python -m http.server 8876 --bind 127.0.0.1 --directory $preview
```

Open [Swagger UI local](http://127.0.0.1:8876/swagger.html). Re-copy files after edits. This standalone preview requires network for the pinned Swagger UI assets and exposes only the copied public contract files on loopback. Validate the contract with `npx --yes @redocly/cli@2.97.0 lint --extends minimal docs/api/openapi.json`. Chat SSE is a text stream with typed message envelopes referenced through `x-event-schema`; the linter may flag that extension-only schema as unused.

## 1. Interface ownership and trust boundary

```mermaid
flowchart LR
    UI[Wasima: existing frontend wiring] --> AUTH[Sandy: session / scoped API]
    UI --> CHAT[Ilyas: /api/chat]
    CHAT --> AUTH
    CHAT --> R[Ilyas: model runtime]
    R --> T[Azfa: typed business tools]
    T --> DATA[Sandy: data / artifact services]
    POS[Sandy: POS] --> DATA
    DATA --> J[Sandy: event / job queue]
    J --> RUN[Ilyas: job runner]
    RUN --> R
    R --> DATA
    DATA --> UI
```

Azfa defines tool contracts, data requirements and rules; Ilyas registers and executes those tools; Revaldy provides trusted scoped repositories and persistence/authorization; Wasima consumes public UI contracts, owns original frontend wiring and QA. Sandy owns new POS/staff UI. Shared DTO/type schemas live in a small shared TypeScript module, candidate `src/lib/contracts/`, agreed naming/location before coding; Zod for external input, typed service results. Public API is HTTP; internal same-process service contracts are TS calls. If runner is a separate process, authenticated internal routes can implement the same contract. LLM has no direct DB/SQL, unauthenticated service endpoint, role assignment, approval or payment access.

Common conventions:
- Signed HTTP-only cookie session; validate membership and active outlet on every request. An ID or outlet path parameter is a selector, never authority. Staff projection excludes HPP/margin/laba/supplier quote, private owner reports and finance traces. CSRF/Origin checks for cookie-auth writes, input schemas and server-side privileges.
- IDs opaque strings from service; timestamps ISO 8601 UTC, business days in outlet timezone; positive integer IDR for prices, base-unit g/ml/pcs for stock; quantities validated and decimal as domain requires. Null unknown, zero separate. Consistent enum/status. Version and sourceHash for mutable plans/drafts.
- Success JSON `{data,requestId}`; errors `{error:{code,message,fieldErrors?,retryAt?,currentVersion?},requestId}`. 400 invalid input, 401 unauthenticated, 403 unauthorized, 404 scoped absent, 409 stale/conflict/idempotency mismatch, 422 missing/blocking business data when appropriate, 429 rate limited, 503 upstream unavailable. Errors do not reveal other outlets. Domain blocked/awaiting_input are valid workflow outcomes as typed results. Sensitive detail filtered.
- Owner writes/transactions require idempotency key (header or field, decide one). Repeat same scope/key+same payload returns original effect, conflicting payload 409. Atomic service writes/audit and cross-outlet deny. Demo public landing uses existing non-LLM simulation, no real data; ephemeral demo isolated/reset only caller workspace.

## 2. Shared dataset and mandatory BOM backend contract

**Shared team test data:** folder Data Sintesis Kopi Senja (Google Drive, shared separately by Ilyas to team), or AI-HQ-Senja-Pagi-Team-Data-v1.zip. Download/use the folder for backend, business tools, AI and QA. Data sintetis Senja/Pagi. Dataset is distributed outside Git; ask Ilyas for the team folder link/access. Shared folder verified 20 Des; owner controls access.

| File/subfolder | Builder uses it for |
|---|---|
| kedai-kopi-senja.json, kedai-kopi-pagi.json | Outlet/recipe/policy test baseline used by all builders |
| backend/catalog-offers.csv, backend/inventory-items.csv, backend/offer-components.csv | **Mandatory BOM**: menu/variant ID -> ingredient/SKU ID, recipe version, per-unit qty in base unit; master costs from inventory |
| backend/supplier-quotes.csv, backend/policies.csv, backend/demo-opening-stock.csv | Current quote, margin/budget and canonical demo stock |
| backend/pos-sales.csv, backend/pos-sale-lines.csv, backend/stock-movements.csv, backend/history-opening-stock.csv | 1.891 synthetic sales/lines and 8.403 stock movements from 32-day history; HPP/recipe snapshots, reconciliation |
| daily-sales.csv, daily-stock.csv, history-summary.json, backend/reconciliation.json | Actual-like synthetic aggregates as expected outputs for analytics, report and forecasting |
| backend/actors.csv, agent-scenarios.json, operational-scenarios.json | Role and integration/failure scenario fixtures |

**Mandatory backend BOM / recipe (Revaldy, with Azfa business rules):**

1. Persist menu/variant and component/SKU recipe in catalog_offers + offer_components + inventory_items (existing schema), scoped by outlet; use offerVersion and quantities in g/ml/pcs. Normalize logical fixture IDs into DB UUIDs within outlet; validate that all referenced items belong to same outlet. Missing/incompatible unit/quantity or cost is explicitly rejected/clarified as appropriate.
2. At POS sale, read server-authoritative recipe version and selling price/discount policy, calculate HPP and required quantities via deterministic shared engine/domain rules. Multiply per-unit quantities by units sold, aggregate same item from all cart lines. Atomically save sale/lines, recipe and HPP snapshot, stock movements, audit and outbox event; stock cannot be deducted twice on retry. Ensure concurrent requests cannot oversell existing available stock. No agent/model arithmetic or raw SQL from model.
3. Void/reversal restores quantities from original sale-line recipe snapshot, not current BOM. Menu edits increment version; previous sale costs/usage remain historical. Receipts/adjustments through authorized movement service; PO approval alone does not change stock.
4. Finance, Ops, Staff (filtered) and connected business graph must read the same canonical BOM and actual inventory data. Staff view excludes ingredient unit cost/HPP/margin/supplier finance. Reports and forecasts consume committed sales/stock data; source forecast distinct from actual.
5. Acceptance fixture: Paket Wisuda one unit = 300 ml oat + 1 espresso base + 1 cup; HPP Rp12.500. Starting oat 5.000 ml, POS sale 1 leaves 4.700 ml; retry remains 4.700; authorized void restores 5.000. 50-unit promo requires 15 L, shortage 10 L and expected PO draft Rp240.000. Reconcile 32-day history to provided summary. Keep PRD demo stock separate from historical closing snapshot. Source data/code already exists for cost/stock calculations; Sandy must supply persistence/services and Azfa confirm formula/edge policy. No successful backend implementation claimed.

## 2.1. Public API proposal (all builders)

| Route/method | Request / query (minimum) | Response | PIC / permission |
|---|---|---|---|
| POST /api/auth/login; POST /api/auth/logout | login credentials; logout session | session cookie + scoped actor / revoke | Sandy; validate credential and demo mode |
| GET /api/session | none | actor role, permitted outlets, activeOutlet, display info, demo flag | Sandy; authenticated |
| POST /api/session/outlet | outletId | selected outlet/context | Sandy; membership only |
| POST /api/demo; POST /api/demo/reset | presetKey or custom fixture reference, reset own scope | ephemeral workspace/session and preset catalog | Sandy; isolated demo; no actual business data |
| GET /api/catalog | filter, cursor | role-scoped menu, current price, recipe version and operational fields | Sandy; owner/staff projection |
| GET /api/inventory | filter, cursor | itemId, unit, available, asOf, version; owner-only cost/threshold fields as applicable | Sandy |
| GET /api/suppliers | itemId, cursor | scoped active quotes, packs/MOQ/lead time/cost/version | Sandy; owner only |
| POST/PATCH /api/catalog, /api/inventory-items, /api/suppliers | entity fields/version | validated record, audit/version | Sandy; owner only; stock mutation via movement service |
| GET/PATCH /api/policy | version, fields (margin, spending, permitted triggers etc.) | policy metadata/version | Sandy; owner only |
| POST /api/pos/sales | cart[{offerId,qty,approved selling price/discount}], optional promoRef, idempotency key | saleId/status, role-safe lines and receipt summary; BOM version/recipe/HPP snapshot and stock/movement refs persisted by server; staff response excludes financial costs | Sandy; owner/staff assigned outlet; server prices/policy |
| POST /api/pos/sales/[id]/void | reason, version, idempotency key | reversal reference/status | Sandy; owner or specifically authorized staff; rule TBD, snapshot reversal |
| POST /api/inventory/receipts; /adjustments | item quantities, unit, reason, optional PO ref, idempotency | movement IDs, stock after commit, audit | Sandy; granted role; adjustment/void staff policy TBD |
| GET /api/promotions?active=true | filter dates | role-filtered active promo names/prices/period, artifact refs | Sandy; owner/staff relevant |
| GET /api/dashboard/analytics | from, to | actual revenue/COGS/grossProfit/units, previous period, series, products, coverage, stock outlook (§2.6); job state later | Sandy; owner only |
| GET /api/inbox; POST /api/inbox/seen | none; seenAt (§2.13) | shortages, open drafts, reports, finished tasks; read marker | Sandy; owner only |
| GET /api/tasks; POST /api/tasks | status; title, optional itemId, idempotency (§2.12) | tasks of the outlet; the new task | Sandy; both roles read, owner creates |
| POST /api/tasks/[id]/complete | note, optional observedQty + unit, version, idempotency (§2.12) | task status/actor/time, no implicit stock change | Sandy; staff of the outlet or owner |
| GET /api/plans; GET /api/plans/[id] | cursor/plan/version | owner-scoped plan, margin, stock, draft and poster status | Sandy; owner |
| GET /api/drafts; GET /api/purchase-orders; GET /api/audit | cursor/status/filter | draft, PO or audit projection | Sandy; owner |
| POST /api/drafts/[id]/approve; /reject; /revise | draft version, allowed revision inputs or reason, idempotency key | status; approve returns unique PO/audit ref; revise supersedes prior draft | Sandy; owner; revalidate sourceHash/TTL/budget/outlet |
| POST /api/plans/[id]/evaluation | source POS or MANUAL, total units sold, idempotency (§2.10) | actual metrics, variance, source | Sandy; owner; dedupe POS/manual |
| GET /api/reports; GET /api/reports/[id] | period/cursor or ID | actual period report + AI insight/status/forecast refs, source coverage, delivery status | Sandy; owner |
| GET /api/forecasts | entity/horizon/cutoff | versioned forecast, unit, coverage, status/interval, model | Sandy storage + Ilyas forecast; owner |
| GET /api/automations; PATCH /api/automations/[id]; POST .../trigger | enabled, time, version (§2.11) | schedule, nextDueAt, last run, stock findings; the report | Sandy; owner; the trigger has no route |
| GET/POST /api/custom-automations; PATCH/DELETE .../[id]; POST .../[id]/run | kind, name, cadence, days, time and the fields of the kind; version; idempotency (§2.28) | the owner's recurring tasks and their latest runs | Sandy; owner; P1-2 |
| GET /api/posters/[id] | artifact ID | authorized PNG/preview/version metadata | Sandy service, Azfa creative tool + Ilyas integration; owner; active safe projection for staff |
| POST /api/chat | see §3 | streamed run events, persisted final output | Ilyas; authorized owner or staff |

For simplicity, grouped route rows can be separate endpoints or a minimal existing service method. Concrete route names and data schema to be approved tomorrow. Do not build endpoints outside MVP solely because named here; P1 actions need stable P0. Include owner onboarding/edit custom coffee shop data and staff navigation on same app; membership management scope for MVP remains agreed with Sandy. Model configuration server-only and not part of owner settings UI.

### 2.2. Implemented by Sandy (24 Des 2026): session, demo workspace, PO approval, evaluation

Status: **Local ready** on branch `feat/neon-session-approval` (service tests plus HTTP-handler tests on embedded Postgres; live Neon and UI wiring pending). Code: `src/server/` (services and HTTP adapters), `src/app/api/**/route.ts` (thin routes), `src/db/` (schema, migrations in `drizzle/`, presets).

| Route | Behaviour as built |
|---|---|
| `POST /api/demo` | Body `{presetKey?}`: `kedai-kopi-senja` (default), `kedai-kopi-pagi` or `toko-ritel-karya-lokal`. Creates an isolated 24 h workspace from the preset with one OWNER and one STAFF user, sets the signed `aihq_session` cookie (HttpOnly, SameSite=Lax, Secure in production). |
| `POST /api/demo/reset` | Demo only. Deletes the caller's workspace and users, clones a fresh one from the same preset, re-issues the cookie. Other sessions are untouched, and so is the visitor's demo of another preset (§2.22). |
| `POST /api/demo/preset` | Demo only. Body `{presetKey}` moves the session to the visitor's demo of that preset, in the same role (§2.22). `custom` is the business they made (§2.23). |
| `POST /api/demo/business` | Demo, or no session yet. Makes the visitor's own empty business and moves the session to it (§2.23). |
| `POST /api/demo/role` | **New.** Demo only. Body `{role: "OWNER" \| "STAFF"}` re-issues the cookie as that user of the same workspace, so server-side role enforcement can be shown (AT-09). |
| `GET /api/session` | Actor, workspace, outlet. STAFF receives no `marginThresholdPct` / `spendingLimitIdr`. |
| `POST /api/auth/login`, `/logout` | scrypt password check for real accounts; demo users can never sign in with a password. Uniform 401 for unknown email and wrong password. Wrong attempts count for an hour: 15 per network address over all emails, and 100 per email over all addresses, so a stranger cannot easily lock the owner out. After that 429 `RATE_LIMITED` with `details.retryAt`, also for the right password. A correct login is not counted. Address and email are stored as keyed hashes in `rate_limits`. |
| `GET /api/drafts`, `/api/purchase-orders`, `/api/audit` | OWNER only (STAFF 403), scoped to the session outlet. |
| `POST /api/drafts/{id}/approve` | Body `{version}`: the `planVersion` of the draft on screen. Missing is 400; any other version is 409 `VERSION_CONFLICT` with `currentVersion`, also after the PO exists. One transaction: lock outlet row, lock draft row, check the version, 409 `IDEMPOTENCY_CONFLICT` if the key belongs to another draft (also when this draft has a PO), return the existing PO if there is one, 409 `INVALID_STATE` unless `PENDING`, recompute the source snapshot and 409 `STALE` (draft marked `STALE`, `details.diff` lists the changes) from `expiresAt` on (`now >= expiresAt`) or on any change to composition, cost, stock, supplier quotes, margin or spending limit; otherwise insert the PO (`PO-YYYYMMDD-NNNN`, per outlet and WIB day), mark the draft `EXECUTED`, write the audit row. Stock never changes. Response `data` is the PO plus `replayed`. |
| `POST /api/drafts/{id}/reject` | Body `{version, reason}` (reason min 3 chars, version as above). Allowed from `PENDING`, `BLOCKED` or `STALE`. |
| `POST /api/drafts/{id}/revise` | Body `{priceIdr?, targetQty?, supplierOverrides?}`; an empty body recalculates. Every chosen quote must be active, for that item and in the same outlet, otherwise 400 `INVALID_INPUT`. See OpenAPI. 400 and 422 `MARGIN_FAIL` / `MISSING_DATA` change nothing. |
| `POST /api/plans/{id}/evaluation` | Body `{source?, actualUnitsSold, notes?}`, see §2.10. Plan must be `EXECUTED`, `READY` or `COMPLETED`. All figures come from `evaluateCampaign`; `isSynthetic` is true in demo workspaces. Response `data` includes `replayed`. |

Decisions taken while building (please object if you disagree):
- **Idempotency key:** the `Idempotency-Key` header wins; an `idempotencyKey` body field is accepted as a fallback. Keys are scoped per outlet. Reusing a key for a different draft is 409; replaying the same draft returns the original PO.
- **Success status:** every route above returns 200 as documented; replays are flagged with `data.replayed` instead of a different status.
- **Outlet row lock:** approvals, revisions and evaluations take `SELECT ... FOR UPDATE` on the outlet row first, so they run one at a time per outlet and PO numbers cannot collide. Any future endpoint that edits catalog, stock, quotes or policy (Data Usaha, POS) must take the same lock so approval staleness checks cannot race with edits.
- **Denied attempts** (STAFF approve/reject/revise/evaluate) are written to the audit log as `*_DENIED`; they change no draft or PO.
- **Cross-outlet access** returns 404, never 403, so ids of other outlets are not confirmed.
- **CSRF:** writes with an `Origin` header that does not match the host are 403 `BAD_ORIGIN`.
- **Suppliers** are still identified by name within an outlet (there is no suppliers table). `supplierId` in the engine equals `supplierName`.
- **Plan creation:** `POST /api/plans` for the owner (§2.4). `createPlan` in `src/server/plans.ts` is the persistence the AI tool `prepare_po_draft` should call (Ilyas): it runs the deterministic engine, writes nothing unless margin and data pass, and creates one draft per supplier with `sourceDataHash`, snapshot and TTL (`PO_DRAFT_TTL_MS`, default 24 h).
- **Not built yet:** `GET /api/plans/[id]`. The storage of the limit of 15 AI runs per hour is in §2.16.

### 2.3. Implemented by Sandy (24 Des 2026): POS, BOM snapshot, stock ledger

Status: **Local ready** on branch `feat/pos-stock-ledger` (stacked on `feat/neon-session-approval`). Code: `src/server/pos.ts`, `src/server/stock.ts`, UI at `/dashboard/pos`. Payloads are in OpenAPI.

| Route | Behaviour as built |
|---|---|
| `GET /api/catalog` | Active menu with price, recipe quantities, `maxQty` and `unavailableReason`. No cost, same for both roles. |
| `GET /api/pos/sales`, `GET /api/inventory/movements` | **New.** Recent sales and the stock ledger, newest first. No HPP or cost. |
| `POST /api/pos/sales` | OWNER or STAFF. In one transaction: lock outlet row, replay check, read price/recipe/cost, write sale, line snapshots (price, HPP, recipe, offer version), stock movements, audit and outbox event. 409 `INSUFFICIENT_STOCK` / `PRICE_CHANGED` / `IDEMPOTENCY_CONFLICT`, 422 `MISSING_DATA` / `STOCK_UNKNOWN` write nothing. |
| `GET /api/pos/promos` | **New.** OWNER or STAFF. Plans the till may charge (`READY` or `EXECUTED`) with promo price, target and `maxQty`; no HPP or margin. The till sends the chosen `planId` as `promoRef`, so the sale counts towards that promo. |
| `POST /api/pos/sales/{id}/void` | OWNER. Reverses the sale's own ledger rows, so later recipe edits do not matter. Sale and lines are kept. |
| `GET /api/inventory` | Quantities; `unitCostIdr` is added for OWNER only. |
| `POST /api/inventory/receipts` | OWNER or STAFF. Units g, kg, ml, L, pcs. With `poRef`, partial deliveries are allowed up to the ordered quantity. |
| `POST /api/inventory/adjustments` | OWNER. Signed correction, never below 0. |

Rules other builders rely on:
- **The role comes from the session.** Pages read it from `GET /api/session` (`src/lib/session-role.ts`); `POST /api/demo/role` is called only when the visitor picks a role, so a reload never re-issues a STAFF cookie as OWNER.
- **`applyMovements` in `src/server/stock.ts` is the only code that changes stock.** The latest `balance_after` per item equals `inventory_snapshots.stock_base_unit`.
- **Outbox:** `business_events` gets `SALE_COMMITTED`, `SALE_VOIDED`, `STOCK_RECEIVED` or `STOCK_ADJUSTED` in the same transaction. The dispatcher of §2.9 reads it.
- **A sale changes stock, so an open PO draft that uses the same ingredient becomes `STALE`** on approval (PRD §6). Demo scripts should approve before selling, or recalculate.
- **Demo history:** a new Senja demo starts with five synthetic weeks (one until §2.6, two until §2.15) of sales and stock movements that ends at the PRD §8 stock. Rows have `is_synthetic = true` and create no outbox events.

Agreed with Azfa, 25 Dec: void and adjustment are OWNER only, receipts are open to STAFF; manual discounts are refused, the promo price comes from an approved plan; low stock is derived (§2.6), no threshold is stored. A receipt with `poRef` is checked against a PO of the same outlet and capped at the ordered quantity.

### 2.4. Implemented by Sandy (24 Des 2026): Persetujuan page on the server

Status: **In review** on branch `feat/approvals-api-wiring` (stacked on `feat/pos-stock-ledger`).

- **`POST /api/plans` (new, proposed):** OWNER. Body `{offerId, targetQty, priceIdr}` with `Idempotency-Key`, returns 201 `{planId, version, planStatus, draftIds, replayed}`. `version` counts the plans of that menu, whether they came from this form, a revision or the chat. The same key and content returns the first answer, whatever happened to that plan since (table `idempotency_records`, migration `0002_idempotency_records`); the same key with other content is 409 `IDEMPOTENCY_CONFLICT`. With a new key, an identical plan with an open draft is 409 `PLAN_EXISTS`, so two identical drafts cannot both be approved. The page keeps the key of a write without an answer in `sessionStorage`, per session, outlet and content (only a hash of it), so a retry after a reload is still a replay (`src/lib/pending-writes.ts`). `MARGIN_FAIL` / `MISSING_DATA` are 422 and write nothing. It never creates a PO.
- **`GET /api/drafts`:** adds `offerName`, `targetQty`, `priceIdr`, `planTotalIdr`, `spendingLimitIdr`, `poNumber`. A PENDING draft is reported as `STALE` as soon as it is viewed after a change or expiry (PRD §6). The stored status changes on approve or revise.
- **`staleDiff` fix:** it no longer lists unchanged recipes and quotes. Snapshots read back from `jsonb` had reordered keys.
- **UI:** `/dashboard/approvals` and its sidebar badge read the server. Chat HQ and Ringkasan show the same drafts since §2.7.

### 2.5. Implemented by Sandy (24 Des 2026): Audit Log page and demo reset

Status: **In review** on branch `feat/audit-log-and-demo-reset` (stacked on `feat/approvals-api-wiring`).

- **List envelope:** `GET /api/drafts`, `/api/purchase-orders` and `/api/audit` now return `data: {items, nextCursor}` as OpenAPI specifies. They returned a bare array before. Only the audit log pages so far; elsewhere `nextCursor` is null.
- **`GET /api/audit`:** event is `{id, action, actorRole, entityType, entityId, payload, createdAt}`, query `limit` (default 100, max 500) and `cursor`: pass `nextCursor` to read the events before the last one received. New events do not shift the pages. `/dashboard/audit` reads it. Labels live in `src/lib/audit-view.ts`; an unknown action still shows by its code, so add a label when you add an action.
- **"Reset demo"** (sidebar and Chat HQ) calls `POST /api/demo/reset` first, then resets the browser simulation. If the server call fails, neither side is reset. Server-backed pages reload through `onDemoReset` in `src/lib/demo-reset.ts`.

### 2.6. Implemented by Sandy (24 Des 2026): Dashboard Analytics

Status: **In review** on branch `feat/dashboard-analytics` (stacked on `feat/audit-log-and-demo-reset`).

- **`GET /api/dashboard/analytics?from&to`:** OWNER, STAFF gets 403. Dates are inclusive calendar days at the outlet, default the last seven days including today, at most 366 days. Returns `{asOf, today, actual, previous, granularity, series, products, stock}`; `series` is per hour for a single day, otherwise per day, and carries the previous period next to the current one. `insights` is described in §2.15; `jobs` is not returned yet.
- **Sales figures:** committed POS sales only, from the price and HPP stored on each sale line. Gross profit is revenue minus HPP, as in `getSalesSummary`. A voided sale leaves the day it was sold on.
- **Unknown is not zero:** days before the first recorded sale and hours still to come are `null`; a quiet day or hour is 0. `coverage` is days since the first recorded sale / days in the period, shown as "cakupan pencatatan POS"; it assumes the till is used every day from then on. Insights (AT-23) need closed days that were really observed. This differs from `getSalesSummary`, which counts day and product pairs in the fixture.
- **Comparison:** `previous` has the same length and ends at the same time of day when the period includes today. It is null when it is not fully on record.
- **Stock outlook (agreed with Azfa, 25 Dec):** every item with its days left. `OUT` at zero, `UNKNOWN` when never counted, `LOW` when stock lasts at most the lead time of the fastest **active** quote plus one day at the average use of the last seven closed days, compared before rounding. Without an active quote `leadTimeDays` is null and the item is never `LOW`, only `OUT` at zero. Use counts on the day of the sale: a void corrects that day, so voiding an older sale changes current stock but not the recent average. The buffer is `RESTOCK_BUFFER_DAYS` in `src/server/analytics.ts`. It is computed on read; §2.9 stores an episode when the same rule finds an item low.
- **UI:** the top of `/dashboard` (Ringkasan) reads this route. The promo panels below it read server plans, drafts and audit since §2.7; the rest is still the browser simulation and says so.

### 2.7. Implemented by Sandy (24 Des 2026): Chat HQ drafts in Persetujuan

Status: **In review** ([PR #10](https://github.com/litelmurpi/techleague-apaya/pull/10)) on branch `feat/chat-drafts-to-approvals` (stacked on `feat/dashboard-analytics`). Code: `src/server/hq-chat.ts`, `src/lib/server-drafts.ts`, `src/lib/server-plans.ts`.

- **`POST /api/plans/chat` (new, proposed):** OWNER. Body `{clientMessageId, route?, message}` or `{clientMessageId, action: {type: "SELECT_PRICE", offerId, targetQty, priceIdr, budgetIdr?, replaces?}}`. Returns `{messages, plan, replayed}`. It runs the existing rule-based HQ on committed outlet data, **not a language model**, and stores a plan that passes margin through `createPlan` in the same transaction. The figures in the chat are therefore the figures of the draft. It never approves.
- **Retry:** `clientMessageId` (required, 1 to 128 characters, as in §3) names the message, per person: the conversation is private, so another owner of the outlet never gets this reply. The same id and content returns the first reply, stored in `idempotency_records` in the transaction of the plan; it never makes a new version or closes a draft. The page keeps the id of a message without an answer across a reload, as in §2.4. The same id with other content is 409 `IDEMPOTENCY_CONFLICT`.
- **Refusals are replies:** a guardrail refusal, a failed margin or missing data is 200 with `plan: null`, and is audited as `GUARDRAIL_BLOCKED`, `PLAN_MARGIN_FAILED` or `PLAN_AWAITING_INPUT`. STAFF gets 403 and `HQ_CHAT_DENIED`.
- **Re-planning (rule of Azfa, 25 Dec):** a plan is superseded only when the owner replaces that very plan. A new goal for a menu with an open plan stores nothing: the reply is `AWAITING_INPUT` with a `replace` card, which shows the open plan and the new one. `pricing` and `replace` cards carry `replaces: {planId, version, targetQty, priceIdr}`, the open plan when the card was made, or null. The action sends `{planId, version}` of it back; if the newest open plan of the menu is another one by then (or none, or there is one and the card had none), it is 409 `PLAN_CHANGED` and nothing changes. An old card in a second tab can therefore not close a newer draft. Executed plans stay.
- **Budget:** `promo_plans.budget_idr` (migration `0003_plan_budget`) keeps a spending limit given in the chat, so approval and revision check that limit. The effective limit is the stricter of this and the outlet policy, worked out again each time. Null uses the outlet policy.
- **`GET /api/plans`:** OWNER, newest first, `{items, nextCursor}`.
- **`/api/chat` (Ilyas) is unchanged.** Its `prepare_po_draft` can store plans the same way, with `createPlan` and `supersedePlans`; the page can then switch to it and this route can go. The adapter between the two (session, stored draft ids, SSE events) still has to be agreed with Ilyas; until then Chat HQ says on screen that it is a rule-based demo without an AI model.
- **UI:** Chat HQ, Persetujuan and Ringkasan show one shared list of drafts, so a decision on one page shows on the others. A business without the server session (a custom one, or another preset) stays a browser simulation and is labelled so. The conversation is stored too and comes back after a reload (§2.14). Each reply is kept only to answer a retry.
- **Still simulated:** Evaluasi and drafts made by Otomasi. Data Usaha moved to the server in §2.8.

### 2.8. Implemented by Sandy (24 Des 2026): Data Usaha on the server

Status: **In review** on branch `feat/business-data-api` (stacked on `feat/chat-drafts-to-approvals`). Code: `src/server/business-data.ts`, `src/lib/business-data.ts`. Payloads are in OpenAPI.

| Route | Behaviour as built |
|---|---|
| `POST`, `PATCH /api/catalog` | Name, POS price, recipe, bundle and active flag. A change raises `version`; past sales keep their snapshot. `GET ?include=inactive` for the owner. |
| `POST`, `PATCH /api/inventory-items` | Name, kind, cost, perishable, and opening stock on create. The base unit is fixed. `GET /api/inventory` gives the owner `kind`, `isPerishable` and `itemVersion`. |
| `GET`, `POST`, `PATCH /api/suppliers` | Quotes per item and pack size. A supplier is still its name; a different capitalisation joins the existing one. |
| `GET`, `PATCH /api/policy` | Minimum margin (0 to 99,99%) and spending limit (null = none). |
| `POST /api/inventory/adjustments` | Also accepts a counted balance: `{itemId, counted, unit, version}`. |

- **OWNER only.** STAFF gets 403 and an audit row `*_DENIED`, and cannot read quotes, policy or cost.
- **Versions, not idempotency keys:** `PATCH` sends the `version` it read and gets 409 `VERSION_CONFLICT` if the row changed. A repeated create is 409 `DUPLICATE_NAME` or `DUPLICATE_QUOTE`. Counts still use `Idempotency-Key`. Versions come from migration `0004_data_usaha_versions`.
- **Drafts:** every write takes the outlet row lock. Nothing updates drafts; a draft whose cost, stock, quote, recipe or policy changed is reported `STALE` by its hash and cannot be approved (AT-08). Changes are compared on the stored values, to four decimals.
- **Inactive menu items** leave the POS and Chat HQ, and a new plan or a revision for one is 409 `OFFER_INACTIVE`. Its open drafts are reported `STALE` and cannot be approved; rejecting still works.
- **UI:** `/dashboard/data` edits the server for the business of the demo session. Those figures also replace the preset ones behind Evaluasi, Otomasi and the policy in the header. A custom business or another preset stays a browser simulation and says so.
- **Not built:** deleting rows (deactivate instead), renaming an ingredient in the page (the API can), stock thresholds and `enabledTriggers` (Azfa), a custom business on the server.

### 2.9. Implemented by Sandy (24 Des 2026): event dispatcher and durable job queue

Status: **In review** on branch `feat/event-dispatcher-jobs` (stacked on `feat/business-data-api`). Code: `src/server/dispatcher.ts`, `src/server/job-store.ts`, migration `0005_event_jobs` (`jobs`, `job_artifacts`, `stock_episodes`).

- **Flow:** a sale, void, receipt or adjustment commits with its event. After the response, `dispatchEvents` reads the pending events of that outlet in the order they were committed, with the stock balance after each of them, and marks them dispatched. Events, episodes and jobs change in one transaction under the outlet row lock, so a crash leaves the events pending.
- **One job per shortage (AT-19):** an item that becomes `LOW` or `OUT` (rule of §2.6) opens a `stock_episodes` row and one `STOCK_CRITICAL` job. Further sales add nothing. The episode closes when the item is `OK` again; the next shortage is a new episode, also when the recovery and the new shortage are handled in one late run. A shortage that was over before the run gets no job. Without an active supplier quote or without measured use there is no quantity to suggest, so no job is made; and while the lead time is unknown an open episode is not closed either. Key: `STOCK_CRITICAL:<itemId>:<episodeId>:policy-v<n>`. If the runner refused the job with `POLICY_CHANGED`, the next event queues one under the current policy.
- **Payload:** `{itemId, requiredQty, persistDeterministicOnLlmFailure: true}`, `allowedActions: ["persist_finding"]`. The job never creates a PO.
- **Job queue:** `createJobStore(db)` implements `JobStore` from `src/lib/ai/jobs.ts`: exclusive claim (`FOR UPDATE SKIP LOCKED`), lease of 150 s, retry time, four attempts, results written once. A worker without a current lease gets `stale`.
- **`GET /api/cron/dispatch`:** for the scheduler, with `Authorization: Bearer <CRON_SECRET>`; without that variable everyone gets 401. It dispatches what was left behind in all outlets and returns `{events, jobsCreated, failedOutlets, queue}`, where `queue` counts jobs per state.

Agreed with Azfa (25 Dec): `requiredQty` is the target stock, the average daily use times (fastest lead time + 1 spare day + 7 days of cover), `RESTOCK_COVER_DAYS` in `dispatcher.ts`; Ops subtracts the balance from it. No estimate without measured use or a valid lead time.

Needs agreement:
- **Ilyas:** nothing runs the jobs yet. `createJobRunner` works on this store in `dispatcher.test.ts`, but its `loadScope` is synchronous and outlet data comes from the database, so it has to accept a promise. `policyVersion` is `policyVersionRef(outlet.policyVersion)`.
- **Ilyas, worker follow-up on draft PR #30:** `AI_STOCK_WORKER_ENABLED=true` drains eligible `STOCK_CRITICAL` jobs after an authenticated cron response. The worker reads committed data and policy for the claimed outlet before Ops runs. Both workers stop claiming when no job is due or the invocation reaches its 40-second claim cutoff, leaving time to finish the active job. A delayed retry leaves other eligible jobs runnable. Outstanding jobs remain in the durable queue for the next authenticated scheduler call.
- **Deployment:** a scheduler has to call the route; §2.11 adds one for Vercel.

Report schedules and the Otomasi page are in §2.11, staff tasks in §2.12, the Inbox in §2.13.

### 2.10. Implemented by Sandy (24 Des 2026): Evaluasi on the server

Status: **In review** on branch `feat/evaluation-on-server` (stacked on `feat/event-dispatcher-jobs`). Code: `src/server/evaluations.ts`, `/dashboard/evaluation`, migration `0006_evaluation_source`.

- **`POST /api/plans/{id}/evaluation`:** body `{source, actualUnitsSold, posRef, notes?}` with `Idempotency-Key`. `posRef` is the `posSales.ref` the owner reviewed (left out: no till sales). If the sales on record are no longer exactly those, also with the same number of units, it is 409 `SALES_CHANGED` and nothing is stored. `actualUnitsSold` is always the total, so a sale is never counted twice.
  - `POS`: the figure the owner saw. It must equal what the till has recorded.
  - `MANUAL` (default): includes the till sales. Below them is 422 `BELOW_POS_SALES`. Both errors carry `details.posUnits`.
- **Till sales of a promo:** committed sales with that `promoRef`, and in them only the promo's own menu. Voided sales do not count.
- **HPP:** units the till recorded keep the HPP stored on their sale, so the figures match the dashboard. Other units cost the HPP of the plan, as in PRD §6. Confirmed by Azfa on 25 Dec. The answer keeps the two apart, so the figures can be reconciled: `posUnits` and `posCogsIdr` come from the till, `estimatedUnits` and `estimatedCogsIdr` are an estimate, and the two amounts add up to `actualCogsIdr`.
- **Retry:** the key belongs to the whole request (plan and version, `source`, `actualUnitsSold`, `posRef`, `notes`). The same request gives the first result, also when the sales have changed since; other content under the key is 409 `IDEMPOTENCY_CONFLICT`.
- **`GET /api/plans`:** each plan adds `posSales: {units, cogsIdr, transactions, ref}` and `evaluations`, newest first.
- **A stored evaluation does not change.** After a later sale or void the page says that the till now has another figure and asks to save again.
- **UI:** Evaluasi and "Laba kotor promo terakhir" in Ringkasan read the server. A custom business or another preset stays a browser simulation. Chat HQ previews the till sales when the message names no number.

Differs from the first proposal: no `version`: **one plan id is one immutable version**. Offer, target, price, HPP and budget of a stored plan never change, a revision is a new plan id, and `planVersion` in the answer is the version of that id and no `period` (all sales of the promo count). For Ilyas: `get_campaign_evaluation` can read `evaluations` from `listPlans`; the outcome also reaches the agents through §2.15, and the recommendations are still computed in the browser.

### 2.11. Implemented by Sandy (24 Des 2026): report schedules and the Otomasi page

Status: **In review** on branch `feat/report-schedules` (stacked on `feat/evaluation-on-server`). Code: `src/server/reports.ts`, `src/components/dashboard/report-schedules.tsx`, migration `0007_report_schedules` (`automations`, `reports`). Owner only; staff get 403.

- **Schedules:** each outlet has two, `DAILY_REPORT` (yesterday) and `MONTHLY_REPORT` (last month, on the 1st), at 07:00 on the outlet's clock. The hour is fixed in P0 (Azfa, 25 Dec): the owner can only turn a schedule on or off. They are on in a demo and off elsewhere until the owner turns them on (PRD §5).
- **Reports:** calculated by the server from committed POS sales, with the same query as the dashboard. A report never waits for a model.
- **One report per period (AT-20):** the same figures give the report that already exists. If a sale of a reported period is voided, the dispatcher adds a revision; the list shows the latest one.
- **Coverage:** `observedDays` of `days`. A period without any recorded day gives no report: `lastResult` is `NO_DATA`.
- **Missed slots** are caught up, at most the last seven per schedule.
- **When they run:** `GET /api/cron/dispatch` runs all outlets and adds `reportsCreated` to its answer. `vercel.json` calls it once a day at 00.00 UTC (07.00 WIB), which every Vercel plan allows; Azfa agreed to this as the baseline on 25 Dec. It needs `CRON_SECRET` in the deployment. The same call deletes expired demos (§2.17).
- **Reading writes nothing:** `GET /api/automations` and `GET /api/reports` only return what is stored. A new demo gets the daily report of its last slot when it is created, because its sales history is older than the visit.

| Route | Body and result |
| --- | --- |
| `GET /api/automations` | `items` (schedules) and `stockFindings`, the shortages of §2.9, open ones first |
| `PATCH /api/automations/{id}` | `{version, enabled}`; a `runAt` is 400, because another hour is P1-2; 409 `VERSION_CONFLICT` on an old version. No idempotency key: the version already stops a repeat |
| `GET /api/reports?limit=` | Latest revision per period, newest first, at most 60 |

For Ilyas: every revision queues its own job with `{periodStart, periodEndExclusive, revision}` and `allowedActions: ["persist_report"]`. In `src/lib/ai/jobs.ts` the `artifactKey` of a report now ends in `:r<revision>` from revision 2 on, so a corrected report gets its own artifact and `aiSummary`, and a retry of the same revision still gives the same one. Without `revision` the key is what it was. Please review this change.

**Ilyas, worker follow-up on draft PR #30:** `AI_REPORT_WORKER_ENABLED=true` drains due daily or monthly report jobs under the same cutoff. If the Finance model cannot be resolved, the jobs stay queued without consuming attempts. Finance reads the stored figures of the exact outlet, period and revision independently of changes to purchasing policy. Transient report reads use normal job backoff. After a 429, Finance pauses claims while all configured model domains are cooling down. It waits within the 40-second claim window or leaves remaining jobs untouched until a later scheduler call. This cooldown is local to the server process. Overlapping cron callbacks in the same server handler share one Finance slot. A busy callback skips the report claim before incrementing attempts. The active worker continues draining within its time limit. Ops runs independently. A 503 only delays the affected job. Both flags default off. The cron response reports the queue snapshot before the workers run. The daily deployment schedule is unchanged.

**Not active:** running one of these two reports by hand. `triggerAutomation` exists and is tested, but there is no route. The tasks an owner makes are in §2.28 and do have one.

**Not built:** `GET /api/reports/{id}`, email delivery. A custom business or another preset keeps the browser simulation. The cron entry has not run on Vercel yet, because nothing is deployed.

### 2.12. Implemented by Sandy (24 Des 2026): staff tasks and the staff workspace

Status: **In review** on branch `feat/staff-tasks` (stacked on `feat/report-schedules`). Code: `src/server/tasks.ts`, `src/components/dashboard/tasks.tsx`, migration `0008_staff_tasks`.

- **From the stock watch (AT-21):** when the dispatcher opens a shortage episode (§2.9) it also adds the task "Periksa stok <item>", in the same transaction and without a model. An item without an active supplier opens no episode (§2.9), so it gets no check from the shortage rule. No task is added while another one about the item is open, also when the owner wrote it. A check stays open when the stock recovers, until somebody records a result (agreed with Azfa). An item whose stock was never recorded gets one check too, without a shortage behind it (`sourceRef` is null). These two follow Azfa's `evaluateStaffCheckTaskRule` and `evaluateStockTrigger` in PR #15.
- **From the owner:** a title and optionally an item to count. An item has **one open check at a time**, in both orders: with a check open, also one of the stock watch, a task about that item is 409 `TASK_ALREADY_OPEN` with `details.taskId`. A task without an item is always possible.
- **For whom (agreed with Azfa, 25 Dec):** a queue for the whole outlet. `assignedActorId` null means exactly that: any staff member of the outlet or the owner may complete it, and `completedBy` keeps who did. PR #15 allows a task without `assigneeId` as well.
- **Completing never changes stock.** A counted quantity is stored next to the stock on record at that moment. If they differ, the owner corrects the stock in Data Usaha, which writes its own ledger row.
- **Staff projection:** quantities only, no cost, supplier or margin.

| Route | Body and result |
| --- | --- |
| `GET /api/tasks?status=OPEN` | Both roles. At most 100, open ones first, then the latest completed |
| `POST /api/tasks` | OWNER. `{title, itemId?}` with `Idempotency-Key`; 201, or 409 `TASK_ALREADY_OPEN`. STAFF gets 403 and an audit row |
| `POST /api/tasks/{id}/complete` | Both roles. `{version, note, observedQty?, unit?}` with `Idempotency-Key`. Already finished is 409 `INVALID_STATE`, another version 409 `VERSION_CONFLICT`, a wrong unit 422 `INCOMPATIBLE_UNIT`, another outlet 404 |

- **Staff workspace:** staff start at the POS (AT-17) and their menu holds POS and Tugas. Stock and active promos are inside the POS page. Owner pages stay locked when opened by URL. The sidebar shows the number of open tasks and refreshes every 30 seconds.

Proposed, needs agreement:
- **Ilyas:** `get_my_tasks` can read `listTasks(db, actor, { status: "OPEN" })`. The dispatcher sends no `assigneeId` in the job payload, so the job runner adds no second task.

**Not built:** assigning a task to one person, editing or cancelling a task, the staff assistant (Ilyas).

### 2.13. Implemented by Sandy (24 Des 2026): owner Inbox

Status: **In review** on branch `feat/owner-inbox` (stacked on `feat/staff-tasks`). Code: `src/server/inbox.ts`, `src/components/dashboard/inbox.tsx`, migration `0009_inbox_seen` (`memberships.inbox_seen_at`).

- **Nothing is copied into an inbox.** Every entry is read from where it is stored, so it cannot disagree with the page it links to.
- **`OPEN` (waits for the owner):** open shortages (§2.9) and PO drafts that are `PENDING`, `BLOCKED` or `STALE`. Approving, rejecting or revising happens in Persetujuan, never here.
- **`INFO`:** reports (§2.11), finished staff tasks (§2.12) and shortages that are over; of each the 20 published last. A corrected report counts from the moment of the correction, so it shows up as new also when its period is old. Entries of the same moment keep one fixed order.
- **`aiSummary`** on a shortage or report comes from the artifact of its job, and is null until the runner writes one.
- **Unread:** one time per owner and outlet. It never moves back and never past now. The page marks what it shows as read; the sidebar counts the rest and refreshes every 30 seconds.

| Route | Body and result |
| --- | --- |
| `GET /api/inbox` | OWNER; STAFF gets 403 and uses `GET /api/tasks` with the badge in the sidebar. `items`: `{id, kind, title, detail, status, createdAt, isNew, aiSummary, resultRefs}`, newest first. `kind` is `STOCK`, `PO_DRAFT`, `REPORT`, `TASK` or `AUTOMATION` (§2.28) |
| `POST /api/inbox/seen` | OWNER. `{seenAt}`: `createdAt` of the newest entry shown. Safe to repeat, so no idempotency key |

Differs from the first proposal (owner only agreed with Azfa, 25 Dec): owner only, because it holds revenue and purchase totals; staff read `GET /api/tasks`. No `cursor` or `status`, the list is short.

For Ilyas: an `ops_finding` of a `STOCK_CRITICAL` job shows up here by itself once it has an `aiSummary`. Findings of other job types (`FORECAST_RISK`, `PROMO_PLAN`) have no entry yet.

### 2.14. Implemented by Sandy (24 Des 2026): stored Chat HQ conversations

Status: **In review** on branch `feat/chat-history` (stacked on `feat/owner-inbox`). Code: `src/server/chat-history.ts`, `src/lib/chat-history.ts`, migration `0010_chat_history` (`chat_conversations`, `chat_messages`).

- **What is stored:** the owner's message and the reply with its steps and cards, in the same transaction as the plan and drafts of that turn. A repeated `clientMessageId` stores nothing again.
- **`GET /api/plans/chat`** (extended in §2.21)**:** OWNER, staff get 403. `items`: the newest 200 messages over all threads, oldest first, in the same shape as `messages` of the `POST`.
- **Isolation:** one thread per agent for each user and outlet. Another owner of the same outlet does not see it, and gets no reply of it by sending the same `clientMessageId`: the id counts per person.
- **After a lost answer:** the page keeps the id across a reload. If the repeated message turns out to be answered already, the page says so and stops; asking it again as a new message is a separate button. One click is one request.
- **Figures in old cards** are those of that moment. The status of a draft is read live, and picking a price from an old card is calculated again.
- **Deletion:** "Reset demo" and the removal of expired demos delete conversations with the outlet.
- **Not stored:** the browser simulation of a custom business or another preset.

**Proposed for `/api/chat` (Ilyas), not connected yet:** the same two tables with `source = 'AI'`, as many conversations per user as needed. Since §2.21 they show up in `GET /api/plans/chat`.

| `StoredMessage` in `chat-service.ts` | Column |
| --- | --- |
| `id`, `runId`, `text`, `status`, `createdAt` | same name; `status` may be null for the user's message |
| `agent` | `agent`, null = the user |
| `cards`, `resultRefs` | inside `content_json` |

Still open: `createChatStore` is synchronous, so it has to accept promises before it can use a database. `StoredRun` and the per-hour limit are in §2.16. For STAFF, `route` is `STAFF` (agreed 25 Dec).

### 2.15. Implemented by Sandy (25 Des 2026): stored memory and business insights

Status: **In review** on branch `feat/memory-insights` (stacked on `feat/chat-history`). Code: `src/server/memory.ts`, migration `0011_business_insights`. Covers the storage side of AT-22, AT-23 and AT-24.

- **What is stored where:** only calculated insights are new (`business_insights`, the fields of the insight store in §4). Promo outcomes are read from `campaign_evaluations`, shortages from `stock_episodes`, conversations from `chat_messages`. Nothing is kept twice.
- **`WEEKDAY_WEEKEND_DEMAND`:** calculated by `computeWeekdayWeekendDemand` when the daily report schedule runs, from committed POS sales on closed local days. Only days with at least one recorded sale count, also when that sale was voided (rule of Azfa, PR #9). A day without one may be a closed shop as well as a quiet day, so it is left out and lowers `coverage`, not the average. This is stricter than the coverage of the dashboard (§2.6). Fewer than 28 counted days give `INSUFFICIENT_DATA` with `value: null`. While the daily schedule is off, no new insight is made.
- **One active row per subject:** a later period or other figures put a new row in its place, and the old one becomes `SUPERSEDED` with its figures unchanged. The same figures add nothing.
- **Correction:** a void in the period is processed by the dispatcher. It calculates the insight once more in the same transaction and writes the void in `staleBy` of the old row. A reader therefore never meets a `STALE` current insight.
- **`GET /api/dashboard/analytics`:** adds `insights`, the active row of each subject, whatever period was asked for. OWNER only, staff get 403. Ringkasan shows it as "Pola akhir pekan dan hari kerja".

**For Ilyas:** `loadMemory(db, scope, thread?)` returns `{store, readFixture}`, or null when the outlet is not in that workspace. `store` is the existing `MemoryStore` filled from the database, so its role rules hold and `getContextForTask`, `getRelatedContext` and `buildClosedLoopPromoContext` work on it unchanged. `readFixture` gives the current cost, stock, quotes and policy. Load it for each run or job. What a run writes into the store is **not** saved: evaluations go through `recordEvaluation`, demand and episodes are written by the server. The runner and `/api/chat` do not call it yet; that needs an async `loadScope`.

Changed in `src/lib/ai/memory.ts`, needs Ilyas's review: an outcome may carry `posUnits` and `posCogsIdr`, because till sales keep their own HPP (§2.10), and a closed episode may carry `thresholdAtClose`, because the low-stock line moves with the recent use. All three are optional, existing input stays valid.

Agreed with Azfa's review of PR #19 (27 Dec): at most the last 56 closed days count (`DEMAND_DAYS`), and the pattern covers the whole outlet. A pattern per menu item needs its own sample and comes later. Because the subject is the workspace, `buildClosedLoopPromoContext` in `src/lib/ai/learning.ts` now asks for the insights of the menu item and of the outlet; before, it never found the pattern.

Not covered: the context reader accepts synthetic data only, so for a real outlet `readFixture` is refused with `INVALID_FIXTURE`. `PROMO_OUTCOME` and `STOCK_SHORTAGE_EPISODE` are not returned as `insights` over HTTP; the owner sees them in Evaluasi, Otomasi and Inbox.

### 2.16. Implemented by Sandy (25 Des 2026): reserving an AI run and its quota

Status: **In review** ([PR #20](https://github.com/litelmurpi/techleague-apaya/pull/20)) on branch `feat/agent-runs` (stacked on `feat/memory-insights`). Code: `src/server/agent-runs.ts`, `src/server/rate-limit.ts`, migration `0012_agent_runs`. No route uses it yet, so no public HTTP behaviour changed.

`createRunStore(db)` is the `ChatStore` of `src/lib/ai/chat-service.ts` in [PR #21](https://github.com/litelmurpi/techleague-apaya/pull/21): `getConversation`, `getRun`, `beginRun`, `finishRun`, with the same scope `{workspaceId, outletId, actorId, actorRole}` and the same results. Pass it as `chatStore`.

- **`beginRun(scope, input)`:** one short transaction under the outlet lock, before any model is called, stores the run, the user's turn and the quota, or nothing. Only `isNew: true` may call a model. A refusal is a value, not an error: `IDEMPOTENCY_CONFLICT`, `NOT_FOUND`, `STALE_ACTION` or `RATE_LIMITED` with `retryAt`. A `clientMessageId` that is empty or too long throws the 400 of §2.2.
- **Repeat:** the same id and payload gives the existing run and costs no quota. `RUNNING` means answer 409 `RUN_IN_PROGRESS`; any other status means replay `run.events`. The id counts per outlet and user.
- **Price choice:** `selection` must match plan, version and one of the options of the question that the last turn of the thread ended on. The result then carries `resumePlan`, the plan as `finishRun` stored it, so the choice also works after a restart. A claimed choice, or any newer message, closes the question. Turns count in the order they were reserved, so the late reply of an older run does not take the question over. Whether the price still holds against current costs is for the runtime to calculate.
- **`finishRun(scope, run, reply, pendingPlan?)`:** stores the status, events, trace, refs, the reply and the open question together, or nothing. Call it before the client gets `run.finished`. It throws when the run already ended or its lease is over, and the first result stays. When it throws on a database error, the run is still `RUNNING` and may be finished again.
- **`pendingPlan` is for the server only:** a run shows `pendingAction` with the plan id, version and options. `budgetIdr` and `replaces` are optional fields for the rules agreed on PR #10.
- **Isolation:** a conversation has `source = 'AI'` and `route` `HQ` (owner) or `STAFF`. A conversation or run of another user, role or outlet is `NOT_FOUND` or null, like one that does not exist.
- **Lost server:** a run still `RUNNING` after its lease of two minutes ends as `FAILED` the next time somebody asks for it, with a reply in the thread and events to replay. It is not run again; the user sends a new message.
- **Quota:** 15 runs in any 60 minutes, per user. A demo also counts per network address, because "Reset demo" makes a new user: pass `buckets: runBuckets(actor, request)` in the input. Without `buckets` only the user counts. The limit is fixed here, so `limit` and `windowMs` of the caller are not used. The address is kept only as a keyed hash; the table hangs on no outlet, so a reset does not clear it.

Proposed, needs Ilyas: `buckets` in `BeginRunInput`.
Proposed, needs the team: visitors behind one address (a shared Wi-Fi) share the 15 runs of a demo, as PRD §7 says "per sesi/IP".

Storing the promo plan and PO drafts of a run: §2.19.

### 2.17. Implemented by Sandy (26 Des 2026): cleanup of expired demos

Status: **In review** ([PR #22](https://github.com/litelmurpi/techleague-apaya/pull/22)) on branch `feat/demo-cleanup` (stacked on `feat/agent-runs`). Code: `purgeExpiredDemos` in `src/server/demo.ts`, migration `0013_demo_cleanup_indexes`.

- **When:** `GET /api/cron/dispatch` deletes them after the events and reports of all outlets, and adds `demosDeleted` and `failedDemos` to its answer. The session of a demo ends after 24 hours; its data goes with the next daily run, so at most 48 hours after "Coba Demo".
- **What:** demo workspaces past `expires_at`, with everything in them, and their users when they belong to no other workspace. A real workspace is never deleted. Quota rows older than an hour go too.
- **One transaction per demo, oldest first:** a demo that fails is logged and tried again the next day, and does not keep the others. A run that is cut off keeps what it did.
- **Two new indexes** (`sale_lines.offer_id`, `stock_movements.operation_id`): without them each deletion read these tables in full. This also made "Reset demo" slower with every other demo in the database.

### 2.18. Implemented by Sandy (26 Des 2026): receiving goods of a PO

Status: **In review** ([PR #23](https://github.com/litelmurpi/techleague-apaya/pull/23)) on branch `feat/receive-purchase-order` (stacked on `feat/demo-cleanup`). Code: `listOpenOrders` in `src/server/stock.ts`, UI in the Stok tab of `/dashboard/pos`. No migration.

- **`GET /api/inventory/receipts` (new, proposed):** the POs of the outlet that still wait for goods, oldest first: `{poRef, poNumber, orderedAt, lines: [{itemId, name, unit, ordered, received, remaining}]}`. An order leaves the list when every line is complete.
- **Roles:** OWNER and STAFF, because both may receive goods (§2.3). No price or total for either; `supplierName` is added for OWNER only. `GET /api/purchase-orders` stays OWNER only.
- **UI:** "Menunggu barang datang" lists the orders. "Catat barang datang" fills in what is left, the user corrects it, and one `POST /api/inventory/receipts` with `poRef` records it. 0 means not arrived. The form for goods without a PO warns when an open order still waits for that item, so a delivery is not counted twice.

Proposed, needs Azfa: staff see the PO number and quantities, but not the supplier.

Not built: closing an order that will never be complete. It stays in the list.

### 2.19. Implemented by Sandy (26 Des 2026): the plan and PO drafts of an AI run

Status: **In review** ([PR #24](https://github.com/litelmurpi/techleague-apaya/pull/24)) on branch `feat/chat-plan-storage` (stacked on `feat/receive-purchase-order`). Code: `src/server/agent-runs.ts`, `storeChatPlan` in `src/server/plans.ts`. No migration, and no public HTTP behaviour changed: `/api/chat` does not use this store yet.

- **`getOpenPlan(actor, offerId)`** of `createRunStore(db)`: the newest plan of a menu the owner can still decide on, as `{planId, version, targetQty, priceIdr}`, or null. Pass it as `getOpenPlan` of the chat handlers in [PR #21](https://github.com/litelmurpi/techleague-apaya/pull/21). Null for staff.
- **`finishRun(scope, run, reply, pendingPlan?, plan?)`:** with `plan = {offerId, targetQty, priceIdr, budgetIdr, replaces}` a `COMPLETED` run of an owner also stores the promo plan and one PO draft per supplier, in the transaction that stores the reply and the run. The drafts wait in Persetujuan; nothing is approved. The owner reply uses the stored price, recalculated margin and threshold, and the actual draft status. Below-margin choices show the shortfall and available prices. Staff replies can count open tasks and active promos.
- **Calculated again:** margin, stock and totals come from the data of that moment, not from the snapshot the model worked on. A price below margin or an inactive menu is 409 `STALE_ACTION` or `OFFER_INACTIVE`. Over the budget or the spending limit the draft is stored as `BLOCKED`, like any other plan.
- **Replacing:** `replaces` must be the plan that is open now, or null when none is, otherwise 409 `PLAN_CHANGED`. Only that plan is superseded, with its undecided drafts. The rule-based Chat HQ uses the same function.
- **After a refusal** nothing is stored, `run` and `reply` are as the caller made them, and the run is still `RUNNING`, so the runtime can store its failure.
- **What the client sees:** after the commit `run` and `reply` hold what was stored: one `PO_DRAFT` card per supplier with the id, version and total of the row, the figures of the `pricing` and `stock` cards, the plan id of the poster, `resultRefs` and the reply text. Send `run.events` only after `finishRun` returns. A replay and a reload give the same.

Needs Ilyas (asked in the [review of PR #21](https://github.com/litelmurpi/techleague-apaya/pull/21#pullrequestreview-6513964887)): pass `plan` for a completed promo run.
Not built: the poster is kept in the card only, there is no `promo_artifacts` row for it.

### 2.20. Implemented by Sandy (26 Des 2026): `/api/chat` on the session and the database

Status: **In review** ([PR #25](https://github.com/litelmurpi/techleague-apaya/pull/25)) on branch `feat/chat-api-session` (stacked on `feat/chat-plan-storage`, with [PR #21](https://github.com/litelmurpi/techleague-apaya/pull/21) at `14cb880` merged in). Code: `src/server/ai-chat.ts`. No migration.

- **Routes:** `POST /api/chat`, `GET /api/chat/runs/{id}` and `GET /api/chat/conversations/{id}/messages` now use the session cookie, the run store (§2.16, §2.19), `loadMemory` (§2.15), the quota per user and address, and `getOpenPlan`. A finished promo run is a plan with drafts in Persetujuan.
- **No state in the process:** each request gets its own handlers, so a restart or a second server changes nothing. The last three messages of the user in the thread come from the database.
- **Off:** without a configured model for the role, or for an outlet that is not a demo, `POST` answers 503 `AI_UNAVAILABLE` before a run is reserved, so it costs no quota. The rule-based `/api/plans/chat` is unchanged and still serves the Chat HQ page.
- **Sales:** in a demo, `readFixture` carries the sales of the last 56 closed days, so `get_sales_summary` and the forecast work on the figures of Ringkasan. Today is not closed and gives `missing_data`.
- **Staff:** `get_my_tasks` and `get_active_promotions` read the tasks of the outlet and the promos the till can sell.
- **Not offered to the agents:** `complete_staff_task`, and `prepare_po_draft` and `prepare_staff_task` as tools of Ops. They write into memory only, so the chat would report work that no page shows. A task is made and completed in Tugas; drafts come from a promo goal to HQ.
- **Messages of a thread:** `GET /api/chat/conversations/{id}/messages` answers `{items, nextCursor}` like every other list (review of Azfa, 27 Dec), at most the newest 200 with `nextCursor: null`. A test compares the HTTP answer with the schema in OpenAPI, which now also has `runId` and `cards`.
- **Demand pattern:** Finance and Ops have the tool `get_demand_pattern`, which reads the stored `WEEKDAY_WEEKEND_DEMAND` of the outlet (§2.15). It works after a restart, directly and through HQ. Staff do not have it. Without a stored pattern it says `missing_data`. HQ and specialist read prompts include the server date in WIB. For yesterday, the sales interval starts yesterday and ends today (exclusive). Replies use the tool’s stock quantity, complete sales totals or outlet averages. Missing records are reported as missing. Staff receive operational stock only, without financial totals.

Changed in Ilyas's files, needs Ilyas's review: the answer of `getConversationMessages` (`chat-service.ts`), the tool `get_demand_pattern` (`read-only.ts`), the memory passed on by `delegate_read` (`runtime.ts`), `plan` of a completed promo run is passed to `finishRun` (`runtime.ts`, `chat-service.ts`), `recentRequests` in the loaded memory (`chat-service.ts`), `disabledTools` of the artifact store (`promo-tools.ts`, `read-only.ts`). Once PR #21 passes `plan` itself, that version replaces this one.

Open, for Ilyas:
- The prompts do not say what day it is, so a model cannot know the dates of "minggu ini" for `get_sales_summary`.

The Chat HQ page uses it since §2.21.

### 2.21. Implemented by Sandy (26 Des 2026): the Chat HQ page on `/api/chat`

Status: **In review** ([PR #26](https://github.com/litelmurpi/techleague-apaya/pull/26)) on branch `feat/chat-page-ai` (stacked on §2.20, with Wasima's `feat/frontend-integration` at `02e29f9` merged in). Code: `src/server/ai-history.ts`, `src/lib/ai-chat-view.ts`, `src/lib/chat-client.ts`, `chat-workspace.tsx`. No migration.

- **Which chat answers:** the server decides. `GET /api/plans/chat` now also returns `ai: boolean`: true when the session is a demo and the models of the role are configured. Then a message goes to `POST /api/chat`, otherwise to the rules as before. There is no `NEXT_PUBLIC_CHAT_API` flag.
- **When the AI does not answer** (a failed run, or the hourly limit), nothing is stored and the owner can press "Jawab tanpa AI", which sends the same message to the rules. Such replies are labelled "Berbasis aturan, tanpa AI". A 503 `AI_UNAVAILABLE` goes to the rules at once.
- **`GET /api/plans/chat`:** OWNER and STAFF, each only their own threads in that role. `items` holds the rule-based and the AI turns, oldest first, as `ChatMessage`; AI turns carry `ai: {conversationId, runId}`. STAFF only have AI turns. Before, STAFF got 403. This replaces the thread ids in `sessionStorage`, so a reload or another device shows the same conversation.
- **Price question:** an open one has `question: {conversationId, planId, version}` on its card, for the `SELECT_PRICE` action. An answered one has `closed: true`.
- **Threads:** a new conversation belongs to the agent of `target` (`HQ`, `FINANCE`, `OPS`, `CREATIVE`), to `HQ` for several agents, and to `STAFF` for staff.
- **Results of a specialist** (sales, stock, recipe, tasks, forecast and so on) are shown as rows, because the runtime writes no sentence about them.
- **STAFF without the AI:** the sidebar has "Asisten Staf" for staff. The rules only plan promos, so without configured models the page says that the assistant is off and points to POS and Tugas.
- **Lost connection:** the page follows the run with `GET /api/chat/runs/{id}` until it ends.

Changed in Ilyas's files, needs Ilyas's review: when a price passes but another plan of that menu is open, the run now ends with a `SELECT_PRICE` question for that one price and `replaces` in the pending plan (`runtime.ts`), and the reply says so. A plan held by the budget, a missing supplier or an unknown stock now names the reason (`chat-service.ts`).

Changed from Wasima's branch, needs Wasima's review: the stream parser, card mapping and error texts are kept; `use-server-chat.ts` and `server-cards.tsx` are gone, because history and PO drafts come from the server.

- **Live steps** (review of Azfa, 27 Dec): `agent.started` goes out when the model of an agent is asked, `tool.started` and `tool.completed` around each tool, all while the run is going on. Cards, text, `run.updated` and `run.finished` still wait for the commit. The page shows them as they arrive. A replay gives the same events in the same order.
- **Two runs in one thread:** the price question belongs to the turn that was sent last, on the page as in the run store (§2.16). The card of an older run that is answered later has `closed: true`.

For this, `src/lib/ai/progress.ts` is new, and `runtime.ts`, `finance.ts`, `read-only.ts` and `chat-service.ts` report to it. Needs Ilyas's review.

### 2.22. Implemented by Sandy (27 Des 2026): Kedai Kopi Pagi and moving between the example businesses

Status: **In review** ([PR #28](https://github.com/litelmurpi/techleague-apaya/pull/28)) on branch `feat/kedai-kopi-pagi` (stacked on §2.21). Code: `src/db/presets.ts`, `src/server/demo-history.ts`, `src/server/demo.ts`, `src/lib/demo-reset.ts`, `src/lib/session-role.ts`. No migration.

- **Preset `kedai-kopi-pagi`** is preset B of PRD §8 (AT-15): own menu (7 items), recipes, stock, suppliers and five synthetic weeks of sales, with weekdays as the busy days. All data is fictional. 40 Americano Regular at Rp18.000: HPP Rp4.630, margin 74,28%, 420 g of beans short, one draft of Rp160.000. The retail preset stays as regression (AT-15R).
- **`POST /api/demo/preset`** `{presetKey}`: returns the `Session` and a new cookie. The first visit creates that demo for the same two users; later visits find it again, so the business the visitor leaves keeps its plans, sales and orders. 400 for an unknown preset, 401 without a session, 403 outside a demo. Two clicks at once make one demo. Each demo has its own 24 hours.
- **Reset** replaces only the business on screen.
- **Pages** follow the session: switching in the sidebar calls the route first and then reloads the page data, and a reload shows the business of the session. Before, the switcher changed the browser only, so POS, Persetujuan and Audit Log kept showing the old shop.
- **Quantity in the rule-based chat:** the number right before a menu name now counts as the quantity ("40 Americano Regular"), also without "paket" or "cup".
- **One menu per plan** (review of Azfa, 27 Dec): a message that names several menus or several quantities ("Siapkan 10 Latte dan 20 Kopi Susu") gets a question and stores nothing, in the rule-based chat, in automations and in the AI chat (`runtime.ts`, reason `ONE_MENU_PER_PLAN`; needs Ilyas's review). The quantity always belongs to the menu that is planned. AI validation for #28: HQ must match the parsed menu, quantity and price before delegating to Finance. Missing or conflicting inputs and ambiguous amounts return AWAITING_INPUT with a clarification, without a draft. The parser accepts “untuk 60 orang” as a quantity and “39.000 per porsi” as a unit price.

A business the visitor makes is in §2.23.

### 2.23. Implemented by Sandy (27 Des 2026): "Buat usaha sendiri" on the server

Status: **In review** ([PR #29](https://github.com/litelmurpi/techleague-apaya/pull/29)) on branch `feat/own-business` (stacked on §2.22). Code: `src/server/demo.ts`, `src/server/business-data.ts` (`readNewBusiness`), `src/lib/session-role.ts`, `src/lib/demo-reset.ts`, `src/lib/workspace-store.tsx`. No migration: it is a demo workspace with `preset_key = 'custom'`. Before, this business existed only in the browser and was lost on a reload.

- **`POST /api/demo/business`** `{name, businessType, marginMinPct, spendingLimitIdr}`: all required, only `spendingLimitIdr` may be null (no limit); same rules as `/api/policy`, name 3 to 60 characters. Returns the `Session` and a new cookie, as OWNER. 400 `INVALID_INPUT` with `fieldErrors`, 403 for STAFF and outside a demo, 409 `BUSINESS_EXISTS` when the visitor has one.
- **With a demo session** the same two users own it, so the example shops stay. **Without a session** it starts one.
- **It starts empty:** no menu, stock, suppliers, sales or synthetic history. The owner fills it with the routes of Data Usaha (§2.8). POS, Chat HQ, `/api/chat`, Persetujuan, Evaluasi, Otomasi, reports, tasks and the audit log then work on it like on every other outlet.
- **One per visitor, for 24 hours** like every demo. **Reset** on it deletes it and returns to the visitor's Kedai Kopi Senja (a new one if there is none), after which a new business can be made. Reset on another shop leaves it alone.
- **`GET /api/session`** gains `ownBusiness: {id, name, businessType} | null`, also while the visitor looks at another shop. The browser builds the list in the sidebar from it, so a reload keeps the business. `POST /api/demo/preset` accepts `custom` to return to it; 404 when there is none.
- **Rule-based chat:** a menu is also found by its whole name, so short names ("Es Teh") and names inside other names ("Americano" and "Americano Large") work. The example prompt uses the owner's menu and a price that passes the margin limit.

One main outlet is enough for P0 (review of Azfa, 27 Dec). `outlets.name` stays the business name on the till, the poster and in the AI context, and the outlet is shown as "Outlet utama". The separate outlet name of PRD §4 comes with several outlets and needs a schema change.

### 2.28. Implemented by Sandy (30 Des 2026): recurring tasks the owner makes (P1-2)

Status: **In review** on branch `feat/custom-automations`, from `dev` `4812361`. Code: `src/server/custom-automations.ts`, `src/lib/custom-automation-view.ts`, migration `0014_custom_automations` (`custom_automations`, `custom_automation_runs`). Asked for by Ilyas on PR #34; the rules follow his demo. Owner only; staff get 403 and an audit row for writes. The report schedules of §2.11 are unchanged.

| Kind | Needs | What a run gives |
| --- | --- | --- |
| `REPORT` | | Revenue, gross profit, units, transactions and the best seller of yesterday; the last seven days for `weekly`, last month for `monthly` |
| `STOCK` | `offerId`, `targetQty`, `priceIdr` | What is short for that many portions, and PO drafts for it |
| `MARGIN` | `offerId`, `priceIdr` | Cost and margin at that price against the policy, with the lowest price that passes |
| `DRAFTS` | | How many PO drafts still wait, are blocked or must be recalculated |
| `NOTE` | `note` | The note itself |

- **Schedule:** `cadence` is `daily`, `weekdays`, `weekly` (Monday) or `monthly` (the 1st). `days` (0 = Sunday) replaces the days of the cadence. `time` is 07:00 to 23:00 on the clock of the outlet.
- **No model.** Every result is calculated from the database. The text of a note is stored and shown, never followed as an instruction.
- **Purchases stay with the owner.** A stock check only makes ordinary `PENDING` or `BLOCKED` drafts for Persetujuan. It makes none while a short item is in an open draft (also one past its 24 hours) or on an order that has not fully arrived; the run is then `LINKED`. It also makes none below the margin limit, or while the menu has another open plan, because only the owner replaces a plan (Azfa, PR #10).
- **One run per slot**, under the outlet lock and with a unique index. After a stop only the latest missed slot runs. A task that fails stays due and does not stop the others.
- **Results** go to the Inbox as `INFO` with kind `AUTOMATION`, the 20 latest. A run with `draftIds` is not repeated there: its drafts have their own entry. A `LINKED` run without them, because the item is already ordered and not yet here, is shown. An entry that ran 15 minutes or more after its slot says both times.
- **Audit:** settings and runs by hand carry the owner; a plan made by a schedule has `actorRole` `SYSTEM` and no actor.

| Route | Body and result |
| --- | --- |
| `GET /api/custom-automations` | `items` and `runs`, the 50 latest. Only reads |
| `POST /api/custom-automations` | `{kind, name, cadence, time, days?, ...}` with `Idempotency-Key`; 201. At most 20 per outlet, then 409 `AUTOMATION_LIMIT` |
| `PATCH /api/custom-automations/{id}` | `{version, ...}` with the fields to change, `enabled` to pause; 409 `VERSION_CONFLICT`. A change after a slot has passed first runs that slot as it was planned; pausing skips it. A task that fails can still be changed or paused. `days: null` returns to the days of the cadence |
| `DELETE /api/custom-automations/{id}` | Removes the task and its runs. Drafts it made stay |
| `POST /api/custom-automations/{id}/run` | `Idempotency-Key`; 201 with the run. Also while paused; the schedule does not move |

- **When they run: not exactly at their hour yet.** `GET /api/cron/dispatch` runs what is due, but `vercel.json` calls it once a day at 07.00 WIB. A sale or stock change in the outlet also runs its due tasks, so with the till in use they come close. A task of 21.00 in a quiet outlet runs the next morning. Exact hours need something that calls the same route more often, with `CRON_SECRET`.

For Ilyas:
- Send `kind` and the numbers of the form instead of a prompt: `agent`, `destination`, `prompt`, `note: true` and `report: true` of the demo are not used.
- Show next to the time of a task that it can run later: "Paling lambat dijalankan pukul 07.00 hari berikutnya." Do not promise the exact hour. A run has `slotAt` (planned) and `createdAt` (when it ran).
- `email` is 400. Your report emails (PR #40) can be connected to the runs once both are on `dev`, only to confirmed addresses.
- The inbox has a new `kind`, so a `Record<InboxItem["kind"], ...>` needs an `AUTOMATION` entry.

**Not built:** a page for these tasks, email, and an AI summary.

## 3. Chat API (Ilyas ↔ Wasima/Sandy)

`POST /api/chat` proposed JSON:
```json
{
  "conversationId": "existing-thread-or-null",
  "message": "Siapkan promo 50 paket harga Rp18000",
  "target": { "mode": "HQ", "agents": [] },
  "planRef": null,
  "clientMessageId": "stable-client-uuid"
}
```
Owner P0 HQ (target default HQ); Staff server enforces staff mode regardless of client, reject owner-only targeting; P1 `PERSONAL` exactly one specialist, `MULTI_MENTION` distinct 2–3. Thread isolation is the provisional default, subject to team review. Continuation from pricing card uses structured action `{type:"SELECT_PRICE",planId,version,priceIdr}` instead of free text authority; server revalidates plan, state and current costs. A temporary read failure after reservation keeps the same price choice open with AWAITING_INPUT. Reload restores the card. A new clientMessageId retries the choice and revalidates current data. Include conversation ID+clientMessageId and idempotency; user message <=500 chars. Provider chosen at server role config, not request.

**Local snapshot evidence (PR #18 preparation).** The async adapter saves the server-only pending plan with the awaiting run. On SELECT_PRICE, the adapter checks actor/conversation, current plan version and offered price while reserving the turn. A stale or already claimed selection returns 409. The runtime re-reads outlet context before continuing. Retrying a finished turn with the same clientMessageId replays stored SSE. Neon plan/run persistence and atomic plan/draft finalization are pending.

**Run reservation (PR #20 contract, local mock).** `beginRun` returns the run and whether it is new. The reservation and quota check happen together before model execution. `clientMessageId` is unique per outlet and user. Retrying the same payload, including a first message without `conversationId`, returns the original run without another quota charge. Reusing that ID with a different payload or conversation returns `409 IDEMPOTENCY_CONFLICT`. `getRun` is actor-, role-, and outlet-scoped. A run still `RUNNING` after two minutes is finalized as `FAILED` with replayable events. The database adapter and shared plan/draft transaction remain pending.

**Chat memory loading (PR #19 contract, local mock).** After reserving a new run, the chat handler calls the async loader with its authenticated workspace and outlet plus the resolved conversation and actor. The loader returns `{store, readFixture}` and that run uses the snapshot for both current outlet facts and scoped knowledge. Stored run replay bypasses memory lookup. The Senja mock verifies refreshed stock and that a second conversation does not inherit the first conversation's chat history. The database implementation, persisted conversation recall, and support for actual outlet data remain to be integrated.

**PR #21 review follow-up (local mock).** Price resume revalidates the selected offer and margin using current outlet data. A normal POS stock change alone does not invalidate the choice. Unavailable offers or prices that no longer meet margin return `409 STALE_ACTION`. A changed open-plan reference returns `409 PLAN_CHANGED`. The server-only pending plan can carry the owner’s explicit `budgetIdr` and the versioned `replaces` reference supplied by the trusted repository. A transient Ops failure keeps the price question open for a new turn. The adapter passes trusted `runBuckets` values to reservation and checks all buckets together. The SSE handler prepares result events for `finishRun`, then sends them only once persistence succeeds. A failed final write gets a failure reply and no result cards on replay. Atomic persistence of business plan/PO data and deployment IP attribution remain integration work.

Response proposal streaming SSE typed event envelopes (same structured DTOs can be adapted to AI SDK stream), field common `{type,runId,seq,createdAt}`; negotiate transport/AI SDK framing with Wasima. Before start regular HTTP error; after start error event+terminal status. Sequence monotonic per run, stable traceId per actual tool step. Example:
```text
run.started     {runId, conversationId, status:RUNNING}
agent.started   {subRunId, agent, modelId}
tool.started    {traceId, agent, tool, status:"running"}
tool.completed  {traceId, resultRef, safeSummary, durationMs, status:"ok"}
card.upsert     {cardId, kind, typedPayload, sourceRefs}
message.delta   {messageId, agent, textDelta}
run.updated     {status:"AWAITING_INPUT", pendingAction:{type:"SELECT_PRICE",planId,version,options:[...]}}
run.finished    {status:"AWAITING_INPUT", messageId, resultRefs}
```
Existing `Card`, `TraceStep`, `ChatMessage` from src/lib/workspace-model.ts reuse via adapter where compatible; extend metadata/Staff model and legacy ALL migration when needed. Do not send raw prompt/chain of thought, secret or forbidden tool fields. Final message and plan/run metadata persisted by service. Proposed GET /api/chat/conversations/[id]/messages and GET /api/chat/runs/[id] for reload/reconnect; if stream abort after service writes, client recovers persisted state and same clientMessageId does not create duplicate logical run. User retry revalidates stale plan. Existing 45s interactive / 8 steps / 15 runs per hour per session/IP targets; check root/subtask budget with model latency. Async result status separate from queued AI jobs.

## 4. Internal builder service contracts (Sandy ↔ Ilyas ↔ Azfa)

These are trust-bound TS interfaces by default. Jobs are durable, quota and recovery policies are summarized below.

| Operation | Input / result minimum | Test/invariant |
|---|---|---|
| getScopedContext | trusted ActorScope + requested entity refs -> typed scoped views, sourceRefs, policy/version | deny other outlet, staff field filter, latest source |
| getOffer/Stock/Quotes/SalesSummary | scoped IDs/period -> typed domain DTOs | source provenance, valid units/dates; latest/closed period |
| calculate/validate tool | input Zod role schema + scoped DTO -> result envelope | Azfa rules and engine, no SQL/side effects by model except authorized artifact service |
| getRelatedContext | scoped entity, relation allowlist, bounded result -> nodes/edges and source refs | connected business graph derives from canonical DB; no cross-tenant/global graph |
| getContextForTask / listRelevantInsights | trusted scope + task, subject refs, period/asOf and bounded limit -> fresh facts, current/historical insights and typed outcome/plan refs | same tenant/role allowlist, source/version/coverage, thread isolation; staff operational view only |
| upsertInsight / recordOutcome | trusted verified calculation or outcome, period, metricVersion, sourceRefs/hash, run/job ref -> typed versioned artifact/insight ref | idempotent revision; committed canonical facts only, invalidation on correction; no arbitrary LLM write or owner policy change |
| savePlan/Artifact | typed data, source/version, run/job ref, idempotency scope -> plan/version/draft/report/task/forecast ref | atomic writes, repeat returns same artifact, no approve tool |
| enqueue/claim/renew/finishJob | trusted evt/slot/lease scoped envelope -> job state/attempt/result ref | exclusive lease/token, expiry/retry, stale claim rejected |
| forecast adapter | series refs/values/dates/unit/cutoff/horizon -> forecast artifact result + model/version/coverage | chronological validation, actual/predicted separated, fallback valid |
| delivery service | reportId, approved schedule, verified recipientRef/idempotency -> delivery status | report persistence independent, provider transport PIC TBD |

Event envelope draft `{eventId,type,workspaceId,outletId,source:{entityType,id,version},occurredAt,payloadRef,policyVersion}`. Internal job includes `jobId,jobType,sourceRef,slot/period,scope,attempt,leaseToken,leaseUntil,dedupeKey,nextAttemptAt`; runner does not assume role OWNER. Job lifecycle: QUEUED → RUNNING → COMPLETED, RETRY_DELAYED, WAITING_OWNER/BLOCKED, FAILED or CANCELLED; stale claim is rejected and recovered by persisted lease. Retry makes no duplicate effects. Provider rate limits use Retry-After or bounded backoff; fallback only validated role model, same permission and authorized budget. Date/period dedupe, stock-threshold episode dedupe and forecast cutoff/version dedupe are separate keys. Approval/draft schema gap: existing po_drafts.promo_plan_id NOT NULL; stock/forecast procurement requires general sourceRef contract. Sandy and Azfa agree shape before automated draft writes.

### Shared Context Graph and evidence-backed learning (mandatory P0)

The team builds a connected business and agent memory layer over canonical Neon/PostgreSQL. It links data facts, conversations, plans, jobs/runs, decisions/results and validated prior outcomes. Existing P0 workflows remain intact. Ilyas owns context retrieval, memory orchestration and insight/learning jobs; Sandy owns scoped persistence, data/relations, event and service interfaces; Azfa owns metric definitions, coverage/threshold/trigger rules and insight validation. Wasima tests visible outputs and denial cases. No new graph database or graph visualization is required for MVP.

| Store | Required fields / relation |
|---|---|
| Thread/message | workspace/outlet and authorized participant, threadId, messageId, role, createdAt; link only to authorized plan/run. Raw conversation history stays per thread until explicit policy change. |
| Run/job/artifact (reuse existing and planned tables) | source/task scope, runId/parentRunId, threadId or jobId, role/task/status, timestamps/model, sourceRefs, typed resultRefs, pendingAction/version, sanitized trace. Link persisted approval/evaluation/receipt outcome to original plan and recommendation. |
| Business insight | scope, stable insightId, kind, subjectRef, periodStart/endExclusive, asOf, metricVersion/method, typed value, sampleCount/coverage, sourceKind, sourceRefs/version/hash, revision, status, supersedesId, producerRunId. CURRENT/STALE/SUPERSEDED/INSUFFICIENT_DATA. Use existing source records instead of duplicating every sale. |
| Context link (only when existing FK insufficient) | scoped fromRef, allowlisted relationType, toRef, source/version/visibility; unique in scope. No cross-tenant references. |

`getContextForTask` supplies role-filtered facts, relevant current insight refs, linked historical artifact refs and missing issues given task type, subject/plan/thread/job refs and optional period. Scope role/outlet is trusted session or lease, never model supplied. `getRelatedContext` follows authorized typed edges (proposed bounded depth 2 and max 20 result refs); `listRelevantInsights` queries current insights and explicitly requested historical results. `upsertInsight` is a trusted internal calculation operation; it validates source scope, metricVersion, result and sourceHash, deduplicates by scope/kind/subject/period/metricVersion, and returns stable ref/revision. `recordOutcome` uses existing authorized artifact/evaluation/receipt/approval references and preserves actual vs predicted/synthetic source; no free-form LLM financial facts or arbitrary memory writes. Correction event invalidates relevant insight revision and enqueues one recompute for the affected period. Stale insights are historical only, current actual facts are read before decisions. Source revisions are immutable for audit. An unclosed/insufficient period must produce insufficient-data state and never a fabricated number. Existing approval and policy controls apply unchanged.

Minimum insight kinds and data flow:

- `WEEKDAY_WEEKEND_DEMAND`: daily closed-period calculation; use fully observed local days, mean units per weekday/weekend and sample counts; compute relative lift only when weekday mean is positive. Proposed minimum coverage is 28 closed days with at least four observed weekend and ten observed weekdays; Azfa validates thresholds as implementation detail. Synthetic Senja 32-day expected example: nine weekend days / 563 units, 23 weekdays / 1,328 units, means 62.5556 and 57.7391, relative difference +8.3417% (observed fixture only, not proof of real customer behavior).
- `STOCK_SHORTAGE_EPISODE`: deterministic threshold/recovery from committed stock movements; link item, threshold, open/closed event refs and outcome/staff task/receipt. Dedup active episode; current stock always read directly.
- `PROMO_OUTCOME`: committed evaluation links target/actual units, revenue/COGS/profit, source, plan version and previous recommendation/owner decision. Future HQ/Finance/Ops retrieve applicable prior outcomes and revalidate current cost/stock/policy. Forecast refs remain predictions with versions/cutoff, not observed sales.

POS transaction atomically persists sale/BOM snapshot, movements and outbox event. Context read sees committed current values on next query; no whole-graph rebuild or model call per sale. Closed-period insight refresh reuses daily/monthly scheduler; campaign evaluation updates outcome refs, correction invokes recomputation with stable job keys. Staff can access operational data/tugas only: no financial insights, owner reports, private thread/history or supplier costs via graph, run refs or stream. HQ delegates only permitted context, Finance reads numeric observations/outcomes, Ops reads operational stock/forecasts/episode outcomes, Creative receives safe validated promo inputs. Scope is fixed; exact internal service exports and DB columns are coordinated during implementation.

Shared HTTP contract additions are projections on existing analytics/report/plan/evaluation/run routes (`BusinessInsight`, `SourceRef.sourceKind`, context and outcome refs). No public generic memory writer or raw graph query. Owner insight summaries return typed values, period, source and revision; staff run context refs must be role filtered. Model/tool memory retrieval uses same internal service scope. Public OpenAPI documents DTOs and the current routes, including provenance on persisted result refs. Internal methods above are TypeScript contracts and do not require new publicly exposed endpoints.

AT-22: after restart retrieve relevant eligible prior outcome + fresh canonical data; deny other tenant and Staff finance access. AT-23: deterministic closed-period calculation with coverage, replay same revision, correction stale/recompute, missing history explicit. AT-24: new promo reuses prior outcome with current facts; no approval or inventory mutation without authorized service. Verify on synthetic Senja/Pagi and DB integration before marking done.

### Multi-model orchestration and tools ownership

HQ uses the highest available authorized reasoning tier, with configurable model per agent (Finance/Ops/Creative/Staff) from MVP. Gemini is first integration; exact providers/models depend on available API, quota, cost and role evaluation. Chat requests can be routed by HQ; deterministic event/job types route directly to the relevant role without redundant HQ model call. Shared business graph uses source-linked entities, refs, current versions and role-filtered queries from canonical backend data. Thread memory initially isolated; shared plans and validated business artifacts are reusable across agent roles. HQ delegates typed subtasks and receives typed results; no model can grant itself permissions.

| Role | Initial tool contracts |
|---|---|
| HQ | get_outlet_context, get_related_context, delegate_agent; scoped goal, state and result refs |
| Finance | get_offer_cost, evaluate_margin, propose_pricing_options, get_sales_summary, get_campaign_evaluation, get_demand_forecast; deterministic outputs from service/engine |
| Ops | get_inventory_status, check_stock, compare_supplier_quotes, get_demand_forecast, prepare_po_draft, prepare_staff_task; authorized draft/task only |
| Creative | generate_promo_poster on validated plan/version; personal preview read-only |
| Staff | get_staff_context, get_menu_recipe, get_operational_stock, get_active_promotions, get_my_tasks; operational projection only |
| TimesFM | Numeric history/cutoff/horizon input; versioned forecast with coverage/status and validated baseline fallback |

Each tool returns a typed status/data/sourceRefs/issues envelope; LLM input cannot supply actor scope, cost/threshold as trusted authority, or a free SQL query. Tool wrapper validates ownership, state, fresh source, and policy. Azfa owns rules and input/output semantics, Ilyas execution, Sandy canonical persistence; the initial signatures and exact DTOs will be frozen together.

## 5. Implementation alignment 21 Dec — v0.2 contract and fixed P0 scope

1. **Azfa + Ilyas:** approve prompt/role tool input/output and canonical metric definitions, margin and stock/purchasing state rules, direct job triggers, threshold/lead time/safety-stock, draft/tugas generation, forecast use; which tools ready first, mock signatures and acceptance; define insight metrics, coverage, correction eligibility and outcome validation.
2. **Sandy + Ilyas:** session/ActorScope DTO, repositories/graph projection, persistence plan/result/threads/run, SSE/reload dependency, POS sale/void/receipt snapshot, draft-without-promo schema, event/claim/lease/retry contracts, report/forecast/task storage, safe staff field projection, email opt-in/verification and PIC transport. Confirm host scheduler and worker interface; sign off minimal service type exports including scoped memory retrieval, versioned insight, outcome links and invalidation.
3. **Wasima + Sandy/Ilyas:** UI streaming event schema and card adapter, role navigation, existing UI bindings, empty/loading/denied/error/reconnect states, fixture shared, UI QA acceptance and mobile.
4. **All:** model config/credentials/approved data tier/budget, shared chronology/timezone/cutoff, job defaults/priority, thread cross-context (default isolated), Graphify vs product connected graph, P0/P1, integration branch strategy, acceptance ownership and checkpoint.
5. Evidence of agreement: annotate each interface Accepted/Changed/Blocked and its owner in this spec, fix spec/plan/task and memory, publish sanitized shared contract only with Ilyas permission. Test contract with fixtures/mocks before integration. API names/DTOs remain draft until each owner agrees; no need wait for whole backend to begin isolated foundation after Ilyas authorizes.
