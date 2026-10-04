/**
 * The triage table's keyboard model as a pure reducer, so every key binding is unit-tested
 * without a DOM. The table maps the returned command onto API calls.
 *
 * Letters only ever filter the picker — R is Rent, not "remember" — which is why Remember is
 * ⇧↵ and Transfer/Exclude are picker options rather than letter shortcuts.
 */
export type GridState = {
  row: number;
  open: boolean;
  query: string;
  option: number;
  selected: ReadonlySet<string>;
  anchor: number | null;
};
export type KeyInput = {
  key: string;
  shift: boolean;
  mod: boolean;
  alt: boolean;
  composing: boolean;
};
export type GridContext = {
  rowIds: readonly string[];
  optionCount: number;
  sortable: boolean;
};
export type Command =
  | { type: "assign"; option: number; remember: boolean }
  | { type: "shortcut"; n: number }
  | { type: "clear" }
  | { type: "undo" }
  | { type: "month"; delta: -1 | 1 }
  | { type: "page"; delta: 1 }
  | { type: "help" }
  | { type: "menu" };
export type Result = {
  state: GridState;
  command: Command | null;
  handled: boolean;
};

export const initialGrid: GridState = {
  row: 0,
  open: false,
  query: "",
  option: 0,
  selected: new Set(),
  anchor: null,
};

const printable = (k: KeyInput) =>
  k.key.length === 1 && !k.mod && !k.alt && k.key !== " ";
const closed = (s: GridState): GridState => ({
  ...s,
  open: false,
  query: "",
  option: 0,
});

function between(ids: readonly string[], a: number, b: number): Set<string> {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  return new Set(ids.slice(lo, hi + 1));
}

function move(
  s: GridState,
  row: number,
  extend: boolean,
  ids: readonly string[],
): GridState {
  if (!extend) return { ...s, row };
  const anchor = s.anchor ?? s.row;
  return { ...s, row, anchor, selected: between(ids, anchor, row) };
}

export function reduce(s: GridState, k: KeyInput, ctx: GridContext): Result {
  const done = (
    state: GridState = s,
    command: Command | null = null,
  ): Result => ({ state, command, handled: true });
  const pass: Result = { state: s, command: null, handled: false };
  if (k.composing) return pass;
  const key = k.key.length === 1 ? k.key.toLowerCase() : k.key;
  if (k.mod && key === "z") return done(s, { type: "undo" });
  if (k.mod && key === "a")
    return done({ ...s, selected: new Set(ctx.rowIds) });
  if (k.mod || k.alt) return pass;

  if (s.open) {
    switch (k.key) {
      case "ArrowDown":
        return done({
          ...s,
          option: Math.min(s.option + 1, Math.max(ctx.optionCount - 1, 0)),
        });
      case "ArrowUp":
        return done({ ...s, option: Math.max(s.option - 1, 0) });
      case "Enter":
        return ctx.optionCount > 0
          ? done(closed(s), {
              type: "assign",
              option: s.option,
              remember: k.shift,
            })
          : done();
      case "Escape":
        return done(closed(s));
      case "Tab":
        return { state: closed(s), command: null, handled: false };
      case "Backspace":
        return done({ ...s, query: s.query.slice(0, -1), option: 0 });
      // Space would otherwise reach the trigger button as a click and close the picker;
      // it never selects a row from in here either.
      case " ":
        return done();
    }
    if (/^[1-9]$/.test(k.key) && s.query === "")
      return done(closed(s), { type: "shortcut", n: Number(k.key) });
    if (printable(k)) return done({ ...s, query: s.query + k.key, option: 0 });
    return pass;
  }

  const last = ctx.rowIds.length - 1;
  switch (k.key) {
    case "ArrowDown":
      return s.row >= last
        ? done(s, { type: "page", delta: 1 })
        : done(move(s, s.row + 1, k.shift, ctx.rowIds));
    case "ArrowUp":
      return s.row <= 0
        ? done()
        : done(move(s, s.row - 1, k.shift, ctx.rowIds));
    case "Enter":
      return ctx.sortable
        ? done({ ...s, open: true, query: "", option: 0 })
        : done();
    case " ": {
      const id = ctx.rowIds[s.row];
      if (id === undefined) return done();
      const selected = new Set(s.selected);
      if (selected.has(id)) selected.delete(id);
      else selected.add(id);
      return done({ ...s, selected, anchor: s.row });
    }
    case "Delete":
    case "Backspace":
      return ctx.sortable ? done(s, { type: "clear" }) : done();
    case "Escape":
      return s.selected.size
        ? done({ ...s, selected: new Set(), anchor: null })
        : pass;
    case "[":
      return done(s, { type: "month", delta: -1 });
    case "]":
      return done(s, { type: "month", delta: 1 });
    case "?":
      return done(s, { type: "help" });
    case "ContextMenu":
      return done(s, { type: "menu" });
    case "F10":
      return k.shift ? done(s, { type: "menu" }) : pass;
  }
  if (/^[1-9]$/.test(k.key))
    return ctx.sortable
      ? done(s, { type: "shortcut", n: Number(k.key) })
      : done();
  if (printable(k))
    return ctx.sortable
      ? done({ ...s, open: true, query: k.key, option: 0 })
      : done();
  return pass;
}
