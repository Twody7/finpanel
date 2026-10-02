import { pop, push, UNDO_LIMIT, type UndoEntry } from "./undoStack";

const e = (label: string): UndoEntry => ({ label, previous: [] });

test("newest first, capped at the limit", () => {
  let stack: UndoEntry[] = [];
  for (let i = 0; i < UNDO_LIMIT + 5; i++) stack = push(stack, e(String(i)));
  expect(stack).toHaveLength(UNDO_LIMIT);
  expect(stack[0]?.label).toBe(String(UNDO_LIMIT + 4));
  const [top, rest] = pop(stack);
  expect(top?.label).toBe(String(UNDO_LIMIT + 4));
  expect(rest).toHaveLength(UNDO_LIMIT - 1);
  expect(pop([])).toEqual([null, []]);
});
