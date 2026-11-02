import { add, compare, fromUnits, negate, toUnits } from "@/shared/decimal";
import type { PlanAccount, PlanAccountIn } from "./api";
import { trim2 } from "./planState";

export type RoleChoice = "none" | "everyday" | "savings" | "investing";
export const ROLES: RoleChoice[] = ["none", "everyday", "savings", "investing"];

// Amounts and shares stay strings end to end: typed, checked and sent as text.
export const DECIMAL = /^\d+(\.\d{1,2})?$/;

/** The fields of one account's role as they are being edited, as typed. The role itself is
 *  not part of it: it is chosen on the Accounts tab, so it is always the stored one. */
export type Draft = {
  buffer: string;
  share: string;
  match: string;
};

/** An account in the monthly routine: the only kind Admin → Monthly plan edits. */
export type RoledAccount = PlanAccount & {
  role: NonNullable<PlanAccount["role"]>;
};

export const hasRole = (a: PlanAccount): a is RoledAccount => a.role !== null;

/** What shows under the buffer and share fields: i18n keys from `draftErrors`, then the
 *  translated messages in the components. */
export type FieldErrors = { buffer?: string; share?: string };

export const isDestination = (r: RoleChoice) =>
  r === "savings" || r === "investing";

/** Whether a destination says what transfers to it look like: an account with no incoming
 *  entries to match, tracked by hand or at an exchange (Kraken), whose line is ticked by the
 *  money leaving its source (Ruling 106). */
export const takesMatchText = (kind: PlanAccount["kind"]) =>
  kind === "manual" || kind === "exchange";

// The API sends money at four decimals; the input shows it in cents, as it is typed.
export const savedDraft = (a: PlanAccount): Draft => ({
  buffer: a.buffer != null ? trim2(a.buffer) : "",
  share: a.share ?? "",
  match: a.match_text ?? "",
});

/** Whether the draft differs from what is stored, in the fields the stored role takes. */
export function isDirty(a: PlanAccount, d: Draft) {
  const s = savedDraft(a);
  const role = a.role ?? "none";
  if (role === "everyday") return d.buffer.trim() !== s.buffer;
  if (isDestination(role)) {
    return (
      d.share.trim() !== s.share ||
      (takesMatchText(a.kind) && d.match.trim() !== s.match)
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
 *  as zero until it is fixed. Only accounts in the plan's currency count: the plan splits
 *  between those alone. */
export function draftTotal(
  accounts: PlanAccount[],
  drafts: Record<string, Draft>,
) {
  let total = 0n;
  for (const a of accounts) {
    if (!a.eligible || !isDestination(a.role ?? "none")) continue;
    const d = drafts[a.account_id] ?? savedDraft(a);
    total += validShare(d.share) ? toUnits(d.share.trim()) : 0n;
  }
  return fromUnits(total);
}

/** How a shares total stands against 100%: exactly full, or how much is left or over, as a
 *  plain percentage ("15", "12.5"). The rule behind the Shares card. */
export function shareGap(total: string): {
  kind: "full" | "left" | "over";
  value: string;
} {
  const diff = compare(total, "100");
  if (diff === 0) return { kind: "full", value: "0" };
  if (diff < 0) return { kind: "left", value: pct(add("100", negate(total))) };
  return { kind: "over", value: pct(add(total, "-100")) };
}

/** The i18n keys of what is wrong with a draft for the account's role, by field; empty when
 *  it can be saved. */
export function draftErrors(a: PlanAccount, d: Draft): FieldErrors {
  const role = a.role ?? "none";
  const errors: FieldErrors = {};
  if (role === "everyday" && !DECIMAL.test(d.buffer.trim())) {
    errors.buffer = "admin.plan.accounts.amountInvalid";
  }
  if (isDestination(role) && !validShare(d.share)) {
    errors.share = "admin.plan.accounts.shareInvalid";
  }
  return errors;
}

/** The body `PUT /plan/settings/accounts/{id}` takes: the stored role with the draft's
 *  fields, so the role (and with it Show in Expenses) never changes from here. Match text is
 *  sent only for an account tracked by hand or at an exchange (`takesMatchText`). */
export function toRoleBody(a: RoledAccount, d: Draft): PlanAccountIn {
  if (a.role === "everyday")
    return { role: "everyday", buffer: d.buffer.trim() };
  return {
    role: a.role,
    share: d.share.trim(),
    ...(takesMatchText(a.kind) ? { match_text: d.match.trim() || null } : {}),
  };
}
