import { describe, expect, it } from "vitest";
import { geoDistance, geoOrthographic } from "d3-geo";
import { CLOSE_INSET, CLOSE_MIN, closeFrame, flyPath, mapAlpha, METRE_A_PIXEL, NEAREST, PINCH, STEP, turnFor, wheelZoom, within } from "./globeZoom.ts";

describe("turnFor", () => {
  const at = (rot: [number, number], p: [number, number]) => geoOrthographic().rotate([rot[0], rot[1], 0]).scale(1).translate([0, 0])(p)!;

  it("shows the place at the offset asked for, on the near side", () => {
    const cases: { p: [number, number]; u: number; v: number; rot: [number, number] }[] = [
      { p: [2.35, 48.86], u: 0.3, v: -0.2, rot: [-10, -40] },
      { p: [139.7, 35.7], u: -0.6, v: 0.5, rot: [-130, -20] },
      { p: [-74, 40.7], u: 0, v: 0, rot: [80, -30] },
      { p: [151.2, -33.9], u: 0.45, v: 0.4, rot: [-150, 30] },
      { p: [-170, 10], u: -0.2, v: 0.1, rot: [175, 0] },
    ];
    for (const { p, u, v, rot } of cases) {
      const turn = turnFor(p, u, v, rot)!;
      expect(turn).not.toBeNull();
      const [x, y] = at(turn, p);
      expect(x).toBeCloseTo(u, 9);
      expect(-y).toBeCloseTo(v, 9);
      expect(Math.abs(turn[1])).toBeLessThanOrEqual(89);
      // On the near side: the place's distance from the centre under a quarter turn.
      const centre: [number, number] = [-turn[0], -turn[1]];
      const cos = Math.sin(p[1] * (Math.PI / 180)) * Math.sin(centre[1] * (Math.PI / 180)) + Math.cos(p[1] * (Math.PI / 180)) * Math.cos(centre[1] * (Math.PI / 180)) * Math.cos((p[0] - centre[0]) * (Math.PI / 180));
      expect(cos).toBeGreaterThan(0);
    }
  });

  it("keeps the turn it is at when the place is already there", () => {
    const rot: [number, number] = [-20, -45];
    const p: [number, number] = [30, 50];
    const [x, y] = at(rot, p);
    const turn = turnFor(p, x, -y, rot)!;
    expect(turn[0]).toBeCloseTo(rot[0], 9);
    expect(turn[1]).toBeCloseTo(rot[1], 9);
  });

  it("stays within a turn of where it was", () => {
    const turn = turnFor([10, 0], 0, 0, [710, 0])!;
    expect(turn[0]).toBeCloseTo(710, 9);
  });

  it("gives up where only a rolled globe could show the place", () => {
    expect(turnFor([0, 85], 0.5, 0, [0, -60])).toBeNull();
  });
});

describe("wheelZoom", () => {
  it("takes a trackpad's pinch at once, as far as the fingers spread", () => {
    // Chrome's pinch that doubles the fingers' spread, in its 18 steps.
    let zoom = 1;
    for (let i = 0; i < 18; i++) {
      const z = wheelZoom({ deltaY: (-100 * Math.log(2)) / 18, deltaMode: 0, ctrlKey: true }, 800);
      expect(z.ease).toBe(false);
      zoom *= z.factor;
    }
    expect(zoom).toBeCloseTo(2 ** PINCH, 9);
  });

  it("eases a mouse's notch, one step whatever the browser and system", () => {
    for (const e of [
      { deltaY: -100, deltaMode: 0, ctrlKey: false },
      { deltaY: -120, deltaMode: 0, ctrlKey: false },
      { deltaY: -3, deltaMode: 1, ctrlKey: false },
      { deltaY: -4.000244140625, deltaMode: 0, ctrlKey: false },
      { deltaY: -4.000244140625 * 7, deltaMode: 0, ctrlKey: true },
      { deltaY: -100, deltaMode: 0, ctrlKey: true },
    ]) {
      expect(wheelZoom(e, 800)).toEqual({ factor: STEP, ease: true });
    }
    expect(wheelZoom({ deltaY: 100, deltaMode: 0, ctrlKey: false }, 800)).toEqual({ factor: 1 / STEP, ease: true });
  });

  it("eases a trackpad's or a smooth-scrolling mouse's scrolling, a step for every 100 pixels", () => {
    const z = wheelZoom({ deltaY: -25, deltaMode: 0, ctrlKey: false }, 800);
    expect(z.ease).toBe(true);
    expect(z.factor).toBeCloseTo(STEP ** 0.25, 9);
  });
});

describe("within", () => {
  const stage = { fitScale: 400, width: 1000, height: 500 };

  it("stops a globe of routes at 40 times the scale that fits them", () => {
    expect(within({ ...stage, deep: false }, 1e9)).toBe(400 * NEAREST);
    expect(within({ ...stage, deep: false }, 1)).toBe(150);
  });

  it("lets a flight's globe zoom on to a metre a pixel", () => {
    expect(within({ ...stage, deep: true }, 1e9)).toBe(METRE_A_PIXEL);
    expect(within({ ...stage, deep: true }, 3e6)).toBe(3e6);
    // A metre a pixel: a degree of latitude is about 111 km of ground.
    expect((METRE_A_PIXEL * Math.PI) / 180 / 1000).toBeCloseTo(111.2, 1);
  });
});

