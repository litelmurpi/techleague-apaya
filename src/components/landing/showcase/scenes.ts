/*
 * Live choreography for the three showcase sections. Copy and numbers stay exactly as the markup
 * ships them; scenes only reveal, type, point and toggle states that already exist in it.
 */
import { Pointer, Stage, Stop, type Scene } from "./stage-player";

const label = (chip: Element | null) => chip?.querySelector<HTMLElement>(".nx-chip-label") ?? null;

function typingBubble(s: Stage, before: Element | null, parent: Element) {
  const dots = document.createElement("div");
  dots.className = "nx-typing";
  dots.setAttribute("aria-hidden", "true");
  dots.innerHTML = "<i></i><i></i><i></i>";
  parent.insertBefore(dots, before);
  s.m.added(dots);
  return dots;
}

/* ---------- section 1: cards replay their cascade while on screen ---------- */

/** Re-arms every [data-on] block of a section-1 card (workers posts, vault log, 4-step flow). */
export const pillarReplay: Scene = async (s) => {
  await s.wait(7000);
  const blocks = s.qa<HTMLElement>('[data-on="true"]');
  blocks.forEach((b) => s.m.attr(b, "data-on", "false"));
  await s.wait(700);
  blocks.forEach((b) => (b.dataset.on = "true"));
  await s.wait(1200);
};

/* ---------- section 2: a thread plays message by message ---------- */

const THREAD_AT = [0, 650, 1500, 2400, 3200];

/** Plays the open tab's chat one message at a time; resolves when the thread is complete. */
export async function playThread(s: Stage) {
  const sc = s.q<HTMLElement>(".gl-wa-chat .overflow-y-auto");
  if (!sc) return;
  const rows = Array.from(sc.children) as HTMLElement[];
  s.hide(...rows);
  const toBottom = () => sc.scrollTo({ top: sc.scrollHeight, behavior: "smooth" });
  let t = 0;
  for (let i = 0; i < rows.length; i++) {
    const at = THREAD_AT[i] ?? THREAD_AT[THREAD_AT.length - 1] + (i - THREAD_AT.length + 1) * 850;
    const fromUser = i === 0 || rows[i].classList.contains("justify-end");
    if (!fromUser && at - t > 500) {
      await s.wait(at - t - 480);
      const dots = typingBubble(s, rows[i], sc);
      toBottom();
      await s.wait(480);
      dots.remove();
    } else {
      await s.wait(Math.max(0, at - t));
    }
    t = at;
    s.show(rows[i], { y: 10, x: fromUser ? 6 : -6, ms: 380 });
    toBottom();
  }
}

/* ---------- section 3: gallery stages ---------- */

/** Cards 01 and 07: the feed streams in newest-first, then the pointer approves a pending item. */
function feedScene(approved: string): Scene {
  return async (s) => {
    const feed = s.q(".st-ag-feed");
    if (!feed) return;
    const items = Array.from(feed.children) as HTMLElement[];
    const fresh = items.slice(0, 3);
    s.hide(...fresh);
    await s.wait(700);
    for (let i = fresh.length - 1; i >= 0; i--) {
      s.show(fresh[i], { y: -12, scale: 0.97, ms: 520 });
      await s.wait(1300);
    }
    const chip = feed.querySelector<HTMLElement>('.st-pill[data-tone="warn"]');
    if (!chip) return;
    const ptr = new Pointer(s);
    await ptr.enter(0.9, 0.95);
    await ptr.moveTo(chip);
    await s.wait(250);
    await ptr.click(chip);
    s.m.attr(chip, "data-tone", "ok");
    s.m.attr(chip, "title", approved);
    const l = label(chip);
    if (l) s.m.text(l, approved);
    s.animate(chip, [{ transform: "scale(.86)" }, { transform: "scale(1.06)" }, { transform: "none" }], { duration: 420 });
    await s.wait(900);
    await ptr.leave();
    await s.wait(2200);
  };
}

