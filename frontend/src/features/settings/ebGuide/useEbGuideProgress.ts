import { useSyncExternalStore } from "react";
import type { Env, StepId } from "./steps";

/**
 * What this browser remembers of the Enable Banking guide. A convenience only: the steps
 * finpanel can see (a certificate, a tested Application ID, a connected bank) are derived
 * from the server every time, so losing this loses just the manual ticks.
 */
export type EbGuideProgress = {
  /** The environment picked in step 1; null until picked. */
  env: Env | null;
  /** The manual steps ticked by hand. */
  ticked: StepId[];
  /** The fingerprint the certificate step was ticked for: a new key un-ticks it. */
  certificateFor: string | null;
  /** Where the person was: a step id, or "finished". */
  current: string | null;
  /** The Application ID whose latest test here said "Connected". */
  probeOkFor: string | null;
  /** Links to the person's own copies of the privacy policy and terms, if they made any. */
  policyLinks: { privacy?: string; terms?: string };
  /** When "Finish" was clicked (YYYY-MM-DD). */
  finishedOn: string | null;
};

export const STORAGE_KEY = "finpanel.guide.enable-banking.v1";

const EMPTY: EbGuideProgress = {
  env: null,
  ticked: [],
  certificateFor: null,
  current: null,
  probeOkFor: null,
  policyLinks: {},
  finishedOn: null,
};

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

function parse(raw: string | null): EbGuideProgress {
  if (!raw) return EMPTY;
  try {
    const v = JSON.parse(raw) as Record<string, unknown> | null;
    if (!v || typeof v !== "object") return EMPTY;
    const links = (v.policyLinks ?? {}) as Record<string, unknown>;
    return {
      env: v.env === "production" || v.env === "sandbox" ? v.env : null,
      ticked: Array.isArray(v.ticked)
        ? (v.ticked.filter((x) => typeof x === "string") as StepId[])
        : [],
      certificateFor: str(v.certificateFor),
      current: str(v.current),
      probeOkFor: str(v.probeOkFor),
      policyLinks: {
        ...(str(links.privacy) ? { privacy: str(links.privacy)! } : {}),
        ...(str(links.terms) ? { terms: str(links.terms)! } : {}),
      },
      finishedOn: str(v.finishedOn),
    };
  } catch {
    return EMPTY;
  }
}

// Storage can be missing or throw (private windows, blocked site data). Then this in-memory
// copy carries the guide for as long as the page lives.
let memory: EbGuideProgress = EMPTY;
let storageBroken = false;
let cachedRaw: string | null | undefined;
let cached: EbGuideProgress = EMPTY;
const listeners = new Set<() => void>();

function snapshot(): EbGuideProgress {
  if (storageBroken) return memory;
  let raw: string | null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    return memory;
  }
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cached = parse(raw);
  }
  return cached;
}

function write(next: EbGuideProgress) {
  memory = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    storageBroken = true;
  }
  listeners.forEach((l) => l());
}

function update(fn: (prev: EbGuideProgress) => EbGuideProgress) {
  write(fn(snapshot()));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Forgets everything, including the in-memory copy (tests start from a clean slate). */
export function resetEbGuideProgress() {
  storageBroken = false;
  memory = EMPTY;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* nothing stored */
  }
  listeners.forEach((l) => l());
}

export const progressActions = {
  setEnv: (env: Env) => update((p) => ({ ...p, env })),
  setTicked: (id: StepId, on: boolean, certificateFor?: string | null) =>
    update((p) => ({
      ...p,
      ticked: on
        ? [...p.ticked.filter((x) => x !== id), id]
        : p.ticked.filter((x) => x !== id),
      ...(id === "certificate"
        ? { certificateFor: on ? (certificateFor ?? null) : null }
        : {}),
    })),
  setCurrent: (current: string) => update((p) => ({ ...p, current })),
  /** The latest test of the saved Application ID: ok, or not (which un-ticks step 7). */
  recordProbe: (appId: string | null, ok: boolean) =>
    update((p) => ({ ...p, probeOkFor: ok ? appId : null })),
  setPolicyLink: (which: "privacy" | "terms", link: string) =>
    update((p) => {
      const policyLinks = { ...p.policyLinks };
      if (link) policyLinks[which] = link;
      else delete policyLinks[which];
      return { ...p, policyLinks };
    }),
  finish: (on: string) =>
    update((p) => ({ ...p, finishedOn: on, current: "finished" })),
};

export function useEbGuideProgress(): EbGuideProgress {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
