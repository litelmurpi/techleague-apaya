/*
 * Live choreography for the three showcase sections. Copy and numbers stay exactly as the markup
 * ships them; scenes only reveal, type, point and toggle states that already exist in it.
 */
import { Pointer, Stage, Stop, type Scene } from "./stage-player";

const EASE = "cubic-bezier(.16,1,.3,1)";

function typingBubble(s: Stage, before: Element | null, parent: Element) {
  const dots = document.createElement("div");
  dots.className = "ob-typing";
  dots.setAttribute("aria-hidden", "true");
  dots.innerHTML = "<i></i><i></i><i></i>";
  parent.insertBefore(dots, before);
  s.m.added(dots);
  return dots;
}

/* ---------- section 1: each sheet replays its cascade while on screen ---------- */

/** Re-arms every [data-on] block of a sheet (data rows, agent posts, approval steps). */
export const pillarReplay: Scene = async (s) => {
  await s.wait(7000);
  const blocks = s.qa<HTMLElement>('[data-on="true"]');
  blocks.forEach((b) => s.m.attr(b, "data-on", "false"));
  await s.wait(700);
  blocks.forEach((b) => (b.dataset.on = "true"));
  await s.wait(1200);
};

/* ---------- section 2: a thread plays message by message ---------- */

/** Plays the open tab's thread one row at a time, typing dots before each agent reply. */
export async function playThread(s: Stage) {
  const sc = s.q<HTMLElement>(".ob-thread");
  if (!sc) return;
  const rows = Array.from(sc.children) as HTMLElement[];
  s.hide(...rows);
  const toBottom = () => sc.scrollTo({ top: sc.scrollHeight, behavior: "smooth" });
  await s.wait(300);
  for (const row of rows) {
    const me = row.classList.contains("is-me");
    const sys = row.classList.contains("is-sys");
    if (!me && !sys) {
      const dots = typingBubble(s, row, sc);
      toBottom();
      await s.wait(700);
      dots.remove();
    } else {
      await s.wait(sys ? 380 : 650);
    }
    s.show(row, { y: 10, x: me ? 6 : 0, ms: 380 });
    toBottom();
    await s.wait(sys ? 250 : 450);
  }
}

/* ---------- section 3: gallery stages ---------- */

/** Cards 01 and 07: the newest rows stream in, then the pointer approves the pending item. */
function feedScene(approved: string): Scene {
  return async (s) => {
    const feed = s.q(".ob-feed");
    if (!feed) return;
    const fresh = (Array.from(feed.children) as HTMLElement[]).slice(0, 3);
    s.hide(...fresh);
    await s.wait(700);
    for (let i = fresh.length - 1; i >= 0; i--) {
      s.show(fresh[i], { y: -12, scale: 0.97, ms: 520 });
      await s.wait(1200);
    }
    const pill = feed.querySelector<HTMLElement>('.ob-pill[data-tone="warn"]');
    if (!pill) return;
    const ptr = new Pointer(s);
    await ptr.enter(0.9, 0.95);
    await ptr.moveTo(pill);
    await s.wait(250);
    await ptr.click(pill);
    s.m.attr(pill, "data-tone", "ok");
    s.m.text(pill, approved);
    s.animate(pill, [{ transform: "scale(.86)" }, { transform: "scale(1.06)" }, { transform: "none" }], { duration: 420 });
    await s.wait(900);
    await ptr.leave();
    await s.wait(2200);
  };
}

/** Card 02: the question is typed and sent, the trace counts up, the answer fills in. */
const chatScene: Scene = async (s) => {
  const ta = s.q<HTMLTextAreaElement>(".ob-composer textarea");
  const send = s.q(".ob-send");
  const [ask, answer] = s.qa(".ob-msg");
  if (!ask || !answer) return;
  const question = ask.textContent?.trim() ?? "";
  const state = s.q(".ob-trace-state", answer);
  const time = s.q(".ob-trace-time", answer);
  const parts = s.qa(".ob-answer-body > *", answer);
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
  const done = state?.textContent ?? "";
  if (state) s.m.text(state, "Menjalankan…");
  if (time) s.m.text(time, "0 dtk");
  parts.forEach((p) => s.fade(p));
  rows.forEach((r) => s.fade(r));
  s.show(answer, { y: 10 });
  for (let sec = 1; sec <= 4; sec++) {
    await s.wait(520);
    if (time) time.textContent = `${sec} dtk`;
  }
  if (state) state.textContent = done;
  for (const p of parts) {
    s.show(p, { y: 6, ms: 380 });
    await s.wait(420);
  }
  for (const r of rows) {
    s.show(r, { y: 4, ms: 300 });
    await s.wait(220);
  }
  await s.wait(3200);
};