/** Card 02: the question is typed and sent, the agent trace runs, the answer fills in. */
const chatScene: Scene = async (s) => {
  const ta = s.q<HTMLTextAreaElement>("textarea");
  const send = s.q(".nx-composer-send");
  const [ask, answer] = s.qa(".nx-message-scroller-message");
  if (!ask || !answer) return;
  const question = ask.textContent?.trim() ?? "";
  const settled = s.q(".nx-trace-settled", answer);
  const time = s.q(".nx-trace-time", answer);
  const md = s.q(".nx-md-next", answer);
  const parts = md ? (Array.from(md.children) as HTMLElement[]) : [];
  const rows = s.qa("tbody tr", answer);
  s.hide(ask, answer);
  const ptr = new Pointer(s);
  await s.wait(500);
  await ptr.enter(0.8, 0.6);
  await ptr.moveTo(ta, 0.25, 0.5);
  await ptr.click(ta);
  await s.type(ta, question, 42);
  await s.wait(250);
  await ptr.moveTo(send);
  await ptr.click(send);
  if (ta) s.m.value(ta, "");
  s.show(ask, { y: 12, x: 6 });
  await ptr.leave();
  await s.wait(500);
  const settledText = settled?.textContent ?? "";
  if (settled) s.m.text(settled, "Menjalankan…");
  if (time) s.m.text(time, "· 0s");
  parts.forEach((p) => s.fade(p));
  rows.forEach((r) => s.fade(r));
  s.show(answer, { y: 10, x: -6 });
  for (let sec = 1; sec <= 4; sec++) {
    await s.wait(520);
    if (time) time.textContent = `· ${sec}s`;
  }
  if (settled) settled.textContent = settledText;
  for (const p of parts) {
    s.show(p, { y: 6, ms: 380 });
    await s.wait(420);
  }
  for (const r of rows) {
    s.show(r, { y: 4, x: -4, ms: 300 });
    await s.wait(220);
  }
  await s.wait(3200);
};

