import { TOURS } from "@/app/tours/registry";
import type { TourId } from "@/app/tours/types";

const hook = (target: string) =>
  document.querySelector<HTMLElement>(`[data-tour="${target}"]`);

/** The steps of a registered tour whose target the page doesn't show (optional ones included). */
export function missingSteps(id: TourId): string[] {
  return (TOURS.get(id)?.steps ?? [])
    .filter((s) => s.target && !hook(s.target))
    .map((s) => s.id);
}

/** The steps a tour needs on this page state: not optional, no target, or the target is shown. */
export function missingRequired(id: TourId): string[] {
  return (TOURS.get(id)?.steps ?? [])
    .filter((s) => s.target && !s.optional && !hook(s.target))
    .map((s) => s.id);
}

/** Click steps may only lead through navigation: a link or a tab, never a control that writes. */
export function clickTargetsAreNavigation(id: TourId): boolean {
  return (TOURS.get(id)?.steps ?? [])
    .filter((s) => s.kind === "click" && s.target)
    .every((s) => {
      const el = hook(s.target!);
      return (
        !el ||
        el.matches("a[href]") ||
        el.getAttribute("role") === "tab" ||
        el.closest("a[href]") !== null
      );
    });
}
