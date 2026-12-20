# AI Headquarters — team project instructions

## Before each task

1. Inspect the current branch/worktree and Git status. Read [project status](docs/PROJECT-STATUS.md), [PRD](docs/PRD-AI-Headquarters-Tech-League-2026.md), and [team responsibilities](docs/JOBDESK-TIM.md). If this checkout is behind `dev`, inspect the latest shared status before making decisions; preserve local changes.
2. Read the relevant shared API and OpenAPI contract under `docs/api/` when available. While [PR #1](https://github.com/litelmurpi/techleague-apaya/pull/1) is pending, treat it as a proposal. Confirm unresolved API/schema/tool changes with the responsible builder.
3. Identify the task, owner, acceptance, dependencies and actual code paths. Reuse existing deterministic engine and UI; choose the smallest complete change. Read installed Next.js version docs before framework changes. Use Karpathy Guidelines/Ponytail when available; apply the underlying principles on every coding task. For UI work, read [DESIGN.md](docs/DESIGN.md), reuse `src/app/globals.css` semantic tokens and shared UI components, and update DESIGN.md only for significant design changes or changes to shared tokens, component conventions, or layout patterns. Routine styling and minor fixes follow the existing guide without requiring a documentation edit. Use Modern Web Guidance and Ilyas UI/UX when installed.

## Shared living documentation — required

Every builder and coding agent must keep `docs/PROJECT-STATUS.md` accurate as part of the current task. Update the relevant owner row and action/decision before ending a meaningful work session, even if work is blocked. Record:

- what changed, current status, affected branch/PR and relevant path or interface;
- actual verification result (command/test, mock vs live), outstanding work and blocker/next owner;
- agreed decisions or proposed changes, with date and affected PIC. Do not mark another builder's work done without evidence.

Use one current row per workstream. Append a short dated entry only for material milestones, decisions or blockers; rely on Git history for routine edits. For approved scope changes update PRD, for ownership changes update jobdesk, and for public HTTP changes update OpenAPI and relevant API contract together. Mark proposals pending review until affected builders agree. If another builder updates the status concurrently, reconcile their evidence and preserve their changes. Commit the shared status with the related work or in a small docs-only change when authorized; it becomes shared when the change reaches `dev`. A local/private implementation may be labelled local and should become previewable through its own reviewed PR.

## Code and collaboration

- Feature branches from `dev`, one coherent feature per PR; use `feat/`, `fix/`, `docs/`, `refactor/`, `test/`, `chore/` or `hotfix/` with lowercase kebab-case. Conventional Commits `type(scope): description`. Keep `master` for approved release. Review and test before merging into `dev`. Commit/push only with the working builder's explicit authorization; no auto-push or force-push. See [Conventional Branch](https://github.com/conventional-branch/conventional-branch) and [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/).
- All role and outlet permissions are enforced server-side. Staff cannot retrieve owner financial data. Use canonical BOM and deterministic calculations, validate inputs/units/versions, preserve idempotency for POS, stock and approval. AI never approves PO, pays, changes policy or writes transactions directly. Use synthetic fixtures and report mock vs live evidence accurately.
- Keep credentials, actual customer/business data, private reference datasets and personal agent notes out of Git and logs. Use `docs/local/` or `AGENTS.local.md` for private context. Do not include private notes or data in shared updates.
- Run relevant tests, typecheck, and security/negative cases before marking work done. If modifying UI, also check owner/staff views and relevant mobile states.

## Graphify and product agent context

[Graphify](https://github.com/Graphify-Labs/graphify) is an optional local developer index. When installed, query the graph for relevant code relationships and confirm against actual source and canonical documentation. Refresh the local code graph after meaningful changes and refresh semantic docs after important decisions. Use an ignore configuration excluding private docs/data and secrets. The shared project status is authoritative for team progress; generated graph files are local and may lag a branch. Do not commit generated graphs or put live business data in the developer index.

Product AI uses a separately scoped business graph as documented in [project status](docs/PROJECT-STATUS.md#connected-business-context). Ilyas owns retrieval/runtime integration, Sandy owns canonical data and persistence, Azfa owns business tool rules. Agent role/tenant authorization and fresh committed business facts govern every retrieval.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
