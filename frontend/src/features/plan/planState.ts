import { addMonths } from "@/features/expenses/month";
import { toUnits } from "@/shared/decimal";
import type { Plan } from "./api";

/** True once a plan was confirmed: its lines are frozen and the checklist exists. */
export function isConfirmed(plan: Plan): boolean {
  if (plan.status === "planned" || plan.status === "done") return true;
  return plan.status === "closed" && plan.transfers.some((t) => t.id != null);
}

/** Inputs give way to plain figures once confirmed, or on a month that can't be planned. */
export const isFrozen = (plan: Plan) => isConfirmed(plan) || !plan.plannable;

/** The plan has no one to give money to (preview only: `shares_total` is rebuilt once confirmed). */
export const hasDestinations = (plan: Plan) =>
  plan.transfers.length > 0 || toUnits(plan.shares_total) > 0n;

/** "2000.0000" -> "2000.00": the API value as an input shows it, by string, never by Number. */
export function trim2(value: string): string {
  const [whole = "0", fraction = ""] = value.split(".");
  return `${whole}.${fraction.padEnd(2, "0").slice(0, 2)}`;
}

/** "50.00" -> "50", "33.3300" -> "33.33". */
export function trimShare(value: string): string {
  const [whole = "0", fraction = ""] = value.split(".");
  const kept = fraction.replace(/0+$/, "");
  return kept ? `${whole}.${kept}` : whole;
}

export const AMOUNT = /^\d+(\.\d{1,2})?$/;

/** The first day of the month after `month`, as "1 November". */
export function closeFrom(month: string, locale: string) {
  const next = addMonths(month, 1);
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(
    new Date(
      Date.UTC(Number(next.slice(0, 4)), Number(next.slice(5, 7)) - 1, 1),
    ),
  );
}
