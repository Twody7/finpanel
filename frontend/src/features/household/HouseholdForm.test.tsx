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
  // Select wraps its control (for the chevron) and takes the caller's width there, so the
  // sizing classes live on the wrapper, and the row is two levels further up.
  const control = await screen.findByLabelText(/base currency/i);
  const currency = control.parentElement!;
  const row = currency.parentElement?.parentElement;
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
  await waitFor(() =>
    expect(row?.className).toContain(
      "[@container(min-width:36rem)]:grid-cols-2",
    ),
  );
  expect(row?.className).not.toContain("flex-wrap");
  // The cap only binds at `2xl`, where the sub-grid track (~280px) is narrower than it - below
  // `2xl`, GeneralTab's own grid is one column and the card is full width, so an uncapped
  // field renders 320-600px wide. The cap must stay in both branches; it is inert at `2xl`
  // (280 < 320) and load-bearing everywhere below it.
  expect(currency.className).toContain("max-w-xs");
});

// w-32 (the integer measure) was applied to a select by mistake - its default option reads
// "Match the region", ~110px of text in an 80px text box (128px select minus Select's own
// pl-3 pr-9), so the label clipped. A select takes max-w-xs, same as Base currency/Region.
test("the number format select is not clipped to the integer measure", async () => {
  const { row } = await renderForm(2);
  const numberFormat = screen.getByLabelText(/^number format$/i).parentElement!;
  expect(row?.contains(numberFormat)).toBe(true);
  expect(numberFormat.className).toContain("max-w-xs");
  expect(numberFormat.className).not.toContain("w-32");
});

// The locale hint used to be passed as the locale Select's own `hint`, so it rendered inside
// that select's cell alone - read as a caption for Region only, and inflated that cell's row
// height, leaving ragged dead space before Number format. It must be its own row, spanning
// both sub-columns, and still wired to the locale select via aria-describedby so the
// association removed with the `hint` prop isn't lost for assistive tech.
test("the locale hint renders as its own row spanning both sub-columns, still associated with the locale select", async () => {
  household();
  render(
    <TestProviders>
      <HouseholdForm submitLabel="Save" columns={2} />
    </TestProviders>,
  );
  const localeSelect = await screen.findByLabelText(/region/i);
  const hint = screen.getByText(/the interface is english for now/i);
  // Not inside the select's own wrapper (`flex flex-col gap-1`) - a sibling of the whole
  // sub-grid row instead.
  expect(localeSelect.closest("div")).not.toContainElement(hint);
  expect(hint).toHaveClass("[@container(min-width:36rem)]:col-span-2");
  expect(localeSelect).toHaveAttribute("aria-describedby", hint.id);
});
