/*
 * Small choreography runtime for the static showcase markup. A scene mutates the DOM through a
 * Mutations ledger, so stopping it (off screen, unmount, reduced motion) puts every node back to
 * the final, readable state the markup ships with.
 */

export class Stop extends Error {}

export type Scene = (s: Stage) => Promise<void>;

const EASE_OUT = "cubic-bezier(.16,1,.3,1)";

/** Records the original value of everything a scene touches and restores it on demand. */
export class Mutations {
  private undo: Array<() => void> = [];
  private seen = new WeakMap<object, Set<string>>();

  private once(obj: object, key: string, restore: () => void) {
    let keys = this.seen.get(obj);
    if (!keys) this.seen.set(obj, (keys = new Set()));
    if (keys.has(key)) return;
    keys.add(key);
    this.undo.push(restore);
  }

  style(el: HTMLElement | SVGElement, props: Record<string, string>) {
    for (const [k, v] of Object.entries(props)) {
      const prev = el.style.getPropertyValue(k);
      const prio = el.style.getPropertyPriority(k);
      this.once(el, "s:" + k, () => el.style.setProperty(k, prev, prio));
      el.style.setProperty(k, v);
    }
  }

  attr(el: Element, name: string, value: string | null) {
    const prev = el.getAttribute(name);
    this.once(el, "a:" + name, () => (prev === null ? el.removeAttribute(name) : el.setAttribute(name, prev)));
    if (value === null) el.removeAttribute(name);
    else el.setAttribute(name, value);
  }

  cls(el: Element, name: string, on: boolean) {
    const had = el.classList.contains(name);
    this.once(el, "c:" + name, () => el.classList.toggle(name, had));
    el.classList.toggle(name, on);
  }

  text(el: Element, value: string) {
    const prev = el.textContent ?? "";
    this.once(el, "t", () => (el.textContent = prev));
    el.textContent = value;
  }

  value(el: HTMLTextAreaElement | HTMLInputElement, value: string) {
    const prev = el.value;
    this.once(el, "v", () => (el.value = prev));
    el.value = value;
  }

  /** Remember a parent's child order (for scenes that rotate a list). */
  order(parent: Element) {
    const kids = Array.from(parent.children);
    this.once(parent, "o", () => kids.forEach((k) => parent.appendChild(k)));
  }

  /** Nodes the scene adds; removed on restore. */
  added(node: Element) {
    this.undo.push(() => node.remove());
  }

  restore() {
    const fns = this.undo.reverse();
    this.undo = [];
    this.seen = new WeakMap();
    for (const fn of fns) {
      try {
        fn();
      } catch {
        /* node already gone */
      }
    }
  }
}

/** One running pass of a scene: abortable waits plus DOM helpers that log to the ledger. */
export class Stage {
  readonly m = new Mutations();
  private ctl = new AbortController();
  private anims = new Set<Animation>();

  constructor(readonly root: HTMLElement) {}

  get stopped() {
    return this.ctl.signal.aborted;
  }

  stop() {
    this.ctl.abort();
    this.anims.forEach((a) => a.cancel());
    this.anims.clear();
    this.m.restore();
  }

  wait(ms: number) {
    return new Promise<void>((resolve, reject) => {
      if (this.stopped) return reject(new Stop());
      const t = window.setTimeout(resolve, ms);
      this.ctl.signal.addEventListener(
        "abort",
        () => {
          window.clearTimeout(t);
          reject(new Stop());
        },
        { once: true },
      );
    });
  }

  q<T extends Element = HTMLElement>(sel: string, from: ParentNode = this.root) {
    return from.querySelector<T & Element>(sel) as T | null;
  }

  qa<T extends Element = HTMLElement>(sel: string, from: ParentNode = this.root) {
    return Array.from(from.querySelectorAll(sel)) as T[];
  }

  animate(el: Element, frames: Keyframe[], opts: KeyframeAnimationOptions) {
    const a = el.animate(frames, opts);
    this.anims.add(a);
    a.finished.then(
      () => this.anims.delete(a),
      () => this.anims.delete(a),
    );
    return a;
  }

  /** Take an element out of the flow (it comes back with show()). */
  hide(...els: Array<HTMLElement | null | undefined>) {
    for (const el of els) if (el) this.m.style(el, { display: "none" });
  }

  /** Fade an element out but keep its box. */
  fade(...els: Array<HTMLElement | null | undefined>) {
    for (const el of els) if (el) this.m.style(el, { opacity: "0" });
  }

