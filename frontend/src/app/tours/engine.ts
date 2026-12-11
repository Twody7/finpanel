import type { TourDefinition, TourId, TourStep } from "./types";

/** How a tour ended. Every one marks it seen, a replay's too (else a held Show me around
 *  would come back after it); `stopAll` also turns tours off. `external-navigation` is a route change the tour didn't make (Back, a link, a
 *  typed address). */
export type EndReason =
  | "notNow"
  | "close"
  | "escape"
  | "done"
  | "goToAccounts"
  | "stopAll"
  | "external-navigation";

export type RunningState = {
  phase: "opening" | "step";
  tour: TourId;
  replay: boolean;
  /** The tour's steps for this device. With an opening card, `steps[0]` is it (`intro`). */
  steps: TourStep[];
  opening: boolean;
  index: number;
  /** The way the person last moved, so a missing step is skipped in that direction. */
  dir: 1 | -1;
  /** Indexes of the steps known to be missing (their target never appeared). */
  missing: number[];
};

export type EngineState =
  | { phase: "idle" }
  | RunningState
  | {
      phase: "ended";
      tour: TourId;
      replay: boolean;
      reason: EndReason;
      markSeen: boolean;
      setOff: boolean;
    };

export type EngineEvent =
  | {
      type: "start";
      def: TourDefinition;
      replay: boolean;
      phone: boolean;
      /** A replay's steps already known absent from the loaded page (indexes into the
       *  device's steps), so its count is right from the first card. */
      missing?: number[];
    }
  /** The opening card's Start; `missing` are steps already known absent from the page. */
  | { type: "begin"; missing?: number[] }
  | { type: "next" }
  | { type: "back" }
  | { type: "missing"; index: number }
  | { type: "end"; reason: EndReason }
  /** The window crossed 768px: the steps are filtered again for the new device. */
  | { type: "device"; def: TourDefinition; phone: boolean }
  | { type: "reset" };

export const IDLE: EngineState = { phase: "idle" };

/** The steps shown on this device: `device: "desktop"` ones are dropped on phones and vice versa. */
export function forDevice(steps: TourStep[], phone: boolean): TourStep[] {
  const device = phone ? "phone" : "desktop";
  return steps.filter((s) => !s.device || s.device === device);
}

export const isRunning = (s: EngineState): s is RunningState =>
  s.phase === "opening" || s.phase === "step";

/** Step `i` of a running tour (always in range: the engine only holds indexes it checked). */
export const stepAt = (s: RunningState, i: number = s.index): TourStep =>
  s.steps[i] as TourStep;

/** The index of the first real step (after the opening card, when there is one). */
export const firstStep = (s: Pick<RunningState, "opening">) =>
  s.opening ? 1 : 0;

/** The steps that will show, as indexes: everything after the opening card not known missing. */
export function visible(s: RunningState): number[] {
  const out: number[] = [];
  for (let i = firstStep(s); i < s.steps.length; i++)
    if (!s.missing.includes(i)) out.push(i);
  return out;
}

/** "2 of 9": where the current step is among the steps that will show. */
export function counter(s: RunningState): { current: number; total: number } {
  const shown = visible(s);
  return { current: shown.indexOf(s.index) + 1, total: shown.length };
}

const after = (s: RunningState, from: number) =>
  visible(s).find((i) => i > from);
const before = (s: RunningState, from: number) =>
  [...visible(s)].reverse().find((i) => i < from);

export const isLast = (s: RunningState) => after(s, s.index) === undefined;
export const isFirst = (s: RunningState) => before(s, s.index) === undefined;

function ended(
  s: { tour: TourId; replay: boolean },
  reason: EndReason,
): EngineState {
  return {
    phase: "ended",
    tour: s.tour,
    replay: s.replay,
    reason,
    markSeen: true,
    setOff: reason === "stopAll",
  };
}

/** Moves to the first step that will show at or after `from`; none left ends as Done. */
function landForward(s: RunningState, from: number): EngineState {
  const at = visible(s).find((i) => i >= from);
  return at === undefined
    ? ended(s, "done")
    : { ...s, phase: "step", index: at };
}

/** The tour engine's pure logic: which card shows, and how a tour ends. */
export function next(state: EngineState, event: EngineEvent): EngineState {
  switch (event.type) {
    case "start": {
      if (isRunning(state)) return state; // one at a time
      const steps = forDevice(event.def.steps, event.phone);
      const opening = event.def.opening;
      const base: RunningState = {
        phase: "opening",
        tour: event.def.id,
        replay: event.replay,
        steps,
        opening,
        index: 0,
        dir: 1,
        missing: [],
      };
      // A tour with no step to show never opens.
      if (steps.length <= firstStep(base)) return IDLE;
      if (opening && !event.replay) return base;
      const s = { ...base, missing: event.missing ?? [] };
      const first = visible(s)[0];
      return first === undefined ? IDLE : { ...s, phase: "step", index: first };
    }
    case "begin": {
      if (state.phase !== "opening") return state;
      const missing = [...state.missing, ...(event.missing ?? [])];
      return landForward({ ...state, missing, dir: 1 }, firstStep(state));
    }
    case "next": {
      if (state.phase !== "step") return state;
      const to = after(state, state.index);
      return to === undefined
        ? ended(state, "done")
        : { ...state, index: to, dir: 1 };
    }
    case "back": {
      if (state.phase !== "step") return state;
      const to = before(state, state.index);
      return to === undefined ? state : { ...state, index: to, dir: -1 };
    }
    case "missing": {
      if (!isRunning(state) || state.missing.includes(event.index))
        return state;
      const s = { ...state, missing: [...state.missing, event.index] };
      if (s.phase === "opening")
        // Nothing left to show: the tour doesn't open (and isn't marked seen).
        return visible(s).length ? s : IDLE;
      if (event.index !== s.index) return s;
      if (s.dir === -1) {
        const back = before(s, s.index);
        if (back !== undefined) return { ...s, index: back };
      }
      return landForward(s, s.index);
    }
    case "end":
      return isRunning(state) ? ended(state, event.reason) : state;
    case "device": {
      if (!isRunning(state) || event.def.id !== state.tour) return state;
      const all = event.def.steps;
      const steps = forDevice(all, event.phone);
      const order = (st: TourStep | undefined) => (st ? all.indexOf(st) : -1);
      // The current step, else the first one after it in the tour's own order, else the last.
      const at = order(stepAt(state));
      let index = steps.findIndex((st) => order(st) >= at);
      if (index < 0) index = steps.length - 1;
      const missing = state.missing
        .map((i) => steps.indexOf(stepAt(state, i)))
        .filter((i) => i >= 0);
      const s: RunningState = { ...state, steps, missing, index };
      if (s.phase === "opening") return visible(s).length ? s : IDLE;
      return landForward(s, Math.max(index, firstStep(s)));
    }
    case "reset":
      return IDLE;
  }
}
