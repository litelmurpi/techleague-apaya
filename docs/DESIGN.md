# Kopilot — Design foundations

Status: describes the Kopilot UI of [PR #40](https://github.com/litelmurpi/techleague-apaya/pull/40), 30 December 2026 (pending team review): new landing, sign-in, sign-up and staff invites, on dashboard v2. The colours, fonts and surfaces are in [`gaya.ts`](../src/components/dashboard-v2/gaya.ts), not in `globals.css`. Product scope and roles follow the [PRD](PRD-AI-Headquarters-Tech-League-2026.md), which still uses the working title AI Headquarters. Keep UI changes aligned with this document and record significant revisions in [PROJECT-STATUS](PROJECT-STATUS.md).

## Design maturity and priorities

This is a small, evolving baseline derived from the current landing and dashboard. The immediate project priority is system architecture and functional integration: reliable data, agent runtime, memory, automation and POS. Apply these foundations to new UI as features are built, improving shared tokens and this guide incrementally whenever practical. Schedule broader visual refinement, consistency fixes, responsive polish and a complete accessibility review once the core flows work. The current appearance and token choices are provisional and may evolve with the product.

## Product and layout

Kopilot helps coffee-shop owners run the work that follows a sale: stock, profit, shopping, promos and reports. The landing explains that automation, the dashboard is the daily workspace of the owner, and the till is a staff-first screen in the same app.

- Landing (`src/components/landing`): one section per screen (`100svh`), from one sale to the report. Lead with what runs by itself and the problem it solves; a promo is one feature among others. The copy is in `isi.ts`. Text scenes follow the scroll (`gerak.tsx`) and are laid out one after another when the screen is short or motion is reduced.
- Demo (`/demo`, `src/components/demo`): runs in the browser only. The CSP of `next.config.ts` blocks `/api` there, so it can never read or write the database. The landing shows it in a frame.
- Sign-in, sign-up and staff invite (`/login`, `/daftar`, `/undangan`): form on the left, photo on the right, no photo on small screens. The two demo buttons on `/login` stay, so judges can open the app without an account.
- Dashboard (v2, `src/components/dashboard-v2`): neutral canvas, rounded cards, a top bar with the main pages and a floating dock for the rest. Prioritize decisions, analytics, tasks and action; HQ chat remains a separate communication workspace. Use an existing panel/list/table only if it serves the task.
- Owner gets analytics, finance, approval, data, automations, reporting and agent communication according to PRD. Staff default POS, operational stocks, active promotions, assigned tasks/notifications and scoped assistant. Server must enforce permissions; UI controls alone are not authorization.
- On mobile: the top bar gives way to one dock at the bottom, with the remaining pages behind "Halaman lain"; panels take the full width. POS controls and critical actions remain reachable with keyboard/touch and visible during any transaction stage.

## Color tokens

Brand colours are espresso `#251C18` and cream `#F7F2E8`, for the logo and the landing. Do not add a third brand colour.

All pages sit inside `.cb` and use the `--cb-*` tokens of [`gaya.ts`](../src/components/dashboard-v2/gaya.ts). The demo has its own copy in `src/components/demo/gaya.ts`: change both. The landing adds `ld-*` classes in [`gaya-landing.ts`](../src/components/landing/gaya-landing.ts). The landing and the sign-in pages are always light, in the Mono palette.

| Purpose | Token | Mono light | Mono dark |
|---|---|---|---|
| Page | `--cb-bg` | #efefed | #0b0b0b |
| Card, field | `--cb-float`, `--cb-surface` | #fcfcfb | #1a1a1a / #161616 |
| Quiet fill | `--cb-well` | 6% ink | 6.5% white |
| Line, strong line | `--cb-line`, `--cb-line-2` | 9% / 17% ink | 8.5% / 16% white |
| Text, supporting, faint | `--cb-text`, `--cb-muted`, `--cb-faint` | #121212 / #4f4f4c / #636360 | #ededeb / #a9a9a5 / #8e8e8a |
| Main button | `--cb-pill`, `--cb-on-pill` | #121212 / #f6f6f4 | #ededeb / #111111 |
| Better | `--cb-up`, `--cb-up-soft` | #22735c / #d5eee4 | #6fd3b0 / 13% tint |
| Worse, failure | `--cb-down`, `--cb-down-soft` | #b1412a / #f8e1da | #f2937c / 13% tint |
| Needs attention | `--cb-warn`, `--cb-warn-soft` | #85580a / #f5ead2 | #e8bd62 / 13% tint |

The dashboard has four palettes (Mono, Pastel, Ocean, Sage) that change the neutrals only; `--cb-up`, `--cb-down` and `--cb-warn` keep their meaning in every palette. Colour never carries a status or an agent alone: add a word or an icon. Each agent has its own character (`Karakter` in `bagian.tsx`).

[`globals.css`](../src/app/globals.css) holds the page defaults (background, focus ring, text selection, scrollbar). Its `--d-*` and `--hq-*` tokens are left for the loading screen and the poster dialog. Do not use them for new UI.

## Typography and sizing

- Every page uses Urbanist ([`huruf.ts`](../src/components/huruf.ts), `--font-urbanist`). Inter is the fallback of `body`, JetBrains Mono is for code in chat answers. Landing headings are fluid and follow the height of the screen too.
- Dashboard hierarchy follows existing 14–15px body/control, 12–13px secondary text, 11.5–12px small status label, page titles and primary metrics larger according to importance. Use `tabular-nums` for comparable values; label Rupiah, quantities and periods consistently.
- 4px spacing rhythm via Tailwind utilities (`gap-2`, `gap-3`, `gap-4`, `gap-5`, `p-4`, `p-6`). Keep related items close and larger separation between sections. Existing overview width 1320px; use flexible min-width 0 for columns and responsive layouts.
- Cards use 20 to 32px corners, buttons are pills of at least 44px on touch. The fields of the sign-in pages are 52px high with 16px text, so a phone does not zoom in.

## Components and usage

| UI pattern | Existing implementation |
|---|---|
| Card, heading, side panel | `Kotak`, `Judul`, `PanelKanan`, `Konfirmasi` in [`bagian.tsx`](../src/components/dashboard-v2/bagian.tsx) |
| Buttons | `cb-btn`, `cb-btn-ink` for the one primary action; every write goes through `useKirim`, which locks the button and shows the refusal of the server. `Btn` is left for the poster. |
| Forms | `Isian` with `cb-input`; persistent accessible label, unit and inline field error. Sign-in, sign-up and invite use `SignInField` in [`sign-in.tsx`](../src/components/ui/sign-in.tsx). |
| Status | `rk-status` with text; up or down with `TandaArah` (icon, word and colour). States a person must act on cannot share ambiguous colors. |
| Charts | [`grafik.tsx`](../src/components/dashboard-v2/grafik.tsx): `useSorot` (pointer, touch and arrow keys), `Petunjuk` (readout), `Tren` (trend line), `Batang` (bar). See the chart rules below. |
| Empty state | `Kosong` with helpful action when appropriate; differentiate empty, unavailable, loading, permission error and failure. |
| Navigation | [`kerangka.tsx`](../src/components/dashboard-v2/kerangka.tsx): top bar, dock and pages per role; one route folder per page in `src/app/dashboard`. The active marker can be tapped or dragged and snaps to the nearest page ([`geser.tsx`](../src/components/dashboard-v2/geser.tsx)); buttons, keyboard and screen readers work without dragging. |
| Agent communication | [`chat-view.tsx`](../src/components/dashboard-v2/chat-view.tsx) with one character per agent; [`alur.ts`](../src/components/dashboard-v2/alur.ts) explains the figures of the calculation engine and never invents thoughts for a model. |
| Sign-in pages | `LoginCard`, `DaftarCard`, `UndanganCard` in [`login-card.tsx`](../src/components/dashboard/login-card.tsx) inside `SignInPage`. |
| Landing | [`Landing.tsx`](../src/components/landing/Landing.tsx) with `Pentas`, `Tumpuk` and `Geser` ([`gerak.tsx`](../src/components/landing/gerak.tsx)) for the pinned, stacked and sideways scenes; smooth scrolling with Lenis ([`halus.tsx`](../src/components/landing/halus.tsx)), off when motion is reduced. |
| Logo | `LogoKopilot` in [`kopilot.tsx`](../src/components/kopilot.tsx), espresso on light. |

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
2. Use the `--cb-*` tokens and the parts of `bagian.tsx`; keep layout-specific CSS local. Change a token only when its shared meaning changes, and then in both `gaya.ts` files. No universal reset beyond framework styles.
3. Update this file when a significant design refinement changes shared tokens, component conventions, typography, layout patterns or role navigation. Routine UI fixes, copy edits and local spacing adjustments follow the existing guide without requiring a documentation edit. Update `PROJECT-STATUS.md` with verified changes and next step in the authorized branch/PR. Feature-specific work can progressively migrate legacy raw values to tokens rather than large visual rewrites.
4. Test desktop/mobile layout, theme and keyboard/focus where relevant, and check role-specific UI/data behavior during backend integration. Run tests/typecheck/lint that apply. Review all user-facing text, states and controls before marking done.
