import { useSyncExternalStore } from "react";
import type { RoleChoice } from "@/features/plan/roleDraft";

/**
 * One account's role writes, outside any component: a role the person has chosen but not yet
 * sent, and the saves and Undos, which run one at a time and in order. A toast's Undo
 * outlives the dialog its select was in, and a dialog opened again must see a save still
 * running, so none of this lives in component state.
 */
type Line = {
  tail: Promise<void>;
  /** Writes queued or running. */
  running: number;
  /** The latest role chosen and not yet taken by a save: whichever save runs next takes it,
   *  so a role chosen while another is saving replaces any chosen before it. */
  next: RoleChoice | null;
  /** A role is chosen and its save not yet queued (the select waits for the person to
   *  settle on one). */
  chosen: boolean;
};

const lines = new Map<string, Line>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function line(id: string): Line {
  let l = lines.get(id);
  if (!l) {
    l = { tail: Promise.resolve(), running: 0, next: null, chosen: false };
    lines.set(id, l);
  }
  return l;
}

/** Runs a write after every write already queued for the account. A task handles its own
 *  errors; a throw only ends that task. */
export function queueRoleWrite(
  id: string,
  task: () => Promise<void>,
): Promise<void> {
  const l = line(id);
  l.running++;
  emit();
  const run = l.tail
    .then(task)
    .catch(() => {})
    .finally(() => {
      l.running--;
      emit();
    });
  l.tail = run;
  return run;
}

/** The person chose a role: it waits, unsent, for `takeChosenRole`. */
export function chooseRole(id: string, role: RoleChoice) {
  const l = line(id);
  l.next = role;
  l.chosen = true;
  emit();
}

/** Marks the chosen role as handed to a queued save; false when nothing was waiting. */
export function settleChosenRole(id: string): boolean {
  const l = line(id);
  if (!l.chosen) return false;
  l.chosen = false;
  emit();
  return true;
}

/** The latest chosen role, for the save that runs now; null when a save before it took it. */
export function takeChosenRole(id: string): RoleChoice | null {
  const l = line(id);
  const next = l.next;
  l.next = null;
  return next;
}

/** Forgets a chosen role that hasn't been saved yet (its save failed before it). */
export function dropChosenRole(id: string) {
  const l = line(id);
  l.next = null;
  l.chosen = false;
  emit();
}

const busy = (id: string) => {
  const l = lines.get(id);
  return !!l && (l.running > 0 || l.chosen);
};

/** True while a role is chosen and not yet saved, or a save or Undo is queued or running,
 *  for the account: its role and Show in Expenses aren't settled. */
export function useRoleBusy(id: string): boolean {
  return useSyncExternalStore(subscribe, () => busy(id));
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** Tests only: forgets every account's writes, so a test left mid-save can't hold the next. */
export function resetRoleWrites() {
  lines.clear();
  emit();
}
