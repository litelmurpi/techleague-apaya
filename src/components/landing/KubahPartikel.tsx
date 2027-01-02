"use client";

import * as React from "react";

type Camera = {
  /** focal length in half-heights */
  f: number;
  /** view-space translation of the scene */
  eye: [number, number, number];
  pitch: number;
  /** offset of the whole picture in clip space */
  shift: [number, number];
};

type Scene = {
  background: string;
  /** GLSL `surface()`: attribute to world position, normal, glow, bead scale and opacity */
  surface: string;
  points: () => Float32Array;
  camera: (aspect: number) => Camera;
  /** constant turn (radians per second), then how far the pointer turns the scene */
  spin: number;
  yaw: number;
  tilt: number;
  bead: number;
  ripple: number;
};

const mix = (a: number, b: number, k: number) => a + (b - a) * k;
/** 0 on portrait phones, 1 on wide desktop bands */
const wide = (aspect: number) => Math.min(1, Math.max(0, (aspect - 0.55) / 1.05));

const DOME: Scene = {
  background: "linear-gradient(180deg, #251c18 0%, #1a1310 100%)",
  surface: `
vec3 surface(vec3 a, float seed, out vec3 n, out float glow, out float size, out float alpha){
  n = a;
  float lat = acos(clamp(a.y, -1.0, 1.0)), lon = atan(a.z, a.x);
  float band = 1.0 - smoothstep(0.35, 1.0, abs(lat - 0.6) / 0.085);
  float gaps = smoothstep(0.2, 0.5, 0.5 + 0.5 * sin(lon * 4.0 + 0.9));
  float clump = 0.7 + 0.3 * sin(lon * 19.0 + 0.6 * uT + seed * 3.0);
  float flick = 0.7 + 0.3 * sin(uT * 3.2 + seed * 40.0);
  glow = band * gaps * clump * flick * (0.45 + 1.25 * seed);
  size = 0.62 + 0.7 * fract(seed * 7.31);
  alpha = 1.0;
  return a * 10.0 - vec3(0.0, 10.0, 0.0);
}`,
  points: () => {
    const count = 16000;
    const out = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      // only the cap that can come into view: 86 degrees down from the crest
      const y = 1 - Math.random() * 0.93;
      const ring = Math.sqrt(1 - y * y);
      const lon = Math.random() * Math.PI * 2;
      out[i * 3] = Math.cos(lon) * ring;
      out[i * 3 + 1] = y;
      out[i * 3 + 2] = Math.sin(lon) * ring;
    }
    return out;
  },
  camera: (aspect) => {
    const k = wide(aspect);
    return { f: mix(1.15, 1.75, k), eye: [0, -0.4, -12.4], pitch: 0, shift: [0, mix(-0.24, -0.15, k)] };
  },
  spin: 0.035,
  yaw: 0.1,
  tilt: 0.06,
  bead: 0.12,
  ripple: 0.12,
};

