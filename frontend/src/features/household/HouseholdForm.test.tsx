import { render, screen, waitFor } from "@testing-library/react";
import { HouseholdForm } from "./HouseholdForm";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

function household() {
  server.use(
    http.get("/api/v1/household", () =>
      HttpResponse.json({
        id: "h",
        name: "Maple Street",
        base_currency: "EUR",
        locale: "en-GB",
        number_format: "auto",
        setup_completed: true,
      }),
    ),
  );
}

/**
 * These assert class strings, which is weaker than asserting layout - jsdom computes no
 * geometry, so "is this field 320px wide or half a grid track" is not observable here.
 * What they do pin is the contract that matters: `columns` defaults to 1, so the setup
 * wizard - the other consumer of this form - keeps the wrapping row it has always had, and
 * only a host that opts in gets the paired sub-grid.
 */
async function renderForm(columns?: 1 | 2) {
  household();
  render(
    <TestProviders>
      <HouseholdForm submitLabel="Save" columns={columns} />
    </TestProviders>,
  );
  const currency = await screen.findByLabelText(/base currency/i);
  const row = currency.closest("div")?.parentElement;
  return { currency, row };
}

test("defaults to one column, so the setup wizard's wrapping row is unchanged", async () => {
  const { currency, row } = await renderForm();
  await waitFor(() => expect(row?.className).toContain("flex-wrap"));
  expect(row?.className).not.toContain("grid-cols-2");
  // Capped, because in a wrapping row nothing else bounds it.
  expect(currency.className).toContain("max-w-xs");
});

test("columns=2 pairs the fields in a sub-grid and lets the track bound them", async () => {
  const { currency, row } = await renderForm(2);
  await waitFor(() => expect(row?.className).toContain("sm:grid-cols-2"));
  expect(row?.className).not.toContain("flex-wrap");
  // No cap: the grid track bounds it now, and a cap would reintroduce the very gutter this
  // layout exists to remove.
  expect(currency.className).not.toContain("max-w-xs");
});
