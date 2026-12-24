import { describe, expect, test } from "bun:test";

import {
  FILL,
  focusedOn,
  pannedTo,
  placedView,
  relativeView,
  resolveView,
  scaleBounds,
  type View,
  zoomedAbout,
} from "./viewport";

const image = { width: 400, height: 300 };

describe("resolveView", () => {
  test("fill covers the frame and centers the overflowing side", () => {
    expect(resolveView(FILL, { width: 200, height: 300 }, image)).toEqual({
      scale: 1,
      x: -100,
      y: 0,
      filled: true,
    });
    expect(resolveView(FILL, { width: 400, height: 100 }, image)).toEqual({
      scale: 1,
      x: 0,
      y: -100,
      filled: true,
    });
  });
  test("fill follows the frame when it changes", () => {
    const tall = resolveView(FILL, { width: 200, height: 300 }, image);
    const wide = resolveView(FILL, { width: 800, height: 300 }, image);
    expect(tall.scale).toBe(1);
    expect(wide.scale).toBe(2);
  });
  test("manual cannot expose the frame behind the image", () => {
    const view = resolveView(
      { kind: "manual", scale: 2, x: 50, y: -1000 },
      { width: 200, height: 300 },
      image,
    );
    expect(view).toEqual({ scale: 2, x: 0, y: -300, filled: false });
  });
  test("manual cannot go below fill or above the maximum", () => {
    const frame = { width: 200, height: 300 };
    expect(
      resolveView({ kind: "manual", scale: 0.1, x: -100, y: 0 }, frame, image),
    ).toEqual({ scale: 1, x: -100, y: 0, filled: false });
    expect(
      resolveView({ kind: "manual", scale: 1000, x: 0, y: 0 }, frame, image)
        .scale,
    ).toBe(40);
  });
  test("panning at the filling scale slides the overflowing side", () => {
    const frame = { width: 200, height: 300 };
    const filled = resolveView(FILL, frame, image);
    const panned = resolveView(pannedTo(filled, -200, 50), frame, image);
    expect(panned).toEqual({ scale: 1, x: -200, y: 0, filled: false });
  });
  test("an unmeasured frame shows the image as is", () => {
    expect(resolveView(FILL, null, image)).toEqual({
      scale: 1,
      x: 0,
      y: 0,
      filled: true,
    });
  });
});

describe("zoomedAbout", () => {
  const frame = { width: 200, height: 300 };
  test("holds the image pixel under the anchor still", () => {
    const before = resolveView(FILL, frame, image);
    const anchor = { x: 100, y: 150 };
    const intent = zoomedAbout(before, anchor, 2, frame, image);
    const after = resolveView(intent, frame, image);
    const pixelBefore = (anchor.x - before.x) / before.scale;
    const pixelAfter = (anchor.x - after.x) / after.scale;
    expect(pixelAfter).toBeCloseTo(pixelBefore);
  });
  test("returns to fill when zooming out past it", () => {
    const before = resolveView(
      { kind: "manual", scale: 2, x: 0, y: 0 },
      frame,
      image,
    );
    expect(zoomedAbout(before, { x: 0, y: 0 }, 0.9, frame, image)).toBe(FILL);
  });
});

test("wheel zoom at the limit keeps both anchor coordinates fixed", () => {
  const frame = { width: 200, height: 300 };
  const before = resolveView(
    { kind: "manual", scale: 40, x: -7900, y: -5850 },
    frame,
    image,
  );
  const anchor = { x: 100, y: 150 };
  const after = resolveView(
    zoomedAbout(before, anchor, 80, frame, image),
    frame,
    image,
  );
  expect(after).toEqual(before);
  const below = resolveView(
    { kind: "manual", scale: 20, x: -3900, y: -2850 },
    frame,
    image,
  );
  const crossing = resolveView(
    zoomedAbout(below, anchor, 80, frame, image),
    frame,
    image,
  );
  expect(crossing.scale).toBe(40);
  expect((anchor.x - crossing.x) / crossing.scale).toBeCloseTo(
    (anchor.x - below.x) / below.scale,
  );
  expect((anchor.y - crossing.y) / crossing.scale).toBeCloseTo(
    (anchor.y - below.y) / below.scale,
  );
});

test("a small image still covers the frame during manual gestures and resizing", () => {
  const frame = { width: 200, height: 300 };
  const tiny = { width: 2, height: 2 };
  const filled = resolveView(FILL, frame, tiny);
  const panned = resolveView(pannedTo(filled, -20, 0), frame, tiny);
  expect(panned.scale).toBe(150);
  expect(panned.x).toBe(-20);
  expect(
    resolveView(
      zoomedAbout(panned, { x: 100, y: 150 }, 200, frame, tiny),
      frame,
      tiny,
    ).scale,
  ).toBe(150);
  const resized = resolveView(
    pannedTo(panned, panned.x, panned.y),
    { width: 400, height: 600 },
    tiny,
  );
  expect(resized.scale).toBe(300);
});

