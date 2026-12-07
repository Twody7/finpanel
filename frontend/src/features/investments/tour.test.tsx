import { render, screen } from "@testing-library/react";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, server } from "@/test/server";
import {
  clickTargetsAreNavigation,
  missingRequired,
  missingSteps,
} from "@/test/tourTargets";
import { TOURS, tourForPath } from "@/app/tours/registry";
import { overviewFixture } from "./fixtures";
import { InvestmentsPage } from "./InvestmentsPage";

function show(empty: boolean) {
  server.use(
    http.get("/api/v1/investments/overview", () =>
      HttpResponse.json(
        empty
          ? overviewFixture({ groups: [], split: [], accounts: [] })
          : overviewFixture(),
      ),
    ),
  );
  render(<InvestmentsPage />, { wrapper: TestProviders });
}

test("an empty household shows every step's target", async () => {
  show(true);
  await screen.findByRole("link", { name: /connect kraken/i });
  expect(missingSteps("investments")).toEqual([]);
  expect(clickTargetsAreNavigation("investments")).toBe(true);
});

test("with holdings, Trade and Import are shown; Connect Kraken is skipped", async () => {
  show(false);
  await screen.findByRole("table", { name: "Holdings" });
  expect(missingRequired("investments")).toEqual([]);
  expect(missingSteps("investments")).toEqual(["kraken"]);
});

test("the tour opens with a centred card, and belongs to /investments", () => {
  const steps = TOURS.get("investments")!.steps;
  expect(steps[0]).toMatchObject({ id: "intro", kind: "centred" });
  expect(TOURS.get("investments")!.opening).toBe(true);
  expect(tourForPath("/investments")).toBe("investments");
  expect(tourForPath("/net-worth")).not.toBe("investments");
});
