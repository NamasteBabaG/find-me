// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fire } from "../party";
import { fireParty } from "../party-launch";

/** A pen that remembers where the paper was, and a clock that the test turns by hand. */
let frames: FrameRequestCallback[], now: number, pen: Record<string, unknown>, drawn: { x: number; y: number }[];
const frame = (ms = 1000 / 60) => { now += ms; drawn = []; const due = frames; frames = []; due.forEach(run => run(now)); };

beforeEach(() => {
  frames = []; now = 0; drawn = [];
  pen = Object.fromEntries(["clearRect", "fillRect", "beginPath", "arc", "fill", "stroke", "lineTo"].map(name => [name, () => undefined]));
  pen.setTransform = (_a: number, _b: number, _c: number, _d: number, x: number, y: number) => { if (x || y) drawn.push({ x, y }); };
  vi.stubGlobal("Path2D", class {});
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(run));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(pen as never);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(390);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(780);
});
afterEach(() => { document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const box = () => document.body.appendChild(document.createElement("div"));

describe("the party engine", () => {
  it("puts any number of bursts on one canvas, and leaves nothing behind when the paper has landed", () => {
    const host = box();
    fire(host, { kind: "find", x: 100, y: 300 });
    fire(host, { kind: "land", x: 300, y: 40 });
    expect(host.querySelectorAll("*")).toHaveLength(1);
    expect(frames).toHaveLength(1);
    for (let i = 0; i < 30; i++) frame();
    expect(drawn.length).toBeGreaterThan(100);
    // The clouds open on the next hide 2920ms after the tap and take what is still falling with them.
    let ms = 500;
    while (ms < 2920) { frame(); ms += 1000 / 60; }
    fire(host, { kind: "part" });
    while (frames.length && ms < 10_000) { frame(); ms += 1000 / 60; }
    expect(ms).toBeLessThan(4400);
    expect(host.children).toHaveLength(0);
    fire(host, { kind: "find" });
    expect(host.children).toHaveLength(1);
  });

  it("starts at the child, and grows with every find of the picture", () => {
    const host = box();
    fire(host, { kind: "find", x: 100, y: 300 });
    frame(); frame();
    const first = drawn.length;
    expect(drawn.every(p => Math.hypot(p.x - 100, p.y - 300) < 80)).toBe(true);
    const third = box();
    frames = [];
    fire(third, { kind: "find", x: 100, y: 300, step: 3 });
    frame(); frame();
    expect(drawn.length).toBeGreaterThan(first);
  });

  it("never lets a late frame throw the paper across the screen", () => {
    const host = box();
    fire(host, { kind: "discovery", x: 200, y: 200 });
    frame(); frame();
    const before = drawn;
    frame(800);
    const reach = Math.max(...drawn.map((p, i) => before[i] ? Math.hypot(p.x - before[i]!.x, p.y - before[i]!.y) : 0));
    expect(drawn).toHaveLength(before.length);
    expect(reach).toBeLessThan(60);
  });

  it("gets lighter on a device that cannot keep up", () => {
    const quick = box(), weak = box();
    const at = (host: HTMLElement, ms: number) => { frames = []; fire(host, { kind: "finale" }); for (let t = 0; t < 1500; t += ms) frame(ms); return drawn.length; };
    expect(at(weak, 45)).toBeLessThan(at(quick, 16) * 0.85);
  });

  it("throws nothing for whoever asked for less motion", async () => {
    const host = box();
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    fireParty(host, { kind: "finale" });
    await vi.dynamicImportSettled();
    expect(host.children).toHaveLength(0);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    fireParty(host, { kind: "finale" });
    await vi.dynamicImportSettled();
    expect(host.children).toHaveLength(1);
  });
});
