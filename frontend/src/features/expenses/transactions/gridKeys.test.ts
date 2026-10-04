import { initialGrid, reduce, type KeyInput } from "./gridKeys";

const k = (key: string, o: Partial<KeyInput> = {}): KeyInput => ({
  key,
  shift: false,
  mod: false,
  alt: false,
  composing: false,
  ...o,
});
const ctx = { rowIds: ["a", "b", "c"], optionCount: 4, sortable: true };

test("letters open the picker filtered; they never move rows", () => {
  const r = reduce(initialGrid, k("j"), ctx);
  expect(r.state).toMatchObject({ open: true, query: "j", row: 0 });
});

test("arrows move rows when closed and options when open", () => {
  let s = reduce(initialGrid, k("ArrowDown"), ctx).state;
  expect(s.row).toBe(1);
  s = reduce(s, k("Enter"), ctx).state;
  expect(s.open).toBe(true);
  s = reduce(s, k("ArrowDown"), ctx).state;
  expect(s.option).toBe(1);
  const assign = reduce(s, k("Enter", { shift: true }), ctx);
  expect(assign.command).toEqual({
    type: "assign",
    option: 1,
    remember: true,
  });
  expect(assign.state.open).toBe(false);
});

test("down on the last row asks for the next page", () => {
  const s = { ...initialGrid, row: 2 };
  expect(reduce(s, k("ArrowDown"), ctx).command).toEqual({
    type: "page",
    delta: 1,
  });
});

test("selection: space toggles, shift extends, mod+a selects all, escape clears", () => {
  let s = reduce(initialGrid, k(" "), ctx).state;
  expect([...s.selected]).toEqual(["a"]);
  s = reduce(s, k("ArrowDown", { shift: true }), ctx).state;
  expect([...s.selected]).toEqual(["a", "b"]);
  s = reduce(s, k("a", { mod: true }), ctx).state;
  expect(s.selected.size).toBe(3);
  s = reduce(s, k("Escape"), ctx).state;
  expect(s.selected.size).toBe(0);
});

test("commands", () => {
  expect(reduce(initialGrid, k("z", { mod: true }), ctx).command).toEqual({
    type: "undo",
  });
  expect(reduce(initialGrid, k("Delete"), ctx).command).toEqual({
    type: "clear",
  });
  expect(reduce(initialGrid, k("]"), ctx).command).toEqual({
    type: "month",
    delta: 1,
  });
  expect(reduce(initialGrid, k("?", { shift: true }), ctx).command).toEqual({
    type: "help",
  });
  expect(reduce(initialGrid, k("2"), ctx).command).toEqual({
    type: "shortcut",
    n: 2,
  });
});

test("pending rows ignore sorting keys but still navigate", () => {
  const pending = { ...ctx, sortable: false };
  expect(reduce(initialGrid, k("f"), pending).state.open).toBe(false);
  expect(reduce(initialGrid, k("Delete"), pending).command).toBeNull();
  expect(reduce(initialGrid, k("ArrowDown"), pending).state.row).toBe(1);
});

test("IME composition is left alone", () => {
  expect(reduce(initialGrid, k("a", { composing: true }), ctx).handled).toBe(
    false,
  );
});

test("Shift+F10 and the ContextMenu key open the row menu", () => {
  expect(reduce(initialGrid, k("F10", { shift: true }), ctx).command).toEqual({
    type: "menu",
  });
  expect(reduce(initialGrid, k("ContextMenu"), ctx).command).toEqual({
    type: "menu",
  });
  expect(reduce(initialGrid, k("F10"), ctx).handled).toBe(false);
});

test("Space inside an open picker is swallowed: it neither closes it nor selects the row", () => {
  const open = { ...initialGrid, open: true, query: "fo", option: 1 };
  const r = reduce(open, k(" "), ctx);
  expect(r.handled).toBe(true);
  expect(r.command).toBeNull();
  expect(r.state).toBe(open);
});
