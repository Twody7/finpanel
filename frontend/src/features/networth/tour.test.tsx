import { render, screen } from "@testing-library/react";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, server } from "@/test/server";
import { clickTargetsAreNavigation, missingRequired } from "@/test/tourTargets";
import { TOURS, tourForPath } from "@/app/tours/registry";
import { emptyNetWorth } from "./fixtures";
import { NetWorthPage } from "./NetWorthPage";

test("an empty household shows every step's target", async () => {
  server.use(
    http.get("/api/v1/networth", () => HttpResponse.json(emptyNetWorth())),
    http.get("/api/v1/networth/history", () => HttpResponse.json([])),
    http.get("/api/v1/networth/items", () => HttpResponse.json([])),
  );
  render(<NetWorthPage />, { wrapper: TestProviders });
  await screen.findByRole("region", { name: "Net worth figures" });
  expect(missingRequired("networth")).toEqual([]);
  expect(document.querySelector('[data-tour="networth.items"]')).not.toBeNull();
  expect(clickTargetsAreNavigation("networth")).toBe(true);
});

test("the tour opens with a centred card, and belongs to /net-worth", () => {
  expect(TOURS.get("networth")!.steps[0]).toMatchObject({
    id: "intro",
    kind: "centred",
  });
  expect(tourForPath("/net-worth")).toBe("networth");
});
