import { add, compare, fromUnits, negate, toUnits } from "@/shared/decimal";
import type { PlanAccount, PlanAccountIn } from "./api";
import { trim2 } from "./planState";

export type RoleChoice = "none" | "everyday" | "savings" | "investing";
export const ROLES: RoleChoice[] = ["none", "everyday", "savings", "investing"];

// Amounts and shares stay strings end to end: typed, checked and sent as text.
export const DECIMAL = /^\d+(\.\d{1,2})?$/;

/** One account's role as it is being edited: every field as typed. */
export type Draft = {
  role: RoleChoice;
  buffer: string;
  share: string;
  match: string;
};

/** What shows under the buffer and share fields: i18n keys from `draftErrors`, then the
 *  translated messages in the components. */
export type FieldErrors = { buffer?: string; share?: string };

export const isDestination = (r: RoleChoice) =>
  r === "savings" || r === "investing";

// The API sends money at four decimals; the input shows it in cents, as it is typed.
export const savedDraft = (a: PlanAccount): Draft => ({
  role: a.role ?? "none",
  buffer: a.buffer != null ? trim2(a.buffer) : "",
  share: a.share ?? "",
  match: a.match_text ?? "",
});

export function isDirty(a: PlanAccount, d: Draft) {
  const s = savedDraft(a);
  if (d.role !== s.role) return true;
  if (d.role === "everyday") return d.buffer.trim() !== s.buffer;
  if (isDestination(d.role)) {
    return (
      d.share.trim() !== s.share ||
      (a.kind === "manual" && d.match.trim() !== s.match)
    );
  }
  return false;
}

/** "90.00" -> "90", "12.50" -> "12.5": a share reads as a plain percentage. */
export const pct = (s: string) =>
  s.includes(".") ? s.replace(/\.?0+$/, "") : s;

export const validShare = (s: string) =>
  DECIMAL.test(s.trim()) && compare(s.trim(), "100") <= 0;

const SLIDER_STEP = toUnits("5");

/** Where the 5% slider sits for a share: the share rounded to the nearest 5, half up
 *  ("33.33" -> "35", "12.5" -> "15"); "0" for an empty or unreadable one. Only the slider's
 *  position: the share itself stays as typed or stored. */
export function shareSliderValue(share: string): string {
  if (!validShare(share)) return "0";
  const units = toUnits(share.trim());
  const steps = (units + SLIDER_STEP / 2n) / SLIDER_STEP;
  return pct(fromUnits(steps * SLIDER_STEP));
}

/** What the shares would total with every unsaved edit applied. An unreadable share counts
 *  as zero until it is fixed. */
export function draftTotal(
  accounts: PlanAccount[],
  drafts: Record<string, Draft>,
) {
  let total = 0n;
  for (const a of accounts) {
    const d = drafts[a.account_id] ?? savedDraft(a);
    if (!isDestination(d.role)) continue;
    total += validShare(d.share) ? toUnits(d.share.trim()) : 0n;
  }
  return fromUnits(total);
}

/** The saved shares of every other savings or investing account: what a share typed for
 *  `accountId` adds to. */
export function othersShareTotal(
  accounts: PlanAccount[],
  accountId: string,
): string {
  let total = 0n;
  for (const a of accounts) {
    if (a.account_id === accountId || a.share == null) continue;
    if (!isDestination(a.role ?? "none")) continue;
    total += toUnits(a.share);
  }
  return fromUnits(total);
}

/** How a shares total stands against 100%: exactly full, or how much is left or over, as a
 *  plain percentage ("15", "12.5"). The one rule behind the Shares card and the share hint. */
export function shareGap(total: string): {
  kind: "full" | "left" | "over";
  value: string;
} {
  const diff = compare(total, "100");
  if (diff === 0) return { kind: "full", value: "0" };
  if (diff < 0) return { kind: "left", value: pct(add("100", negate(total))) };
  return { kind: "over", value: pct(add(total, "-100")) };
}

/** What all shares come to with this one: the line under a share on the Accounts tab. */
export function shareTotalHint(total: string): {
  key: string;
  values: Record<string, string>;
} {
  const gap = shareGap(total);
  if (gap.kind === "full") {
    return { key: "admin.plan.accounts.shareFull", values: {} };
  }
  if (gap.kind === "left") {
    return {
      key: "admin.plan.accounts.shareLeft",
      values: { left: gap.value },
    };
  }
  return { key: "admin.plan.accounts.shareOver", values: { over: gap.value } };
}

/** The i18n keys of what is wrong with a draft, by field; empty when it can be saved. */
export function draftErrors(d: Draft): FieldErrors {
  const errors: FieldErrors = {};
  if (d.role === "everyday" && !DECIMAL.test(d.buffer.trim())) {
    errors.buffer = "admin.plan.accounts.amountInvalid";
  }
  if (isDestination(d.role) && !validShare(d.share)) {
    errors.share = "admin.plan.accounts.shareInvalid";
  }
  return errors;
}

/** The body `PUT /plan/settings/accounts/{id}` takes, or null for "Not in the routine"
 *  (which is a DELETE). Match text is sent only for an account tracked by hand. */
export function toRoleBody(a: PlanAccount, d: Draft): PlanAccountIn | null {
  if (d.role === "none") return null;
  if (d.role === "everyday")
    return { role: "everyday", buffer: d.buffer.trim() };
  return {
    role: d.role,
    share: d.share.trim(),
    ...(a.kind === "manual" ? { match_text: d.match.trim() || null } : {}),
  };
}
