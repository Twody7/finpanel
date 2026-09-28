import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { ManualAccountDialog } from "./ManualAccountDialog";

function household(overrides: Record<string, unknown> = {}) {
  server.use(
    http.get("/api/v1/household", () =>
      HttpResponse.json({
        id: "h",
        name: "My household",
        base_currency: "EUR",
        locale: "en-GB",
        number_format: "auto",
        setup_completed: true,
        setup_progress: {},
        ...overrides,
      }),
    ),
  );
}

test("opens with the household's base currency selected, and Add enables once the rest is filled", async () => {
  household();
  const user = userEvent.setup();
  render(<ManualAccountDialog open onClose={() => {}} />, {
    wrapper: TestProviders,
  });

  const currencyField = (await screen.findByLabelText(
    /^currency$/i,
  )) as HTMLSelectElement;
  // Seeded, not blank: a blank value with no matching option would look filled while state
  // stayed "", which is exactly the bug this replaces.
  expect(currencyField).toHaveValue("EUR");

  const add = screen.getByRole("button", { name: /^add account$/i });
  expect(add).toBeDisabled();

  await user.type(screen.getByLabelText(/^name$/i), "Cash jar");
  await user.type(screen.getByLabelText(/^opening balance$/i), "10.00");

  expect(add).toBeEnabled();
});

test('currency options read the code with its name, e.g. "EUR — Euro"', async () => {
  household();
  render(<ManualAccountDialog open onClose={() => {}} />, {
    wrapper: TestProviders,
  });

  const currencyField = await screen.findByLabelText(/^currency$/i);
  expect(
    within(currencyField).getByRole("option", { name: "EUR — Euro" }),
  ).toBeInTheDocument();
});

test("the base currency is hoisted first and not duplicated", async () => {
  // USD is already in the shared CURRENCIES list; as the household's base currency it must
  // lead the options, not appear a second time further down.
  household({ base_currency: "USD" });
  const user = userEvent.setup();
  render(<ManualAccountDialog open onClose={() => {}} />, {
    wrapper: TestProviders,
  });

  const currencyField = (await screen.findByLabelText(
    /^currency$/i,
  )) as HTMLSelectElement;
  await user.click(currencyField);
  const options = within(currencyField).getAllByRole("option");
  expect(options[0]).toHaveValue("USD");
  expect(
    options.filter((o) => (o as HTMLOptionElement).value === "USD"),
  ).toHaveLength(1);
  // Add is still disabled at this point (no name/amount yet) - the currency alone is never
  // what blocks submission now.
  expect(currencyField).toHaveValue("USD");
});

test("Cancel resets the currency to the base currency, never blank", async () => {
  household();
  const user = userEvent.setup();
  render(<ManualAccountDialog open onClose={() => {}} />, {
    wrapper: TestProviders,
  });

  const currencyField = (await screen.findByLabelText(
    /^currency$/i,
  )) as HTMLSelectElement;
  await user.selectOptions(currencyField, "USD");
  expect(currencyField).toHaveValue("USD");

  await user.click(screen.getByRole("button", { name: /^cancel$/i }));

  expect(currencyField).toHaveValue("EUR");
});