/** Card 03: the pointer reloads the evaluation; KPIs and charts rebuild in turn. */
const dashScene: Scene = async (s) => {
  const refresh = s.q(".fd-refresh");
  const cards = s.qa(".fd-card");
  const ptr = new Pointer(s);
  await s.wait(600);
  await ptr.enter(0.85, 0.9);
  await ptr.moveTo(refresh);
  await ptr.click(refresh);
  const prev = refresh?.textContent ?? "";
  if (refresh) s.m.text(refresh, "Memuat…");
  cards.forEach((c) => s.fade(c));
  await s.wait(450);
  if (refresh) refresh.textContent = prev;
  cards.forEach((c, i) => {
    s.m.style(c, { opacity: "" });
    s.animate(c, [{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], {
      duration: 520,
      delay: i * 90,
      easing: "cubic-bezier(.16,1,.3,1)",
      fill: "backwards",
    });
  });
  for (const line of s.qa<SVGGeometryElement>(".fd-plot svg path")) {
    let len = 0;
    try {
      len = line.getTotalLength();
    } catch {
      continue;
    }
    if (!len) continue;
    s.animate(line, [{ strokeDasharray: `${len}`, strokeDashoffset: `${len}` }, { strokeDasharray: `${len}`, strokeDashoffset: "0" }], {
      duration: 1100,
      delay: 300,
      easing: "cubic-bezier(.16,1,.3,1)",
      fill: "backwards",
    });
  }
  s.qa(".fd-regions i").forEach((bar, i) =>
    s.animate(bar, [{ transform: "scaleX(0)", transformOrigin: "0 50%" }, { transform: "none", transformOrigin: "0 50%" }], {
      duration: 700,
      delay: 500 + i * 80,
      easing: "cubic-bezier(.16,1,.3,1)",
      fill: "backwards",
    }),
  );
  await s.wait(1500);
  for (const kpi of s.qa(".fd-kpi").slice(1, 4)) {
    await ptr.moveTo(kpi, 0.5, 0.45);
    s.m.style(kpi, { "box-shadow": "0 0 0 1.5px var(--line-strong, rgba(0,0,0,.25))", transition: "box-shadow .25s ease" });
    await s.wait(700);
    kpi.style.boxShadow = "";
  }
  await ptr.leave();
  await s.wait(1800);
};

/** Card 04: the agent cursor writes the seven blocks of the summary into the document. */
const docScene: Scene = async (s) => {
  const cursor = s.q(".agent-cursor");
  const space = cursor?.offsetParent as HTMLElement | null;
  const blocks = s.qa('.doc-page [data-block-id^="n"]');
  const status = s.q(".nx-doc-status span:last-child");
  const added = s.qa("span").find((el) => /blok ditambahkan$/.test(el.textContent ?? ""));
  const addedRow = added?.parentElement ?? null;
  if (!cursor || !space || !blocks.length) return;
  s.hide(...blocks);
  s.hide(addedRow);
  const statusText = status?.textContent ?? "";
  const put = (el: Element, fx = 1, fy = 0, h?: number) => {
    const p = Stage.pointIn(space, el, fx, fy);
    const height = h ?? Math.min(28, Math.max(16, el.getBoundingClientRect().height / (Stage.scaleOf(space) || 1)));
    s.m.style(cursor, { transform: `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`, height: `${height.toFixed(0)}px` });
  };
  await s.wait(500);
  const title = s.q(".doc-page .doc-title");
  if (title) put(title, 1, 0.15);
  s.m.cls(cursor, "is-on", true);
  if (status) s.m.text(status, "Mengedit…");
  await s.wait(700);
  for (const b of blocks) {
    s.m.style(b, { display: "" });
    s.m.cls(b, "agent-editing", true);
    s.show(b, { y: 6, scale: 1, ms: 360 });
    if (b.tagName === "P" && b.children.length === 0) {
      const full = b.textContent ?? "";
      cursor.classList.add("is-typing");
      for (let i = 0; i <= full.length; i += 6) {
        s.m.text(b, full.slice(0, i));
        put(b, 1, 1, 18);
        await s.wait(30);
      }
      s.m.text(b, full);
      cursor.classList.remove("is-typing");
    } else {
      put(b, 1, 0.1);
      await s.wait(620);
    }
    put(b, 1, 0.1);
    b.classList.remove("agent-editing");
  }
  s.m.cls(cursor, "is-on", false);
  if (status) status.textContent = statusText;
  s.show(addedRow, { y: 8 });
  await s.wait(3200);
};

/** Card 05: list -> detail drawer -> run -> notification toasts. */
const autoScene: Scene = async (s) => {
  const list = s.q(".st-auto-list");
  const detail = s.q(".st-auto-detail");
  const notes = s.qa(".st-note");
  if (!list || !detail) return;
  s.m.style(list, { opacity: "1", transform: "none" });
  s.m.style(detail, { opacity: "0", transform: "translateX(24px)" });
  s.hide(...notes);
  const ptr = new Pointer(s);
  await s.wait(700);
  await ptr.enter(0.8, 0.9);
  const row = s.qa("[title]", list).find((el) => el.getAttribute("title") === "Cek stok harian") ?? null;
  await ptr.moveTo(row, 0.3, 0.5);
  await ptr.click(row?.closest("div") ?? row);
  list.style.opacity = "0";
  list.style.transform = "scale(0.98)";
  detail.style.opacity = "1";
  detail.style.transform = "none";
  await s.wait(900);
  const run = s.q(".nx-btn.accent", detail);
  await ptr.moveTo(run);
  await ptr.click(run);
  await s.wait(500);
  await ptr.leave();
  for (const n of notes) {
    s.show(n, { y: -12, scale: 0.98, ms: 480 });
    await s.wait(900);
  }
  await s.wait(2600);
};

/** Card 06: each phone fills message by message, the agent typing before it answers. */
const waScene: Scene = async (s) => {
  const phones = s.qa(".st-wa-phone").map((p) => s.qa('[data-wa="msg"]', p));
  phones.flat().forEach((m) => s.hide(m));
  await s.wait(500);
  const longest = Math.max(...phones.map((p) => p.length));
  for (let i = 0; i < longest; i++) {
    const wave = phones.map((p) => p[i]).filter(Boolean);
    const agent = wave.filter((m) => m.style.alignSelf === "flex-start");
    const dots = agent.map((m) => typingBubble(s, m, m.parentElement!));
    if (dots.length) await s.wait(650);
    dots.forEach((d) => d.remove());
    for (const m of wave) {
      s.show(m, { y: 10, x: m.style.alignSelf === "flex-end" ? 6 : -6, ms: 360 });
      await s.wait(140);
    }
    await s.wait(620);
  }
  await s.wait(3000);
};

export const GALLERY_SCENES: Scene[] = [
  feedScene("Disetujui"),
  chatScene,
  dashScene,
  docScene,
  autoScene,
  waScene,
  feedScene("APPROVED"),
];

export { Stop };
