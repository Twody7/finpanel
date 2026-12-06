import { render, screen } from "@testing-library/react";
import { TestProviders } from "@/test/providers";
import { TOURS, tourForPath } from "@/app/tours/registry";
import en from "@/shared/i18n/en.json";
import { HomePage } from "./HomePage";

const dashboard = () => TOURS.get("dashboard")!;

test("the Dashboard tour is a replay with no opening card, all steps optional", () => {
  expect(dashboard().opening).toBe(false);
  expect(dashboard().steps.map((s) => s.id)).toEqual([
    "start",
    "months",
    "categories",
  ]);
  expect(dashboard().steps.every((s) => s.optional && s.kind === "look")).toBe(
    true,
  );
  expect(tourForPath("/", { replay: true })).toBe("dashboard");
  for (const s of dashboard().steps) {
    const c = (
      en.tours.dashboard as unknown as Record<string, { title: string }>
    )[s.id];
    expect(c?.title).toBeTruthy();
  }
});

test("an empty household shows the start hook on its Go to Accounts link", async () => {
  const { container } = render(
    <TestProviders>
      <HomePage />
    </TestProviders>,
  );
  await screen.findByRole("link", { name: /go to accounts/i });
  const start = container.querySelector('[data-tour="dashboard.start"]');
  expect(start?.tagName).toBe("A");
  expect(start).toHaveAttribute("href");
  expect(container.querySelector('[data-tour="dashboard.months"]')).toBeNull();
});
