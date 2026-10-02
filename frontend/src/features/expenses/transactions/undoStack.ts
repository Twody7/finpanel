import type { Snapshot } from "../api";

export const UNDO_LIMIT = 20;
export type UndoEntry = { label: string; previous: Snapshot[] };

export const push = (stack: UndoEntry[], entry: UndoEntry): UndoEntry[] =>
  [entry, ...stack].slice(0, UNDO_LIMIT);

export const pop = (stack: UndoEntry[]): [UndoEntry | null, UndoEntry[]] => [
  stack[0] ?? null,
  stack.slice(1),
];
