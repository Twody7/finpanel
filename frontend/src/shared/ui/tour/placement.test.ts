import { clipToScrollParents, holeFor, placeCard } from "./placement";

const viewport = { width: 1280, height: 800 };
const card = { width: 352, height: 180 };
const desktop = { phone: false };

test("below the target, centred on it, 12px away", () => {
  const at = placeCard(
    { top: 100, left: 500, width: 120, height: 40 },
    card,
    viewport,
    desktop,
  );
  expect(at).toEqual({ top: 152, left: 384, docked: null });
});

test("above the target when there is no room below it", () => {
  const at = placeCard(
    { top: 720, left: 500, width: 120, height: 40 },
    card,
    viewport,
    desktop,
  );
  expect(at.top).toBe(720 - 12 - 180);
  expect(at.left).toBe(384);
});

test("a preferred side with room wins", () => {
  const at = placeCard(
    { top: 100, left: 500, width: 120, height: 40 },
    card,
    viewport,
    { ...desktop, side: "right" },
  );
  expect(at.left).toBe(500 + 120 + 12);
  // Centred on the target's height: 120 - 90.
  expect(at.top).toBe(30);
});

test("a preferred side without room falls back to the usual order", () => {
  const at = placeCard(
    { top: 100, left: 1000, width: 200, height: 40 },
    card,
    viewport,
    { ...desktop, side: "right" },
  );
  expect(at.top).toBe(152);
});

test("a target as tall as the window: the card floats at the bottom centre", () => {
  const at = placeCard(
    { top: 0, left: 100, width: 1080, height: 800 },
    card,
    viewport,
    desktop,
  );
  expect(at).toEqual({ top: 800 - 16 - 180, left: 464, docked: null });
});

test("the card is clamped 16px inside the window", () => {
  const at = placeCard(
    { top: 100, left: 0, width: 120, height: 40 },
    card,
    viewport,
    desktop,
  );
  expect(at.left).toBe(16);
  const right = placeCard(
    { top: 100, left: 1240, width: 40, height: 40 },
    card,
    viewport,
    desktop,
  );
  expect(right.left).toBe(1280 - 16 - 352);
});

test("a rail step sits beside the held-open rail, centred on its entry", () => {
  const at = placeCard(
    { top: 300, left: 12, width: 216, height: 40 },
    card,
    viewport,
    { ...desktop, side: "right", railLeft: 252 },
  );
  expect(at).toEqual({ top: 230, left: 252, docked: null });
});

test("no target: centred in the window", () => {
  const at = placeCard(null, { width: 400, height: 200 }, viewport, desktop);
  expect(at).toEqual({ top: 300, left: 440, docked: null });
});

describe("phone", () => {
  const phone = { width: 360, height: 640 };
  const small = { width: 328, height: 200 };

  test("a target in the top half: docked at the bottom", () => {
    const at = placeCard(
      { top: 120, left: 16, width: 200, height: 40 },
      small,
      phone,
      { phone: true },
    );
    expect(at).toEqual({ top: 640 - 16 - 200, left: 16, docked: "bottom" });
  });

  test("a target the docked card would cover: docked at the top", () => {
    // The card's top is 424; the target's bottom (440) is lower than 424 - 12.
    const at = placeCard(
      { top: 400, left: 16, width: 200, height: 40 },
      small,
      phone,
      { phone: true },
    );
    expect(at).toEqual({ top: 16, left: 16, docked: "top" });
  });

  test("no target: docked at the bottom", () => {
    expect(placeCard(null, small, phone, { phone: true }).docked).toBe(
      "bottom",
    );
  });
});

test("the cut-out is the target plus its padding, with a rounder corner", () => {
  const target = { top: 100, left: 200, width: 80, height: 32 };
  expect(holeFor(target, 6, 8)).toEqual({
    top: 94,
    left: 194,
    width: 92,
    height: 44,
    radius: 14,
  });
  expect(holeFor(target, 6, 30).radius).toBe(18);
  expect(holeFor(target, 4, 6).radius).toBe(10);
  // A square region (a tab strip, a table) gets the large radius.
  expect(holeFor(target, 6, 0).radius).toBe(14);
});

describe("clipToScrollParents", () => {
  function strip(overflowX: string) {
    const outer = document.createElement("div");
    outer.style.overflowX = overflowX;
    const target = document.createElement("a");
    outer.appendChild(target);
    document.body.appendChild(outer);
    outer.getBoundingClientRect = () =>
      ({ top: 0, left: 0, width: 300, height: 40 }) as DOMRect;
    Object.defineProperty(outer, "clientWidth", { value: 300 });
    Object.defineProperty(outer, "clientHeight", { value: 40 });
    return { outer, target };
  }
  afterEach(() => document.body.replaceChildren());

  test("a target half out of a scrolled strip keeps only its visible part", () => {
    const { target } = strip("auto");
    expect(
      clipToScrollParents(target, {
        top: 0,
        left: 280,
        width: 100,
        height: 40,
      }),
    ).toEqual({ top: 0, left: 280, width: 20, height: 40 });
  });

  test("a target wholly out of the strip has nothing left", () => {
    const { target } = strip("auto");
    expect(
      clipToScrollParents(target, { top: 0, left: 320, width: 100, height: 40 })
        .width,
    ).toBe(0);
  });

  test("an ancestor that doesn't clip changes nothing", () => {
    const { target } = strip("visible");
    const rect = { top: 0, left: 280, width: 100, height: 40 };
    expect(clipToScrollParents(target, rect)).toEqual(rect);
  });
});
