import { useSyncExternalStore } from "react";

/**
 * "Hide amounts": one switch for the whole app that blurs every total and balance. Kept in
 * this browser's localStorage, deliberately not cleared on logout, so a screen shared in
 * public stays private across sessions; every open tab follows a change.
 */
const KEY = "finpanel.hideAmounts";
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === "true";
  } catch {
    return false;
  }
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  const onStorage = (e: StorageEvent) => e.key === KEY && onChange();
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

export function setHideAmounts(hidden: boolean) {
  try {
    localStorage.setItem(KEY, String(hidden));
  } catch {
    /* storage unavailable: the choice lasts until reload */
  }
  listeners.forEach((l) => l());
}

export function useHideAmounts(): [boolean, (hidden: boolean) => void] {
  const hidden = useSyncExternalStore(subscribe, read, () => false);
  return [hidden, setHideAmounts];
}