  show(el: HTMLElement | null | undefined, opts: { y?: number; x?: number; scale?: number; ms?: number } = {}) {
    if (!el) return;
    this.m.style(el, { display: "", opacity: "" });
    const { y = 8, x = 0, scale = 0.98, ms = 420 } = opts;
    this.animate(
      el,
      [
        { opacity: 0, transform: `translate(${x}px, ${y}px) scale(${scale})` },
        { opacity: 1, transform: "none" },
      ],
      { duration: ms, easing: EASE_OUT },
    );
  }

  /** Type text into an element (or textarea) one character at a time. */
  async type(el: HTMLElement | null, text: string, cps = 38) {
    if (!el) return;
    const isField = el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement;
    for (let i = 1; i <= text.length; i++) {
      if (isField) this.m.value(el, text.slice(0, i));
      else this.m.text(el, text.slice(0, i));
      await this.wait(1000 / cps + (text[i - 1] === " " ? 20 : 0));
    }
  }

  /** Scale between an element's layout box and its on-screen box (data-fit transforms, zoom). */
  static scaleOf(el: HTMLElement) {
    const w = el.offsetWidth;
    return w ? el.getBoundingClientRect().width / w : 1;
  }

  /** Point of target's box, in the local (unscaled) coordinates of `space`. */
  static pointIn(space: HTMLElement, target: Element, fx = 0.5, fy = 0.5) {
    const s = Stage.scaleOf(space) || 1;
    const a = space.getBoundingClientRect();
    const b = target.getBoundingClientRect();
    return { x: (b.left - a.left + b.width * fx) / s, y: (b.top - a.top + b.height * fy) / s };
  }
}

/** The fake mouse pointer that lives in a card's .fe-ptr-layer. */
export class Pointer {
  private el: HTMLElement | null;
  private layer: HTMLElement | null;
  private x = 0;
  private y = 0;

  constructor(private s: Stage) {
    this.layer = s.q(".fe-ptr-layer");
    this.el = this.layer ? s.q(".fe-ptr", this.layer) : null;
  }

  private place(x: number, y: number, ms: number) {
    if (!this.el) return;
    this.s.m.style(this.el, {
      transition: `opacity .3s ease, transform ${ms}ms cubic-bezier(.65,0,.35,1)`,
      transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`,
    });
    this.x = x;
    this.y = y;
  }

  /** Appear near a corner of the stage. */
  async enter(fx = 0.82, fy = 0.86) {
    if (!this.el || !this.layer) return;
    this.place(this.layer.offsetWidth * fx, this.layer.offsetHeight * fy, 0);
    await this.s.wait(30);
    this.s.m.cls(this.el, "is-on", true);
    await this.s.wait(250);
  }

  async moveTo(target: Element | null, fx = 0.5, fy = 0.55) {
    if (!this.el || !this.layer || !target) return;
    const p = Stage.pointIn(this.layer, target, fx, fy);
    const d = Math.hypot(p.x - this.x, p.y - this.y);
    const ms = Math.round(Math.min(900, Math.max(380, d * 1.6)));
    this.place(p.x, p.y, ms);
    await this.s.wait(ms + 60);
  }

  async click(target?: Element | null) {
    if (!this.el) return;
    this.s.m.cls(this.el, "is-down", true);
    if (target) this.s.m.cls(target, "fe-ptr-pressed", true);
    await this.s.wait(160);
    this.el.classList.remove("is-down");
    target?.classList.remove("fe-ptr-pressed");
    await this.s.wait(140);
  }

  async leave() {
    if (!this.el) return;
    this.el.classList.remove("is-on");
    await this.s.wait(300);
  }
}

/**
 * Runs `scene` in a loop while `root` is on screen; stops and restores the markup when it leaves.
 * Returns a cleanup function.
 */
export function loopWhileVisible(root: HTMLElement, scene: Scene, opts: { threshold?: number; gap?: number } = {}) {
  let stage: Stage | null = null;
  let disposed = false;

  const start = async () => {
    if (stage) return;
    const s = (stage = new Stage(root));
    try {
      while (!s.stopped && !disposed) {
        await scene(s);
        await s.wait(opts.gap ?? 900);
        s.m.restore();
      }
    } catch (e) {
      if (!(e instanceof Stop)) console.error(e);
    }
  };
  const halt = () => {
    stage?.stop();
    stage = null;
  };

  const io = new IntersectionObserver(([e]) => (e.isIntersecting ? void start() : halt()), {
    threshold: opts.threshold ?? 0.35,
  });
  io.observe(root);
  return () => {
    disposed = true;
    io.disconnect();
    halt();
  };
}
