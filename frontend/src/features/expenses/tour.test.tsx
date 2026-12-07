import { screen } from "@testing-library/react";
import { http, HttpResponse, server } from "@/test/server";
import { TOURS, tourForPath } from "@/app/tours/registry";
import en from "@/shared/i18n/en.json";
import { counts } from "./fixtures";
import { renderExpenses } from "./testing";

const tour = () => TOURS.get("expenses")!;

test("steps, copy and paths", () => {
  expect(tour().steps.map((s) => s.id)).toEqual([
    "intro",
    "month",
    "empty",
    "overview",
    "rules",
    "import",
    "startImport",
  ]);
  const copy = en.tours.expenses as unknown as Record<
    string,
    { title: string; body: string; action?: string }
  >;
  for (const s of tour().steps) {
    expect(copy[s.id]?.title).toBeTruthy();
    expect(copy[s.id]?.body).toBeTruthy();
    if (s.kind === "click") expect(copy[s.id]?.action).toBeTruthy();
  }
  // A tour never ends on a click.
  expect(tour().steps.at(-1)?.kind).toBe("look");
  expect(tourForPath("/expenses")).toBe("expenses");
  expect(tourForPath("/expenses/rules")).toBe("expenses");
  expect(tourForPath("/investments")).toBeNull();
});

test("an empty household shows the month, empty and tab hooks; click steps are tabs", async () => {
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ all: 0 })),
    ),
  );
  renderExpenses("/expenses?month=2026-09", { accounts: [] });
  await screen.findByRole("heading", { name: /connect a bank to see/i });
  const q = (id: string) => document.querySelector(`[data-tour="${id}"]`);
  expect(q("expenses.month")).not.toBeNull();
  expect(q("expenses.empty")?.querySelector("a[href]")).not.toBeNull();
  for (const s of tour().steps.filter((s) => s.kind === "click")) {
    const el = q(s.target!);
    expect(el, s.id).toHaveAttribute("role", "tab");
    expect(s.to).toBe(`/expenses/${s.id}`);
  }
});

test("the Import tab carries the Start import hook", async () => {
  renderExpenses("/expenses/import?month=2026-09");
  await screen.findByRole("button", { name: /start import/i });
  expect(
    document.querySelector('[data-tour="expenses.startImport"]'),
  ).not.toBeNull();
});