/** Card 03: the pointer reloads the evaluation; tiles, the line and the bars rebuild in turn. */
const dashScene: Scene = async (s) => {
  const refresh = s.q(".ob-refresh");
  const label = s.q(".ob-refresh span");
  const tiles = s.qa(".ob-kpi, .ob-panel");
  const ptr = new Pointer(s);
  await s.wait(600);
  await ptr.enter(0.85, 0.9);
  await ptr.moveTo(refresh);
  await ptr.click(refresh);
  const prev = label?.textContent ?? "";
  if (label) s.m.text(label, "Memuat…");
  tiles.forEach((c) => s.fade(c));
  await s.wait(450);
  if (label) label.textContent = prev;
  tiles.forEach((c, i) => {
    s.m.style(c, { opacity: "" });
    s.animate(c, [{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], {
      duration: 520,
      delay: i * 90,
      easing: EASE,
      fill: "backwards",
    });
  });
  for (const line of s.qa<SVGGeometryElement>(".ob-chart .ob-line")) {
    const len = line.getTotalLength();
    s.animate(line, [{ strokeDasharray: `${len}`, strokeDashoffset: `${len}` }, { strokeDasharray: `${len}`, strokeDashoffset: "0" }], {
      duration: 1100,
      delay: 300,
      easing: EASE,
      fill: "backwards",
    });
  }
  s.qa(".ob-bars i").forEach((bar, i) =>
    s.animate(bar, [{ transform: "scaleX(0)" }, { transform: "none" }], { duration: 700, delay: 500 + i * 80, easing: EASE, fill: "backwards" }),
  );
  await s.wait(1500);
  for (const kpi of s.qa(".ob-kpi").slice(0, 3)) {
    await ptr.moveTo(kpi, 0.5, 0.45);
    s.m.cls(kpi, "is-hot", true);
    await s.wait(700);
    kpi.classList.remove("is-hot");
  }
  await ptr.leave();
  await s.wait(1800);
};

/** Card 04: the agent cursor writes the summary blocks into the document, then the poster lands. */
const docScene: Scene = async (s) => {
  const cursor = s.q(".ob-cursor");
  const space = cursor?.offsetParent as HTMLElement | null;
  const blocks = s.qa(".ob-doc [data-block]");
  const status = s.q(".ob-doc-status");
  const added = s.q(".ob-doc-added");
  const poster = s.q(".ob-poster");
  if (!cursor || !space || !blocks.length) return;
  s.hide(...blocks);
  s.hide(added);
  s.fade(poster);
  const statusText = status?.textContent ?? "";
  const put = (el: Element, fx = 1, fy = 0, h?: number) => {
    const p = Stage.pointIn(space, el, fx, fy);
    const height = h ?? Math.min(26, Math.max(16, el.getBoundingClientRect().height / (Stage.scaleOf(space) || 1)));
    s.m.style(cursor, { transform: `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`, height: `${height.toFixed(0)}px` });
  };
  await s.wait(500);
  const title = s.q(".ob-doc h4");
  if (title) put(title, 1, 0.15);
  s.m.cls(cursor, "is-on", true);
  if (status) s.m.text(status, "Mengedit…");
  await s.wait(700);
  for (const b of blocks) {
    s.show(b, { y: 6, scale: 1, ms: 360 });
    if (b.tagName === "P") {
      const full = b.textContent ?? "";
      for (let i = 0; i <= full.length; i += 6) {
        s.m.text(b, full.slice(0, i));
        put(b, 1, 1, 18);
        await s.wait(28);
      }
      s.m.text(b, full);
    } else {
      put(b, 1, 0.1);
      await s.wait(560);
    }
  }
  s.m.cls(cursor, "is-on", false);
  if (status) status.textContent = statusText;
  s.show(added, { y: 8 });
  if (poster) {
    s.m.style(poster, { opacity: "" });
    s.animate(poster, [{ opacity: 0, transform: "translateY(14px) rotate(-2deg) scale(.96)" }, { opacity: 1, transform: "none" }], {
      duration: 640,
      easing: EASE,
    });
  }
  await s.wait(3200);
};

/** Card 05: Trigger Now lights the workflow node by node, then the findings land in Inbox. */
const flowScene: Scene = async (s) => {
  const trigger = s.q(".ob-trigger-now");
  const nodes = s.qa(".ob-node[data-step]");
  const wires = s.qa(".ob-wire");
  const toasts = s.qa(".ob-toast");
  if (!trigger || !nodes.length) return;
  s.hide(...toasts);
  nodes.forEach((n) => s.m.attr(n, "data-state", "idle"));
  wires.forEach((w) => s.m.cls(w, "is-live", false));
  const ptr = new Pointer(s);
  await s.wait(700);
  await ptr.enter(0.85, 0.9);
  await ptr.moveTo(trigger);
  await ptr.click(trigger);
  await ptr.leave();
  const steps = Array.from(new Set(nodes.map((n) => n.dataset.step))).sort();
  for (const step of steps) {
    const now = nodes.filter((n) => n.dataset.step === step);
    now.forEach((n) => n.setAttribute("data-state", "run"));
    wires.filter((w) => w.getAttribute("data-to") === step).forEach((w) => w.classList.add("is-live"));
    await s.wait(1000);
    now.forEach((n) => n.setAttribute("data-state", n.dataset.end ?? "done"));
  }
  for (const t of toasts) {
    s.show(t, { y: -12, scale: 0.98, ms: 480 });
    await s.wait(900);
  }
  await s.wait(2600);
};

/** Card 06: both chats fill message by message, the agent typing before it answers. */
const imScene: Scene = async (s) => {
  const chats = s.qa(".ob-im").map((p) => s.qa('[data-wa="msg"]', p));
  chats.flat().forEach((m) => s.hide(m));
  await s.wait(500);
  const longest = Math.max(...chats.map((p) => p.length));
  for (let i = 0; i < longest; i++) {
    const wave = chats.map((p) => p[i]).filter(Boolean);
    const agent = wave.filter((m) => !m.classList.contains("is-me"));
    const dots = agent.map((m) => typingBubble(s, m, m.parentElement!));
    if (dots.length) await s.wait(650);
    dots.forEach((d) => d.remove());
    for (const m of wave) {
      s.show(m, { y: 10, x: m.classList.contains("is-me") ? 6 : 0, ms: 360 });
      await s.wait(140);
    }
    await s.wait(620);
  }
  await s.wait(3000);
};

export const GALLERY_SCENES: Scene[] = [feedScene("Disetujui"), chatScene, dashScene, docScene, flowScene, imScene, feedScene("APPROVED")];

export { Stop };
