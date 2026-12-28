import type { CelebrationKind } from "@/domain/scene/schema";
import { cloudlet } from "@/ui/cloudlet";

/**
 * The game's celebrations, all of them, on one canvas.
 *
 * Until 2026-12-28 the confetti was seventy DOM pieces of three animated layers each. The browser had to blend 210
 * textures into every frame: the same find that ran at 60 frames a second without them ran at 21 with them (measured
 * on the live build, desktop size). A canvas is one texture however many pieces are in the air.
 *
 * It is physics, not keyframes: every piece is thrown with a speed, slowed by the air, pulled down and swayed on the
 * way, so a burst comes OUT of the child who was found and then falls like paper. Time is measured, never assumed:
 * a 120Hz screen gets 120 frames, and a frame that comes late moves the paper by a bounded step instead of a jump.
 *
 * The canvas exists only while something is in the air. Loaded on demand (see party-launch.ts).
 */
export interface Burst {
  /**
   * find: a child was found, from (x, y), with a paper cannon in each bottom corner. discovery: a smaller pop.
   * finale: the picture is finished. gift: the parcel opens. stamp: the passport stamp lands. land: a star reaches its slot.
   * trail: gold dust behind a star flying from (x, y) to `to`. shut / part: the cloud curtain meeting and opening.
   */
  kind: "find" | "discovery" | "finale" | "gift" | "stamp" | "land" | "trail" | "shut" | "part";
  x?: number;
  y?: number;
  to?: { x: number; y: number };
  /** trail only: how high the star rises above the straight line, and how long it flies. */
  lift?: number;
  ms?: number;
  /** find only: which find of the picture this is. Each one is a bigger party than the last. */
  step?: number;
  /** The world's own confetti: leaves in a forest, snow in the ice. */
  flavour?: CelebrationKind;
}

type Shape = "paper" | "dot" | "ribbon" | "star" | "glint" | "puff" | "leaf" | "ring";
interface Piece {
  shape: Shape;
  x: number; y: number; vx: number; vy: number;
  gravity: number; drag: number;
  w: number; h: number;
  color: string; back: string;
  turn: number; spin: number; tilt: number; flip: number;
  sway: number; swayRate: number;
  /** Seconds since thrown; negative while it waits its turn. */
  age: number;
  /** Seconds until it has shrunk away. Infinity: it lives until it has fallen past the bottom. */
  life: number;
}

/** Front and back of each sheet: paper that turns over shows its darker side. */
const PAPERS = [["--sun", "--sun-deep"], ["--coral", "--coral-deep"], ["--aqua", "--aqua-deep"], ["--lavender", "--lavender-deep"], ["--berry", "--berry-deep"], ["--leaf", "--leaf-deep"], ["--white", "--sea-soft"]] as const;
const FLAVOURS: Partial<Record<CelebrationKind, { shape: Shape; papers: readonly number[] }>> = {
  leaves: { shape: "leaf", papers: [5, 0, 1] },
  fruit: { shape: "dot", papers: [1, 4, 5] },
  bubbles: { shape: "ring", papers: [2, 6] },
  snow: { shape: "glint", papers: [6] },
};
/** The longest step one frame may take. A stutter slows the paper for a moment; it never teleports it. */
const MAX_STEP = 1 / 30;
const MAX_PIXELS = 2_600_000;
const TAU = Math.PI * 2;

const between = (lo: number, hi: number) => lo + Math.random() * (hi - lo);
const pick = <T,>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)]!;

class Party {
  private readonly canvas = document.createElement("canvas");
  private readonly pen = this.canvas.getContext("2d");
  private pieces: Piece[] = [];
  private frame = 0;
  private last = 0;
  private width = 0;
  private height = 0;
  private density = 1;
  /** Slow frames in a row; a device that cannot keep up gets a lighter party, never a jerky one. */
  private slow = 0;
  private lite = false;
  private readonly papers: (readonly [string, string])[];
  private readonly shapes = {
    star: new Path2D("M0-1 .26-.36 .95-.31 .42.14 .59.81 0 .45-.59.81-.42.14-.95-.31-.26-.36Z"),
    glint: new Path2D("M0-1Q.1-.1 1 0Q.1.1 0 1Q-.1.1-1 0Q-.1-.1 0-1Z"),
    leaf: new Path2D("M0-1Q.8-.2 0 1Q-.8-.2 0-1Z"),
    puff: new Path2D(cloudlet(2)),
  };

  constructor(private readonly host: HTMLElement) {
    const style = getComputedStyle(host);
    this.papers = PAPERS.map(([front, back]) => [style.getPropertyValue(front).trim(), style.getPropertyValue(back).trim()]);
  }

