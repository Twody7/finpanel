import type { Snapshot, Txn } from "../api";

export const UNDO_LIMIT = 20;
/**
 * `previous` is what the server puts back; `before` is how those rows looked on screen
 * before the write, so the table can show them exactly as they were again.
 */
export type UndoEntry = {
  label: string;
  previous: Snapshot[];
  before?: Txn[];
  /** Rows a month change took out of the list: only their undo reads the list again. */
  dropped?: string[];
};

export const push = (stack: UndoEntry[], entry: UndoEntry): UndoEntry[] =>
  [entry, ...stack].slice(0, UNDO_LIMIT);

export const pop = (stack: UndoEntry[]): [UndoEntry | null, UndoEntry[]] => [
  stack[0] ?? null,
  stack.slice(1),
];
