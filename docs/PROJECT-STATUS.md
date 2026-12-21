# PROJECT STATUS — AI Headquarters

Last updated: 20 December 2026 by Ilyas (MVP v1.7 scope update). This document is maintained by all four builders. Read [AGENTS.md](../AGENTS.md) for the mandatory update workflow. Scope and acceptance are in the [PRD v1.7](PRD-AI-Headquarters-Tech-League-2026.md); ownership is in [jobdesk](JOBDESK-TIM.md).

## Current milestone

Align implementation interfaces for the locked P0 scope on 21 December, including shared memory/learning. Scope requirement is fixed; use review to resolve concrete DTOs, persistence and delivery sequence. Target the PRD checkpoint on 23 December for the core P0 flow (promo, Finance, Ops, approval, and PO/audit after reload) and verify POS/event flow as integration becomes available. Scope and dates follow PRD and team agreement. [API contract PR #1](https://github.com/litelmurpi/techleague-apaya/pull/1) was merged into `dev` at `50b6fdc`. The Markdown, OpenAPI 3.1.1 and Swagger UI are available under `docs/api/`; implement against that contract and coordinate unresolved details.

## Builder progress

| PIC | Current workstream | Status and evidence | Next action / dependencies |
|---|---|---|---|
| Ilyas | AI runtime, HQ/multi-model, scoped tools, shared Context Graph/memory/learning, chat, AI job runner/forecast | **Fixture-based foundation ready** on `feat/ai-foundation` (commits `5ce9cce`, `c9996fd`). Synced with dev including API contract at `50b6fdc`; 99/99 unit/mock tests and typecheck reverified. Earlier targeted lint and synthetic Senja fixture CLI passed. Real provider, backend and UI not verified. | Review tool/context contracts, confirm credential/model setup, implement scoped retrieval, persistent memory and outcome reuse with Sandy, run insight refresh with Azfa rules, then job runner and TimesFM. |
| Azfa | Business tools, prompt semantics, trigger/rule design, insight metric and coverage | **Needs PIC update**. Existing deterministic engine in `src/lib/umkm-engine.ts` is available. Shared API PR merged; independent implementation status not verified. | Review tool signatures, numeric semantics, thresholds, weekday/weekend demand, stock episodes, promo outcome/coverage, forecast use and approval conditions with Ilyas/Sandy. |
| Revaldy (Sandy) | Sessions/Neon, POS/BOM/stock ledger, event dispatcher/job persistence, shared memory and insight persistence, approvals and new operational UI | **Needs PIC update**. Schema and browser mockup exist on dev; real service progress not independently verified. | Confirm ActorScope, canonical BOM/version, atomic sale/void, artifact/memory links, versioned insight and stale/recompute interface, job contract; align with Azfa and Ilyas. |
| Wasima | Frontend integration, QA and competition material | **Needs PIC update**. Existing landing/dashboard mockup is available; integration and QA progress not independently verified. | Agree SSE events/cards, role navigation and acceptance tests with Ilyas/Sandy; report browser/QA evidence including AT-22–24. |

Use statuses Planned, In progress, Blocked, Local ready, In review, Done (with evidence), or Needs PIC update. Local ready means verified locally; team integration and live acceptance still require separate evidence. Update the relevant row with branch/PR, test result and next step. Avoid percentages unless the team defines measurable acceptance or milestones.

## Implementation alignment (scope locked)

| Topic | Owner(s) | Needed outcome |
|---|---|---|
| Tools and data | Azfa, Ilyas, Sandy | Freeze exact typed input/output/error, source/coverage/version, canonical BOM, stock and supplier rules. |
| Shared services | Sandy, Ilyas | ActorScope, thread/run/plan/insight persistence, graph relation projection, source version and invalidation, event/job types, claim/renew/finish, dedup, source-independent procurement drafts. |
| Autonomous work | Azfa, Ilyas, Sandy | Trigger thresholds, closed-period insight refresh, outcome reuse, schedule/timezone, forecast policy, staff tasks, report delivery and retry/lease policy. |
| Model and chat | Ilyas, Azfa, Sandy | Authorized role models and quotas, fallback, synthetic evaluation, thread isolation (currently isolated by default, review before enabling cross-thread retrieval). |
| UI / QA | Wasima, Ilyas, Sandy | Stream/trace/cards, reload, empty/error states, role access and acceptance ownership. |

### Connected business context

**P0 mandatory, accepted by Ilyas.** Shared memory and learning are part of existing HQ and closed-loop evaluation. Typed implementation names and sequencing are for builder alignment. Inspired by [Nalar Brain](https://nalarx.com/) and documented in the shared API proposal (`getRelatedContext` and role-scoped data). Product context uses canonical PostgreSQL/Neon records, related IDs and read-only tools. Example: sale → line → menu version → BOM ingredient → stock movement → current stock → forecast/quote → Ops finding/draft; valid reports/plan/artifacts also retain their own IDs, source refs and versions. Finance, Ops, Creative, HQ and Staff access only relevant, authorized context. The backend fetches fresh data after transaction commits, with actual/forecast/synthetic labels. HQ passes typed artifact refs to agents, and conversation memory remains scoped to thread until the team agrees otherwise. No PO approval or implicit stock mutation via model tools.

Ilyas leads graph retrieval, shared context packing and insight/learning execution. Sandy supplies canonical relations, role-scoped queries, versioned memory/insight and outcome storage, committed events and invalidation. Azfa defines deterministic metrics, sufficient coverage, trigger/rule validation and tools. Minimum P0: previous outcomes reusable by authorized agents, weekday/weekend demand observations with source/period/coverage, stock episodes, stored promo outcomes, fresh retrieval after committed data changes, and idempotent correction/recompute. AT-22–24 prove restart/role isolation, pattern/revision and closed-loop outcome reuse. Graph visualization remains post-MVP. Implementation sequence: (1) Sandy and Ilyas bind scoped canonical context and memory stores, Azfa provides metric/tool semantics; (2) durable plan/run/outcome links and revisioned observations; (3) event/cron insight refresh and retry/correction handling; (4) retrieval of prior outcomes under fresh policy and AT-22–24. Use the detailed PRD section “Shared Context Graph dan learning loop” and API PR v0.2 for required inputs, outputs and invariants. The local fixture projection exists; product database retrieval, persistent memory and event-driven updates remain planned. The [Graphify project](https://github.com/Graphify-Labs/graphify) provides developer knowledge graphs and can be evaluated for suitable runtime graph traversal, subject to freshness, security and evidence. Keep developer index separate from live business graph; no raw business data, credentials or private datasets in the repository or developer index.

## Milestone / decision log

| Date | Decision or evidence | Follow-up |
|---|---|---|
| 20 Dec 2026 | PRD v1.6 and jobdesk on dev; coffee shop MVP, two roles, POS/BOM, event/cron and multi-model HQ. | Maintain PRD scope. |
| 20 Dec 2026 | Shared API contract draft (Markdown + OpenAPI + Swagger UI) in PR #1. | Review and freeze affected interface schemas with builders. |
| 20 Dec 2026 | Ilyas local AI foundation reported ready with 99/99 tests; live provider and integration remain pending. | Review and test cross-builder boundary. |
| 20 Dec 2026 | Shared living status and root agent rules published to dev. | Every builder updates the relevant row after progress/change/task completion. |
| 20 Dec 2026 | PRD v1.7 locks shared Context Graph, persistent memory and evidence-backed learning within existing P0 groups. | Deliver role-scoped storage/retrieval, insight jobs and outcome reuse (AT-22–24); align exact implementation contracts in PR #1. |
| 20 Dec 2026 | UI design foundation on `feat/design-foundation`: shared CSS tokens, DESIGN.md and builder guidance. UI branch: 78/78 tests and TypeScript check passed; landing and owner dashboard light/dark browser checks passed. | Prioritize system architecture and integration. Evolve shared design tokens and guide with significant changes, then polish the UI when core flows are functional. |
| 21 Dec 2026 | API contract PR #1 merged; Ilyas verified the fixture-based AI foundation against the latest dev (99/99 tests and typecheck). | Continue live provider evaluation and canonical data/memory/chat integration; runner and TimesFM remain planned. |

This file is a compact team handoff. Each builder can maintain private detailed notes separately. Update evidence and blockers as they change; avoid including private data, direct API keys, transcripts or unverified claims.