const vertex = (surface: string) => `
precision highp float;
attribute vec3 a;
uniform float uT, uF, uAr, uPass, uBead, uPx, uRipple;
uniform vec2 uShift, uTurn;
uniform vec3 uEye, uPtr;
varying float vShade, vRim, vGlow, vAlpha;
${surface}
vec3 turn(vec3 p){
  float c = cos(uTurn.x), s = sin(uTurn.x);
  p = vec3(p.x * c + p.z * s, p.y, p.z * c - p.x * s);
  c = cos(uTurn.y); s = sin(uTurn.y);
  return vec3(p.x, p.y * c - p.z * s, p.y * s + p.z * c);
}
vec4 project(vec3 v){
  float w = -v.z;
  return vec4(uF / uAr * v.x + uShift.x * w, uF * v.y + uShift.y * w, (clamp((w - 1.0) / 39.0, 0.0, 1.0) * 2.0 - 1.0) * w, w);
}
void main(){
  float seed = fract(sin(dot(a, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
  vec3 n; float glow, size, alpha;
  vec3 p = surface(a, seed, n, glow, size, alpha);
  vec4 c = project(turn(p) + uEye);
  // pointer ripple, measured on screen so it stays under the cursor on any shape
  vec2 q = (c.xy / max(c.w, 0.1) - uPtr.xy) * vec2(uAr, 1.0);
  float near = uPtr.z * exp(-dot(q, q) * 9.0);
  float ring = near * sin(length(q) * 22.0 - uT * 4.0);
  glow += 0.5 * max(ring, 0.0) * (0.4 + seed);
  vec3 v = turn(p + n * ring * uRipple) + uEye;
  c = project(v);
  vec3 N = turn(n);
  vShade = 0.2 + 0.8 * max(dot(N, normalize(vec3(-0.35, 0.85, 0.45))), 0.0);
  vRim = pow(1.0 - abs(dot(N, normalize(-v))), 3.0);
  vGlow = glow;
  vAlpha = alpha * smoothstep(1.0, 2.5, c.w);
  gl_PointSize = max(1.0, uBead * size * uPx / max(c.w, 0.1)) * (uPass > 0.5 ? 3.4 : 1.0);
  gl_Position = c;
  if (c.w < 1.0 || vAlpha < 0.01 || (uPass > 0.5 && glow < 0.12)) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

// Dari cokelat susu ke Cream #F7F2E8
const FRAGMENT = `
precision highp float;
uniform float uPass;
varying float vShade, vRim, vGlow, vAlpha;
const vec3 KAYU = vec3(0.56, 0.42, 0.32);
const vec3 KARAMEL = vec3(0.79, 0.62, 0.46);
const vec3 SUSU = vec3(0.93, 0.83, 0.7);
const vec3 CREAM = vec3(0.97, 0.95, 0.91);
void main(){
  vec2 pc = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(pc, pc);
  if (r2 > 1.0) discard;
  if (uPass > 0.5) {
    float halo = exp(-r2 * 4.0) * (1.0 - r2) * min(vGlow, 1.4) * 0.2 * vAlpha;
    gl_FragColor = vec4(KARAMEL * halo, 0.0);
    return;
  }
  // each point is a small lit sphere
  vec3 s = vec3(pc.x, -pc.y, sqrt(1.0 - r2));
  float key = max(dot(s, vec3(-0.3, 0.6, 0.742)), 0.0);
  vec3 body = KAYU * (0.05 + 0.32 * vShade * key + 0.6 * vRim * key);
  vec3 lit = mix(KAYU, KARAMEL, smoothstep(0.1, 0.45, vGlow));
  lit = mix(lit, SUSU, smoothstep(0.5, 0.95, vGlow));
  lit = mix(lit, CREAM, smoothstep(0.95, 1.35, vGlow)) * (0.68 + 0.42 * key);
  vec3 col = mix(body, lit, smoothstep(0.04, 0.4, vGlow));
  float edge = vAlpha * (1.0 - smoothstep(0.8, 1.0, r2));
  gl_FragColor = vec4(col * edge, edge);
}`;

function buildProgram(gl: WebGLRenderingContext, surface: string) {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex(surface)],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  if (!gl.isContextLost()) console.error("KubahPartikel:", gl.getProgramInfoLog(program));
  gl.deleteProgram(program);
  return null;
}

/** Runs one scene on `canvas` until the returned cleanup is called. Without WebGL the CSS gradient stays. */
function mountScene(canvas: HTMLCanvasElement, scene: Scene) {
  const gl = canvas.getContext("webgl", { antialias: false, powerPreference: "low-power" });
  if (!gl) return;

  const points = scene.points();
  const count = points.length / 3;
  let program: WebGLProgram | null = null;
  let buffer: WebGLBuffer | null = null;
  let at: Record<string, WebGLUniformLocation | null> = {};

  const setup = () => {
    program = buildProgram(gl, scene.surface);
    if (!program) return;
    gl.useProgram(program);
    buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
    const a = gl.getAttribLocation(program, "a");
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 3, gl.FLOAT, false, 0, 0);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    at = {};
    for (const name of ["uT", "uF", "uAr", "uPass", "uBead", "uPx", "uRipple", "uShift", "uTurn", "uEye", "uPtr"])
      at[name] = gl.getUniformLocation(program, name);
  };

  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const pointer = { clientX: 0, clientY: 0, active: false, x: 0, y: 0, power: 0 };
  let time = 9;
  let last = 0;
  let frame = 0;
  let visible = false;

  const draw = () => {
    if (!program || !canvas.width || !canvas.height) return;
    const aspect = canvas.width / canvas.height;
    const cam = scene.camera(aspect);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform1f(at.uT, time);
    gl.uniform1f(at.uF, cam.f);
    gl.uniform1f(at.uAr, aspect);
    gl.uniform1f(at.uBead, scene.bead);
    gl.uniform1f(at.uPx, (canvas.height / 2) * cam.f);
    gl.uniform1f(at.uRipple, scene.ripple);
    gl.uniform2f(at.uShift, cam.shift[0], cam.shift[1]);
    gl.uniform2f(at.uTurn, time * scene.spin + pointer.x * scene.yaw, cam.pitch - pointer.y * scene.tilt);
    gl.uniform3f(at.uEye, ...cam.eye);
    gl.uniform3f(at.uPtr, pointer.x, pointer.y, pointer.power);

    gl.uniform1f(at.uPass, 0);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.POINTS, 0, count);
    // additive halo around the lit beads
    gl.uniform1f(at.uPass, 1);
    gl.depthMask(false);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.drawArrays(gl.POINTS, 0, count);
  };

  const tick = (now: number) => {
    frame = requestAnimationFrame(tick);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    time += dt;
    let tx = 0;
    let ty = 0;
    let inside = false;
    if (pointer.active) {
      const box = canvas.getBoundingClientRect();
      tx = ((pointer.clientX - box.left) / box.width) * 2 - 1;
      ty = 1 - ((pointer.clientY - box.top) / box.height) * 2;
      inside = Math.abs(tx) <= 1 && Math.abs(ty) <= 1;
      if (!inside) tx = ty = 0;
    }
    const ease = 1 - Math.exp(-dt * 3.5);
    pointer.x += (tx - pointer.x) * ease;
    pointer.y += (ty - pointer.y) * ease;
    pointer.power += (Number(inside) - pointer.power) * ease;
    draw();
  };

  const sync = () => {
    const run = visible && !motion.matches && program !== null;
    if (run && !frame) {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    } else if (!run && frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };

  const onMotion = () => {
    sync();
    if (!motion.matches) return;
    pointer.x = pointer.y = pointer.power = 0;
    draw();
  };
  const onMove = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    pointer.clientX = e.clientX;
    pointer.clientY = e.clientY;
    pointer.active = true;
  };
  const onLeave = () => {
    pointer.active = false;
  };
  const onLost = (e: Event) => {
    e.preventDefault();
    program = null;
    sync();
  };
  const onRestored = () => {
    setup();
    draw();
    sync();
  };

  const resize = new ResizeObserver(() => {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(canvas.clientWidth * ratio);
    canvas.height = Math.round(canvas.clientHeight * ratio);
    // resizing clears the bitmap; repaint in the same frame so it never flashes
    draw();
  });
  const seen = new IntersectionObserver((entries) => {
    visible = entries[entries.length - 1].isIntersecting;
    sync();
  });

  setup();
  resize.observe(canvas);
  seen.observe(canvas);
  motion.addEventListener("change", onMotion);
  window.addEventListener("pointermove", onMove, { passive: true });
  document.documentElement.addEventListener("pointerleave", onLeave);
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);

  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    seen.disconnect();
    motion.removeEventListener("change", onMotion);
    window.removeEventListener("pointermove", onMove);
    document.documentElement.removeEventListener("pointerleave", onLeave);
    canvas.removeEventListener("webglcontextlost", onLost);
    canvas.removeEventListener("webglcontextrestored", onRestored);
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
  };
}

/** Decorative particle backdrop. Size and place it with `className`; it fills its box by default. */
export function KubahPartikel({ className = "" }: { className?: string }) {
  const ref = React.useRef<HTMLCanvasElement>(null);

  React.useEffect(() => {
    if (ref.current) return mountScene(ref.current, DOME);
  }, []);

  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      className={`pointer-events-none block h-full w-full ${className}`}
      style={{ background: DOME.background }}
    />
  );
}
