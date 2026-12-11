import { describe, expect, it } from "vitest";
import {
  IDLE,
  counter,
  forDevice,
  isFirst,
  isLast,
  next,
  stepAt,
  type EngineEvent,
  type EngineState,
} from "./engine";
import type { TourDefinition, TourStep } from "./types";

const look = (id: string, extra: Partial<TourStep> = {}): TourStep => ({
  id,
  target: `t.${id}`,
  kind: "look",
  ...extra,
});

const tour = (
  steps: TourStep[],
  extra: Partial<TourDefinition> = {},
): TourDefinition => ({
  id: "expenses",
  icon: null,
  opening: true,
  matches: () => true,
  steps: [{ id: "intro", target: null, kind: "centred" }, ...steps],
  ...extra,
});

const run = (state: EngineState, ...events: EngineEvent[]) =>
  events.reduce(next, state);

const start = (def: TourDefinition, replay = false, phone = false) =>
  next(IDLE, { type: "start", def, replay, phone });

const ABC = tour([look("a"), look("b"), look("c")]);

describe("tour engine", () => {
  it("starts on the opening card, Start goes to step 1, Next and Back move", () => {
    let s = start(ABC);
    expect(s).toMatchObject({ phase: "opening", index: 0 });
    s = next(s, { type: "begin" });
    expect(s).toMatchObject({ phase: "step", index: 1 });
    if (s.phase !== "step") throw new Error();
    expect(counter(s)).toEqual({ current: 1, total: 3 });
    expect(isFirst(s)).toBe(true);
    s = next(s, { type: "next" });
    expect(s).toMatchObject({ phase: "step", index: 2 });
    s = next(s, { type: "back" });
    expect(s).toMatchObject({ phase: "step", index: 1 });
    // Back on the first step stays.
    expect(next(s, { type: "back" })).toBe(s);
  });

  it("a missing target skips the step and lowers the total", () => {
    let s = run(start(ABC), { type: "begin" }, { type: "next" });
    expect(s).toMatchObject({ index: 2 });
    s = next(s, { type: "missing", index: 2 });
    expect(s).toMatchObject({ phase: "step", index: 3 });
    if (s.phase !== "step") throw new Error();
    expect(counter(s)).toEqual({ current: 2, total: 2 });
    expect(isLast(s)).toBe(true);
  });

  it("a missing step reached by Back skips backwards", () => {
    let s = run(
      start(ABC),
      { type: "begin" },
      { type: "next" },
      {
        type: "next",
      },
    );
    expect(s).toMatchObject({ index: 3 });
    s = run(s, { type: "back" }, { type: "missing", index: 2 });
    expect(s).toMatchObject({ phase: "step", index: 1 });
  });

  it("Start with steps already known missing lands on the first that shows", () => {
    const s = next(start(ABC), { type: "begin", missing: [1] });
    expect(s).toMatchObject({ phase: "step", index: 2 });
    if (s.phase !== "step") throw new Error();
    expect(counter(s)).toEqual({ current: 1, total: 2 });
  });

  it("the last Next ends the tour and marks it seen", () => {
    const s = run(
      start(ABC),
      { type: "begin" },
      { type: "next" },
      { type: "next" },
      { type: "next" },
    );
    expect(s).toMatchObject({
      phase: "ended",
      reason: "done",
      markSeen: true,
      setOff: false,
    });
  });

  it("the last step missing ends the tour as Done", () => {
    const s = run(
      start(ABC),
      { type: "begin" },
      { type: "next" },
      { type: "next" },
      { type: "missing", index: 3 },
    );
    expect(s).toMatchObject({ phase: "ended", reason: "done" });
  });

  it("every step missing on the opening card: the tour never opens", () => {
    const s = run(
      start(ABC),
      { type: "missing", index: 1 },
      { type: "missing", index: 2 },
      { type: "missing", index: 3 },
    );
    expect(s).toBe(IDLE);
  });

  it("a replay starts at step 1, and its end marks it seen like any run's", () => {
    let s = start(ABC, true);
    expect(s).toMatchObject({ phase: "step", index: 1, replay: true });
    s = next(s, { type: "end", reason: "close" });
    expect(s).toMatchObject({ phase: "ended", markSeen: true });
  });

  it("a tour without an opening card starts on its first step", () => {
    const s = start({ ...ABC, opening: false, steps: [look("a")] });
    expect(s).toMatchObject({ phase: "step", index: 0 });
    if (s.phase !== "step") throw new Error();
    expect(counter(s)).toEqual({ current: 1, total: 1 });
  });

  it("a route change the tour didn't make ends it and marks it seen", () => {
    const s = run(
      start(ABC),
      { type: "begin" },
      { type: "end", reason: "external-navigation" },
    );
    expect(s).toMatchObject({
      phase: "ended",
      reason: "external-navigation",
      markSeen: true,
    });
  });

  it("Stop showing tours ends, marks and turns tours off", () => {
    const s = next(start(ABC), { type: "end", reason: "stopAll" });
    expect(s).toMatchObject({ phase: "ended", markSeen: true, setOff: true });
  });

  it("one tour at a time: a start while one runs is ignored", () => {
    const s = start(ABC);
    expect(
      next(s, { type: "start", def: ABC, replay: true, phone: false }),
    ).toBe(s);
  });

  it("the device filter drops phone-only steps on desktop and desktop-only on phones", () => {
    const steps = [
      look("a"),
      look("menu", { device: "phone", kind: "click" }),
      look("b", { device: "desktop" }),
    ];
    expect(forDevice(steps, false).map((s) => s.id)).toEqual(["a", "b"]);
    expect(forDevice(steps, true).map((s) => s.id)).toEqual(["a", "menu"]);
    const s = run(start(tour(steps)), { type: "begin" });
    if (s.phase !== "step") throw new Error();
    expect(s.steps.map((x) => x.id)).toEqual(["intro", "a", "b"]);
    expect(counter(s).total).toBe(2);
  });

  it("a tour with no step for this device never opens", () => {
    expect(start(tour([look("m", { device: "phone" })]))).toBe(IDLE);
  });

  it("crossing the breakpoint refilters the steps and keeps the current one", () => {
    const def = tour([
      look("a"),
      look("p", { device: "phone" }),
      look("d", { device: "desktop" }),
      look("z"),
    ]);
    let s = run(start(def), { type: "begin" });
    if (s.phase !== "step") throw new Error();
    expect(counter(s)).toEqual({ current: 1, total: 3 });
    s = next(s, { type: "device", def, phone: true });
    if (s.phase !== "step") throw new Error();
    expect(s.steps.map((x) => x.id)).toEqual(["intro", "a", "p", "z"]);
    expect(stepAt(s).id).toBe("a");
    expect(counter(s)).toEqual({ current: 1, total: 3 });
  });

  it("crossing away from a device-only step lands on the next step that shows", () => {
    const def = tour([look("a"), look("d", { device: "desktop" }), look("z")]);
    let s = run(start(def), { type: "begin" }, { type: "next" });
    expect(s).toMatchObject({ index: 2 });
    s = next(s, { type: "device", def, phone: true });
    if (s.phase !== "step") throw new Error();
    expect(stepAt(s).id).toBe("z");
  });

  it("missing steps stay missing across a crossing", () => {
    const def = tour([look("a"), look("b"), look("p", { device: "phone" })]);
    let s = run(start(def), { type: "begin" }, { type: "missing", index: 2 });
    s = next(s, { type: "device", def, phone: true });
    if (s.phase !== "step") throw new Error();
    expect(s.steps[s.missing[0] ?? -1]?.id).toBe("b");
    expect(counter(s)).toEqual({ current: 1, total: 2 });
  });

  it("a replay starts with the steps already known absent: the count is right from the first card", () => {
    const s = next(IDLE, {
      type: "start",
      def: ABC,
      replay: true,
      phone: false,
      missing: [2, 3],
    });
    expect(s).toMatchObject({ phase: "step", index: 1 });
    if (s.phase !== "step") throw new Error();
    expect(counter(s)).toEqual({ current: 1, total: 1 });
    expect(isLast(s)).toBe(true);
  });

  it("a replay with every step absent never opens", () => {
    expect(
      next(IDLE, {
        type: "start",
        def: ABC,
        replay: true,
        phone: false,
        missing: [1, 2, 3],
      }),
    ).toBe(IDLE);
  });
});