describe("mapAlpha", () => {
  it("draws the land in full as far as other globes zoom, and fades it out over the next two steps", () => {
    expect(mapAlpha(1)).toBe(1);
    expect(mapAlpha(NEAREST)).toBe(1);
    expect(mapAlpha(NEAREST * STEP)).toBeCloseTo(0.5, 9);
    expect(mapAlpha(NEAREST * STEP * STEP)).toBe(0);
    expect(mapAlpha(1e6)).toBe(0);
  });
});

describe("closeFrame", () => {
  const shown = (f: { rot: [number, number]; scale: number }, w: number, h: number) => geoOrthographic().rotate([f.rot[0], f.rot[1], 0]).scale(f.scale).translate([w / 2, h / 2]);

  it("frames a short track as large as the stage holds, centred on its extent", () => {
    // Out 250 km east of a made-up airfield at 42° N and back: every point on one side of where it started.
    const pts: [number, number][] = Array.from({ length: 41 }, (_, i) => {
      const k = i <= 20 ? i / 20 : (40 - i) / 20;
      return [-71 + 3 * k, 42 + 0.2 * Math.sin((Math.PI * i) / 40)];
    });
    const f = closeFrame(pts, 800, 400, [-70, 42.1]);
    const xy = pts.map((p) => shown(f, 800, 400)(p)!);
    const [xs, ys] = [xy.map((p) => p[0]), xy.map((p) => p[1])];
    expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(400, 0);
    expect((Math.min(...ys) + Math.max(...ys)) / 2).toBeCloseTo(200, 0);
    // Wider than the stage's shape, it fills the stage's width but for the room at the sides for the buttons.
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(800 - 2 * CLOSE_INSET.x, 0);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(400 - 2 * CLOSE_INSET.y);
  });

  it("frames one place alone at the least extent", () => {
    expect(closeFrame([[-71, 42]], 800, 400, [-71, 42]).scale).toBeCloseTo((200 - CLOSE_INSET.y) / CLOSE_MIN, 6);
  });
});

describe("flyPath", () => {
  const centre = (v: { rot: [number, number] }): [number, number] => [-v.rot[0], -v.rot[1]];
  const scales = (path: ReturnType<typeof flyPath>) => Array.from({ length: 101 }, (_, i) => path.at(i / 100).scale);

  it("starts at the view it flies from and ends at the one it flies to", () => {
    const from = { rot: [-2, -51] as [number, number], scale: 900 };
    const to = { rot: [-116, -40] as [number, number], scale: 420 };
    const path = flyPath(from, to, 1000, 600, 180);
    for (const [k, v] of [[0, from], [1, to]] as const) {
      const at = path.at(k);
      expect(geoDistance(centre(at), centre(v))).toBeLessThan(1e-9);
      expect(at.scale / v.scale).toBeCloseTo(1, 9);
    }
  });

  it("takes as many steps as a zoom alone has", () => {
    const path = flyPath({ rot: [10, -20], scale: 300 }, { rot: [10, -20], scale: 300 * 2 ** 10 }, 800, 500, 150);
    expect(path.steps).toBeCloseTo(10, 9);
    expect(path.at(0.5).scale).toBeGreaterThan(300);
  });

  it("pulls back to cross the globe and comes in again, but no farther than the least scale", () => {
    const from = { rot: [-2, -51] as [number, number], scale: 2400 };
    const to = { rot: [-139, -35] as [number, number], scale: 2400 };
    const path = flyPath(from, to, 1000, 600, 180);
    const all = scales(path);
    expect(Math.min(...all)).toBeLessThan(2400 / 3);
    expect(Math.min(...all)).toBeGreaterThanOrEqual(180);
    // Out to the farthest point, then in again.
    const far = all.indexOf(Math.min(...all));
    for (let i = 1; i <= far; i++) expect(all[i]!).toBeLessThanOrEqual(all[i - 1]! + 1e-9);
    for (let i = far + 1; i < all.length; i++) expect(all[i]!).toBeGreaterThanOrEqual(all[i - 1]! - 1e-9);
    // Along the great circle, always on towards the end.
    const left = Array.from({ length: 101 }, (_, i) => geoDistance(centre(path.at(i / 100)), centre(to)));
    for (let i = 1; i < left.length; i++) expect(left[i]!).toBeLessThanOrEqual(left[i - 1]! + 1e-9);
  });

  it("stops pulling back at the least scale", () => {
    const path = flyPath({ rot: [0, -10], scale: 300 }, { rot: [-150, 10], scale: 300 }, 1000, 600, 280);
    expect(Math.min(...scales(path))).toBe(280);
  });

  it("keeps the turn's longitude near the one it starts from", () => {
    const path = flyPath({ rot: [358, -10], scale: 400 }, { rot: [-10, -10], scale: 400 }, 800, 500, 150);
    expect(Math.abs(path.at(0).rot[0] - 358)).toBeLessThan(1e-6);
    expect(Math.abs(path.at(0.5).rot[0] - path.at(0.49).rot[0])).toBeLessThan(5);
  });
});
