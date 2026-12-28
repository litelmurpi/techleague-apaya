# AI Headquarters — Design foundations

Status: living baseline from the existing landing and dashboard, 20 December 2026; dashboard v2 replaced the first dashboard on 28 December 2026 (proposed, pending team review). Update as components evolve. The implementation source for global tokens is [`src/app/globals.css`](../src/app/globals.css). Product scope and roles follow [PRD](PRD-AI-Headquarters-Tech-League-2026.md). Keep UI changes aligned with this document and record significant revisions in [PROJECT-STATUS](PROJECT-STATUS.md).

## Design maturity and priorities

This is a small, evolving baseline derived from the current landing and dashboard. The immediate project priority is system architecture and functional integration: reliable data, agent runtime, memory, automation and POS. Apply these foundations to new UI as features are built, improving shared tokens and this guide incrementally whenever practical. Schedule broader visual refinement, consistency fixes, responsive polish and a complete accessibility review once the core flows work. The current appearance and token choices are provisional and may evolve with the product.

## Product and layout

AI Headquarters helps coffee-shop owners manage operational decisions, promo, stock and autonomous agent work. Landing explains the product and provides demo access. Dashboard is the daily workspace for owner; POS is a dedicated staff-first working screen within the same app. The current landing and dashboard are baseline UI, including legacy mockup copy and demo behavior. Bring copy and new screens into the current coffee shop scope during feature implementation.

- Landing: fog/light neutral canvas, dark demonstration bands, product imagery and generous editorial spacing. Preserve the existing section hierarchy and working demo; place relevant real product functionality at the center. Keep its CSS scoped to `.cnl-root` or `.ob-root`.
- Dashboard (v2, `src/components/dashboard-v2`): neutral canvas, rounded cards, a top bar with the main pages and a floating dock for the rest. Prioritize decisions, analytics, tasks and action; HQ chat remains a separate communication workspace. Use an existing panel/list/table only if it serves the task.
- Owner gets analytics, finance, approval, data, automations, reporting and agent communication according to PRD. Staff default POS, operational stocks, active promotions, assigned tasks/notifications and scoped assistant. Server must enforce permissions; UI controls alone are not authorization.
- On mobile: the top bar gives way to one dock at the bottom, with the remaining pages behind "Halaman lain"; panels take the full width. POS controls and critical actions remain reachable with keyboard/touch and visible during any transaction stage.

## Color tokens

Global tokens use `--hq-*` (shared brand/foundations) and `--d-*` (dashboard semantic theme). Reuse existing component scopes (`--cnl-*`, `--ob-*`, `--hqc-*`) for layout-specific requirements; alias shared colors instead of re-declaring when meaning matches. Dashboard theme switch sets `html[data-theme="dark"]`, native UI `color-scheme`, and persisted user preference. Landing uses its own existing scoped theme; avoid leaking dashboard theme into marketing sections.

| Purpose | Token | Light | Dark dashboard |
|---|---|---|---|
| Canvas | `--d-canvas` / `--hq-bg` | #f7f7f5 | #0b0b0c |
| Primary surface | `--d-surface` / `--hq-surface` | #ffffff | #141414 |
| Secondary surface | `--d-soft` | #efefec | #1d1d1e |
| Raised/selected neutral | `--d-soft-2` | #e5e5e1 | #282829 |
| Primary foreground | `--d-ink` / `--hq-ink` | #111211 | #ededeb |
| Supporting foreground | `--d-mute` | #5c5f5b | #a9a9a6 |
| Secondary foreground | `--d-faint` | #6f726d | #8f8f8c |
| Divider/strong divider | `--d-line`, `--d-line-strong` | 9% / 16% ink | 8% / 16% white |
| Rail | `--d-rail`, `--d-rail-2` | #0b0b0c / #171717 | #070708 / #171717 |
| Agent/focus accent | `--d-agent` / `--hq-agent` | #2566d4 / #2a6ee0 | #86adff |
| Success | `--d-ok`, `--d-ok-bg` | #127234 / #e6f4eb | #5fd68f / semantic tint |
| Warning | `--d-warn`, `--d-warn-bg` | #8f5300 / #fcf0d9 | #f3c46e / semantic tint |
| Failure/blocked | `--d-danger`, `--d-danger-bg` | #b42318 / #fdecea | #ff9e95 / semantic tint |
| Stale/conflict | `--d-stale`, `--d-stale-bg` | #a4470f / #fdeee3 | #ffb47e / semantic tint |

Use matching foreground/background/line tokens for semantic status in both themes. Brand landing accent `--hq-landing-accent` is muted graphite #3f423e; the main button remains high-contrast ink. Agent blue is reserved for AI actions/focus. Agent identity is shared across overview and HQ chat: `--d-agent-hq` (ink), `--d-agent-finance` (green), `--d-agent-ops` (blue), and `--d-agent-creative` (magenta). Role label and relevant icon remain visible; color never carries status or identity alone. Status alerts inside cards use the liquid glass `.d-glass` box (even tint, no glow or sheen) with `--tone` set to a semantic color (`--d-ok`, `--d-warn`, `--d-danger`, `--d-stale`); plain information stays unboxed. Charts use `--d-chart-1` to `--d-chart-4` in that order (blue, teal, violet, olive), with `--d-chart-context` gray for "the rest". Each theme has its own values, checked for color-blind separation and contrast; do not swap in agent or status colors. Green and red in charts only mean better or worse than the previous period, and always come with an arrow. Avoid adding unrelated colors to screens. Legacy raw colors in scoped components migrate when those sections are touched.

### Dashboard v2 scope