  fire(burst: Burst): void {
    if (!this.pen) return;
    if (!this.frame) {
      this.host.append(this.canvas);
      this.slow = 0;
    }
    this.fit();
    if (!this.width || !this.height) return;
    this.throwBurst(burst);
    if (!this.frame) this.frame = requestAnimationFrame((now) => { this.last = now; this.draw(now); });
  }

  /** Same box as the host, at the screen's own density up to a sane number of pixels. */
  private fit(): void {
    const { clientWidth: w, clientHeight: h } = this.host;
    const density = this.lite ? 1 : Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(MAX_PIXELS / Math.max(1, w * h)));
    if (w === this.width && h === this.height && density === this.density) return;
    this.width = w; this.height = h; this.density = density;
    this.canvas.width = Math.round(w * density);
    this.canvas.height = Math.round(h * density);
  }

  private throwBurst({ kind, x = this.width / 2, y = this.height / 2, to, lift = 0, ms = 0, step = 1, flavour }: Burst): void {
    const { width: w, height: h } = this;
    const more = Math.min(step, 5) - 1;
    switch (kind) {
      case "find":
        // First the child: an answer in the very frame after the tap. A blink later both corners go off.
        this.pop(x, y, 38 + more * 6, 1, flavour);
        this.glints(x, y, 18 + more * 4, 1);
        this.cannons(0.14, 46 + more * 12, 3 + more, flavour);
        break;
      case "discovery":
        this.pop(x, y, 20, 0.75, flavour);
        this.glints(x, y, 12, 0.8);
        break;
      case "finale":
        [0, 0.5, 1.05].forEach((at) => this.cannons(at, 52, 4, flavour));
        for (let i = 0; i < 6; i++) this.firework(between(0.12, 0.88) * w, between(0.12, 0.45) * h, 0.2 + i * 0.27);
        for (let i = 0; i < 60; i++) this.sheet({ x: between(0, w), y: -30, vx: 0, vy: between(60, 200), age: -between(0.5, 2.4) }, flavour);
        break;
      case "gift":
        this.pop(x, y, 70, 1.35, "stars");
        this.glints(x, y, 30, 1.5);
        this.cannons(0.25, 40, 5, flavour);
        break;
      case "stamp":
        // With the press of the stamp (PassportCompletion), not before it.
        this.pop(x, y, 44, 1, flavour, 0.2);
        this.glints(x, y, 22, 1.1, 0.2);
        break;
      case "land":
        this.glints(x, y, 16, 0.6);
        break;
      case "trail":
        if (to) for (let i = 0; i < 46; i++) {
          // The dust is laid along the star's own path (StarFlight.tsx), each grain at the moment the star is there.
          const t = i / 45;
          this.glint(x + (to.x - x) * t + between(-5, 5), y + (to.y - y) * t - lift * 4 * t * (1 - t) + between(-5, 5), between(-26, 26), between(-10, 40), -t * ms / 1000, between(0.35, 0.8));
        }
        break;
      case "shut":
        // The two banks touch: small clouds are squeezed out of the seam, with a little gold.
        for (let i = 0; i < 12; i++) this.puff(w / 2, (i + Math.random()) * h / 12, i % 2 ? 1 : -1, -between(0.24, 0.36));
        for (let i = 0; i < 22; i++) this.glint(w / 2, between(0, h), between(-1, 1) * w * 0.55, between(-60, 60), -between(0.26, 0.42), between(0.5, 1));
        break;
      case "part":
        // The clouds take the last of the paper with them: the next search opens on a clean picture.
        for (const p of this.pieces) if (p.life === Infinity) p.vx += (p.x < w / 2 ? -1 : 1) * w * between(2.6, 4);
        for (let i = 0; i < 34; i++) this.glint(w / 2 + between(-0.06, 0.06) * w, between(0, h), between(-1, 1) * w * 0.9, between(-120, 60), -between(0.1, 0.4), between(0.4, 0.9));
        break;
    }
    if (this.lite) this.pieces = this.pieces.filter((_, i) => i % 3 !== 0);
  }

  /** How big a piece is here: the landing demo's small frame and a desktop window are not the same party. */
  private unit(): number { return Math.min(1.7, Math.max(0.55, Math.min(this.width, this.height) / 430)); }

  /** A taller screen pulls harder, so the paper is on the floor in about the same time everywhere: before the next search. */
  private pull(): number { return Math.min(1.7, Math.max(0.6, this.height / 780)); }

  private sheet(at: Partial<Piece> & { x: number; y: number }, flavour?: CelebrationKind): void {
    const u = this.unit(), own = flavour && FLAVOURS[flavour];
    const roll = Math.random();
    const starry = flavour === "stars" || flavour === "sparkles";
    const shape: Shape = roll < (starry ? 0.3 : 0.13) ? "star" : own && roll < 0.45 ? own.shape : roll < 0.82 ? "paper" : "dot";
    const [color, back] = this.papers[own && shape === own.shape ? pick(own.papers) : shape === "star" ? 0 : Math.floor(Math.random() * this.papers.length)]!;
    // Most pieces near one size, a few much bigger: a crowd, not a pattern.
    const size = u * (1.05 + Math.pow(Math.random(), 2.4) * 1.5);
    const long = shape === "paper" && Math.random() < 0.3;
    this.pieces.push({
      shape, color, back, vx: 0, vy: 0, gravity: between(780, 1040) * this.pull(), drag: between(2.1, 3.2),
      w: size * (shape === "paper" ? long ? 5 : between(8, 12) : shape === "dot" ? between(4, 6) : between(8, 11)),
      h: size * (long ? between(18, 26) : between(11, 17)),
      turn: between(0, TAU), spin: between(-5, 5), tilt: between(0, TAU), flip: between(5, 13) * pick([1, -1]),
      sway: between(14, 46), swayRate: between(2.5, 5.5), age: 0, life: Infinity, ...at,
    });
  }

  private ribbon(x: number, y: number, vx: number, vy: number, age: number): void {
    const u = this.unit(), [color, back] = this.papers[Math.floor(Math.random() * 6)]!;
    this.pieces.push({ shape: "ribbon", x, y, vx, vy, color, back, gravity: 720 * this.pull(), drag: 2.4, w: u * between(60, 100), h: u * between(5, 7), turn: between(0, TAU), spin: between(-1.6, 1.6), tilt: between(0, TAU), flip: between(8, 12), sway: 30, swayRate: 3, age, life: Infinity });
  }

  private glint(x: number, y: number, vx: number, vy: number, age: number, life: number): void {
    const size = this.unit() * between(3, 9);
    this.pieces.push({ shape: "glint", x, y, vx, vy, color: pick([this.papers[0]![0], this.papers[6]![0], this.papers[0]![1]]), back: "", gravity: 60, drag: 2.6, w: size, h: size, turn: between(0, TAU), spin: between(-3, 3), tilt: between(0, TAU), flip: between(10, 18), sway: 0, swayRate: 0, age, life });
  }

  private puff(x: number, y: number, side: number, age: number): void {
    const size = this.unit() * between(26, 58);
    this.pieces.push({ shape: "puff", x, y, vx: side * between(0.5, 1.5) * this.width, vy: between(-60, 40), color: this.papers[6]![0], back: "", gravity: -30, drag: 4.5, w: size, h: size, turn: 0, spin: 0, tilt: 0, flip: 0, sway: 0, swayRate: 0, age, life: between(0.6, 1) });
  }

  /** Paper thrown out of one point, a little more up than down. */
  private pop(x: number, y: number, count: number, force: number, flavour?: CelebrationKind, at = 0): void {
    const reach = Math.min(this.width, this.height) * 2.3 * force;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * TAU + between(-0.2, 0.2), speed = reach * between(0.35, 1);
      this.sheet({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - reach * 0.32, age: -at }, flavour);
    }
  }

  private glints(x: number, y: number, count: number, force: number, at = 0): void {
    const reach = Math.min(this.width, this.height) * 1.5 * force;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * TAU + between(-0.15, 0.15), speed = reach * between(0.3, 1);
      this.glint(x, y, Math.cos(angle) * speed, Math.sin(angle) * speed, -at, between(0.45, 0.95));
    }
  }

  /** One cannon in each bottom corner, aimed up and in. The paper reaches most of the way up, hangs, and comes down. */
  private cannons(at: number, count: number, ribbons: number, flavour?: CelebrationKind): void {
    const { width: w, height: h } = this;
    for (const side of [1, -1]) {
      const x = side > 0 ? -10 : w + 10;
      for (let i = 0; i < count + ribbons; i++) {
        const vy = -h * between(1.7, 4.1), vx = side * w * between(0.2, 2.2), age = -at - between(0, 0.13);
        if (i < ribbons) this.ribbon(x, h * 0.96, vx, vy, age);
        else this.sheet({ x, y: h * 0.96, vx, vy, age }, flavour);
      }
    }
  }

  private firework(x: number, y: number, at: number): void {
    const [color, back] = pick(this.papers), reach = Math.min(this.width, this.height) * 1.15;
    for (let i = 0; i < 26; i++) {
      const angle = (i / 26) * TAU, speed = reach * (i % 2 ? 1 : 0.6);
      this.glint(x, y, Math.cos(angle) * speed, Math.sin(angle) * speed, -at, between(0.7, 1.15));
      if (i % 2) Object.assign(this.pieces.at(-1)!, { color, back });
    }
  }

  private draw = (now: number): void => {
    const pen = this.pen!, elapsed = (now - this.last) / 1000, dt = Math.min(MAX_STEP, Math.max(0, elapsed));
    this.last = now;
    // Six slow frames in a row, not one hiccup while a picture decodes.
    this.slow = elapsed > 0.03 ? this.slow + 1 : 0;
    if (this.slow > 6 && !this.lite) {
      this.lite = true;
      this.pieces = this.pieces.filter((_, i) => i % 3 !== 0);
    }
    this.fit();
    const { width, height, density: d } = this;
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.clearRect(0, 0, this.canvas.width, this.canvas.height);
    let kept = 0;
    for (const p of this.pieces) {
      p.age += dt;
      if (p.age > 0) {
        const air = Math.exp(-p.drag * dt);
        p.vx *= air;
        p.vy = p.vy * air + p.gravity * dt;
        p.x += (p.vx + p.sway * Math.cos(p.age * p.swayRate + p.tilt)) * dt;
        p.y += p.vy * dt;
        p.turn += p.spin * dt;
        // Gone: burnt out, fallen past the bottom, or out of sight on its way outward (nothing here ever turns back).
        if (p.age > p.life || (p.y > height + 60 && p.vy > 0) || (p.x < -90 && p.vx <= 0) || (p.x > width + 90 && p.vx >= 0)) continue;
        if (p.x > -90 && p.x < width + 90 && p.y > -90) this.paint(pen, p, d);
      }
      this.pieces[kept++] = p;
    }
    this.pieces.length = kept;
    if (kept) { this.frame = requestAnimationFrame(this.draw); return; }
    // Nothing in the air: no canvas, no frame loop, no memory held.
    this.frame = 0;
    this.canvas.remove();
    this.canvas.width = this.canvas.height = this.width = this.height = 0;
  };

  private paint(pen: CanvasRenderingContext2D, p: Piece, d: number): void {
    const cos = Math.cos(p.turn) * d, sin = Math.sin(p.turn) * d, face = Math.cos(p.tilt + p.age * p.flip);
    pen.fillStyle = face > 0 || !p.back ? p.color : p.back;
    if (p.shape === "paper") {
      // A sheet turning over: squeezed by the angle it is seen at, its darker back showing on the way round.
      pen.setTransform(cos, sin, -sin * face, cos * face, p.x * d, p.y * d);
      pen.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      return;
    }
    if (p.shape === "ribbon") {
      pen.setTransform(cos, sin, -sin, cos, p.x * d, p.y * d);
      pen.strokeStyle = p.color; pen.lineWidth = p.h; pen.lineCap = pen.lineJoin = "round";
      pen.beginPath();
      // Two soft waves running along it, wider at the tail: a streamer, not a zigzag.
      for (let i = 0; i <= 20; i++) pen.lineTo((i / 20 - 0.5) * p.w, Math.sin(i * 0.62 - p.age * p.flip) * p.h * (0.7 + i * 0.06));
      pen.stroke();
      return;
    }
    // What fades here shrinks: a scale costs nothing and never leaves a grey ghost over the picture.
    const left = p.life === Infinity ? 1 : 1 - p.age / p.life;
    const grow = p.shape === "puff" ? 0.6 + 0.6 * Math.min(1, p.age * 4) : p.shape === "glint" && p.life !== Infinity ? Math.min(1, left * 1.6) * (0.65 + 0.35 * face) : 1;
    const sx = p.w * grow, sy = sx * (p.shape === "glint" || p.shape === "puff" || p.shape === "ring" ? 1 : face);
    pen.setTransform(cos * sx, sin * sx, -sin * sy, cos * sy, p.x * d, p.y * d);
    if (p.shape === "dot" || p.shape === "ring") {
      pen.beginPath(); pen.arc(0, 0, 1, 0, TAU);
      if (p.shape === "dot") pen.fill(); else { pen.lineWidth = 0.22; pen.strokeStyle = p.color; pen.stroke(); }
      return;
    }
    if (p.shape === "puff") pen.globalAlpha = Math.min(1, left * 2);
    pen.fill(this.shapes[p.shape]);
    pen.globalAlpha = 1;
  }
}

const parties = new WeakMap<HTMLElement, Party>();
/** Throw a burst inside `host` (an empty, positioned, pointer-transparent box). Bursts overlap freely. */
export function fire(host: HTMLElement, burst: Burst): void {
  let party = parties.get(host);
  if (!party) parties.set(host, (party = new Party(host)));
  party.fire(burst);
}