test("focusing centers a region at a third of the frame", () => {
  const frame = { width: 200, height: 150 };
  const region = { x: 300, y: 200, width: 10, height: 5 };
  const view = resolveView(focusedOn(region, frame, image), frame, image);
  expect(view.scale).toBe(4.5);
  expect(view.x + (region.x + region.width / 2) * view.scale).toBe(100);
  expect(view.y + (region.y + region.height / 2) * view.scale).toBe(75);
});

test("a relative view shows the same part of another image alike", () => {
  const frame = { width: 200, height: 150 };
  const view = resolveView(
    { kind: "manual", scale: 1, x: -50, y: -25 },
    frame,
    image,
  );
  const relative = relativeView(view, frame, image);
  // Twice the filling scale, centered on pixel (150, 100) of 400 × 300.
  expect(relative).toEqual({ kind: "manual", zoom: 2, u: 0.375, v: 1 / 3 });
  const larger = { width: 1600, height: 1200 };
  expect(placedView(relative, frame, larger)).toEqual({
    scale: 0.25,
    x: -50,
    y: -25,
    filled: false,
  });
  const wider = { width: 800, height: 400 };
  const placed = placedView(relative, frame, wider);
  expect(placed.scale).toBe(0.75);
  expect(placed.x).toBeCloseTo(-125);
  expect(placed.y).toBeCloseTo(-25);
  expect(relativeView(resolveView(FILL, frame, image), frame, image)).toEqual(
    FILL,
  );
});

describe("views framed by a circle", () => {
  const frame = { width: 600, height: 400 };
  // The same dish photographed twice: closer and off to one side, then small and near a corner.
  const near = {
    width: 4000,
    height: 3000,
    circle: { x: 2300, y: 1400, radius: 1250 },
  };
  const far = {
    width: 1600,
    height: 1200,
    circle: { x: 420, y: 700, radius: 330 },
  };
  type Dish = typeof near;
  /** Where a place of the dish, in radii from its center, lies in the frame. */
  const onScreen = (
    view: View,
    { circle }: Dish,
    across: number,
    down = 0,
  ) => ({
    x: view.x + (circle.x + across * circle.radius) * view.scale,
    y: view.y + (circle.y + down * circle.radius) * view.scale,
  });
  const expectAlike = (one: View, other: View) => {
    for (const [across, down] of [
      [0, 0],
      [1, 0],
      [0, -1],
      [-0.6, 0.35],
    ] as const) {
      const here = onScreen(one, near, across, down);
      const there = onScreen(other, far, across, down);
      expect(there.x).toBeCloseTo(here.x, 6);
      expect(there.y).toBeCloseTo(here.y, 6);
    }
  };

  test("fit the whole circle, centered", () => {
    const view = resolveView(FILL, frame, near);
    expect(view.scale).toBeCloseTo(400 / 2500, 10);
    expect(onScreen(view, near, 0)).toEqual({ x: 300, y: 200 });
    expectAlike(view, resolveView(FILL, frame, far));
  });

  test("show the same place of the dish at the same size after zooming and panning", () => {
    const zoomed = resolveView(
      zoomedAbout(
        resolveView(FILL, frame, near),
        { x: 410, y: 90 },
        0.9,
        frame,
        near,
      ),
      frame,
      near,
    );
    const panned = resolveView(
      pannedTo(zoomed, zoomed.x + 260, zoomed.y - 140),
      frame,
      near,
    );
    for (const view of [zoomed, panned]) {
      const linked = placedView(relativeView(view, frame, near), frame, far);
      expect(linked.scale * far.circle.radius).toBeCloseTo(
        view.scale * near.circle.radius,
        8,
      );
      expectAlike(view, linked);
      // And back again.
      const back = placedView(relativeView(linked, frame, far), frame, near);
      expect(back.scale).toBeCloseTo(view.scale, 10);
      expect(back.x).toBeCloseTo(view.x, 6);
      expect(back.y).toBeCloseTo(view.y, 6);
    }
  });

  test("stay alike at the bounds of panning and zooming", () => {
    // The far dish ends beyond the photo here, and still lines up.
    const corner = resolveView(
      { kind: "manual", scale: 0.5, x: 1e6, y: -1e6 },
      frame,
      near,
    );
    expect(onScreen(corner, near, -1, 1)).toEqual({ x: 300, y: 200 });
    expectAlike(
      corner,
      placedView(relativeView(corner, frame, near), frame, far),
    );
    const closest = resolveView(
      { kind: "manual", scale: 1e6, x: 0, y: 0 },
      frame,
      near,
    );
    expect(closest.scale).toBe(scaleBounds(frame, near).max);
    expectAlike(
      closest,
      placedView(relativeView(closest, frame, near), frame, far),
    );
  });
});
