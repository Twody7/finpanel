import { isMonth } from "@/features/expenses/month";

export type PlanSearch = { month?: string };

export const validatePlanSearch = (
  search: Record<string, unknown>,
): PlanSearch => ({
  month: isMonth(search.month) ? search.month : undefined,
});