Inside `.cb` the dashboard uses `--cb-*` tokens (`kerangka.tsx`) and `rk-*` classes (`bagian.tsx`); `--d-*` stays for the login page, the poster and the loading screen. Four palettes (Mono, Pastel, Ocean, Sage) change the neutrals only. `--cb-up`, `--cb-down` and `--cb-warn` keep their meaning in every palette.

## Typography and sizing

- Landing uses Plus Jakarta Sans (`.hq-jakarta`); use existing fluid display headings rather than adding a new font. Small marketing UI and body content should remain readable. Dashboard v2 uses Urbanist (`--font-urbanist`); login uses Inter.
- Dashboard hierarchy follows existing 14–15px body/control, 12–13px secondary text, 11.5–12px small status label, page titles and primary metrics larger according to importance. Use `tabular-nums` for comparable values; label Rupiah, quantities and periods consistently.
- 4px spacing rhythm via Tailwind utilities (`gap-2`, `gap-3`, `gap-4`, `gap-5`, `p-4`, `p-6`). Keep related items close and larger separation between sections. Existing overview width 1320px; use flexible min-width 0 for columns and responsive layouts.
- Login keeps `--hq-radius-panel: 14px` and `--hq-radius-control: 9px`. Dashboard v2 cards use 20 to 26px, controls are pills of at least 44px on touch. Do not impose identical sizes on all screens.

## Components and usage

| UI pattern | Existing implementation |
|---|---|
| Card, heading, side panel | `Kotak`, `Judul`, `PanelKanan`, `Konfirmasi` in [`bagian.tsx`](../src/components/dashboard-v2/bagian.tsx) |
| Buttons | `cb-btn`, `cb-btn-ink` for the one primary action; every write goes through `useKirim`, which locks the button and shows the refusal of the server. Login uses `Btn`. |
| Forms | `Isian` with `cb-input`; persistent accessible label, unit and inline field error. Login uses `Field`, `inputCls`. |
| Status | `rk-status` with text; up or down with `TandaArah` (icon, word and colour). States a person must act on cannot share ambiguous colors. |
| Charts | [`grafik.tsx`](../src/components/dashboard-v2/grafik.tsx): `useSorot` (pointer, touch and arrow keys), `Petunjuk` (readout), `Tren` (trend line), `Batang` (bar). See the chart rules below. |
| Empty state | `Kosong` with helpful action when appropriate; differentiate empty, unavailable, loading, permission error and failure. |
| Navigation | [`kerangka.tsx`](../src/components/dashboard-v2/kerangka.tsx): top bar, dock and pages per role; one route folder per page in `src/app/dashboard`. The active marker can be tapped or dragged and snaps to the nearest page ([`geser.tsx`](../src/components/dashboard-v2/geser.tsx)); buttons, keyboard and screen readers work without dragging. |
| Agent communication | [`chat-view.tsx`](../src/components/dashboard-v2/chat-view.tsx) with one character per agent; [`alur.ts`](../src/components/dashboard-v2/alur.ts) explains the figures of the calculation engine and never invents thoughts for a model. |
| Landing | [`cairn-agents-landing.tsx`](../src/components/ui/cairn-agents-landing.tsx), [`nalarx-sections.css`](../src/components/landing/nalarx-sections.css) scoped marketing visuals and existing demo. |

Use accessible Lucide icons consistently with text labels. Icon-only controls need an accessible name. Links and buttons have clear action labels; use functional copy in Indonesian. No generic intro paragraph, redundant labels or decorative statuses. Provide context-specific help only where decisions or recovery require it. Disclosures use plus/minus when needed. Touch/keyboard access must not rely on hover. Focus remains visible in both themes; respect `prefers-reduced-motion` and avoid unnecessary animations. Never hide critical status or decision evidence in inaccessible tooltips.

## Data and evidence presentation

Owner analytics shows period and meaningful comparison with actual transaction metrics. Separate real/synthetic/forecast labels; zero is distinct from unknown, missing or insufficient data. Memory-backed reports and insights show relevant period, provenance or freshness, and actionable decision. Staff screens expose operational data only. Approval displays validated totals, source/version and action consequence; agent suggestions remain proposals before approval. No separate Context Graph visualization in MVP.

### Chart rules

- Bar charts use one ink colour. Up or down against the previous period is an arrow in the bar and a word in the readout; a status (short, below the margin floor, over the limit) is text beside the bar.
- In badges and trend lines green means higher and red means lower, always with an icon and a word. A day or hour that is not over is hatched and not judged.
- The previous period is a dashed line or marker in the same chart, on the same axis.
- Every chart with a time axis shows the date, value, previous value and change under the pointer, also by touch and with the arrow keys. The same values are in the card or in a table for screen readers.
- Bars of a list carry their main value next to them; the readout only adds the breakdown.

## Implementation workflow

1. Read the product scope, current design baseline and existing related component before adding UI.
2. Prefer `globals.css` semantic tokens and shared dashboard primitives; use local CSS for layout-specific behavior. Avoid rewriting `globals.css` per feature; change token only if the shared meaning changes. Maintain existing Tailwind cascade and visual scopes. No universal reset beyond framework styles.
3. Update this file when a significant design refinement changes shared tokens, component conventions, typography, layout patterns or role navigation. Routine UI fixes, copy edits and local spacing adjustments follow the existing guide without requiring a documentation edit. Update `PROJECT-STATUS.md` with verified changes and next step in the authorized branch/PR. Feature-specific work can progressively migrate legacy raw values to tokens rather than large visual rewrites.
4. Test desktop/mobile layout, theme and keyboard/focus where relevant, and check role-specific UI/data behavior during backend integration. Run tests/typecheck/lint that apply. Review all user-facing text, states and controls before marking done.
