import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, server } from "@/test/server";
import { itemFixture } from "./fixtures";
import { ItemsCard } from "./ItemsCard";
import { serveItems } from "./itemsServer";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
});
afterEach(() => vi.useRealTimers());

const renderCard = () =>
  render(<ItemsCard leftOut={[]} />, { wrapper: TestProviders });

const card = async () =>
  within(await screen.findByRole("region", { name: "Assets and debts" }));

async function openAdd(user: ReturnType<typeof userEvent.setup>) {
  const c = await card();
  await user.click(await c.findByRole("button", { name: "Add" }));
  return within(
    await screen.findByRole("dialog", { name: "Add asset or debt" }),
  );
}

const lineOf = async (name: string) => {
  const c = await card();
  return within(
    (await c.findByText(name, { selector: "li *" })).closest("li")!,
  );
};

test("add a property: it is listed with its value", async () => {
  const sent = serveItems([]);
  const user = userEvent.setup();
  renderCard();
  const dialog = await openAdd(user);
  // Name takes focus first.
  expect(dialog.getByLabelText("Name")).toHaveFocus();
  expect(dialog.getByRole("radio", { name: "Asset" })).toBeChecked();
  expect(dialog.getByRole("radio", { name: "Property" })).toBeChecked();
  await user.type(dialog.getByLabelText("Name"), "Hillside flat");
  expect(dialog.getByLabelText("Owned since")).toHaveValue("2026-11-10");
  await user.type(dialog.getByLabelText("Value"), "350000");
  expect(dialog.getByText("On the date above.")).toBeInTheDocument();
  await user.click(dialog.getByRole("button", { name: "Add" }));
  await waitFor(() =>
    expect(sent.items).toEqual([
      {
        name: "Hillside flat",
        kind: "property",
        currency: "EUR",
        liquid: false,
        value: "350000",
        since: "2026-11-10",
      },
    ]),
  );
  expect(await screen.findByText("Hillside flat added")).toBeInTheDocument();
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Add asset or debt" }),
    ).toBeNull(),
  );
  expect(
    (await lineOf("Hillside flat")).getByText("€350,000.00"),
  ).toBeInTheDocument();
});

test("add a loan: no liquid switch, and the line shows the amount owed negative", async () => {
  const sent = serveItems([]);
  const user = userEvent.setup();
  renderCard();
  const dialog = await openAdd(user);
  expect(
    dialog.getByRole("switch", { name: "Counts as liquid" }),
  ).toBeInTheDocument();
  await user.click(dialog.getByRole("radio", { name: "Debt" }));
  expect(dialog.queryByRole("switch")).toBeNull();
  expect(
    within(dialog.getByRole("radiogroup", { name: "Kind" }))
      .getAllByRole("radio")
      .map((r) => r.textContent),
  ).toEqual(["Mortgage", "Loan", "Other"]);
  expect(dialog.getByRole("radio", { name: "Mortgage" })).toBeChecked();
  await user.click(dialog.getByRole("radio", { name: "Loan" }));
  await user.type(dialog.getByLabelText("Name"), "Bank loan");
  expect(dialog.getByLabelText("Owed since")).toBeInTheDocument();
  await user.type(dialog.getByLabelText("Amount owed"), "12000,50");
  await user.click(dialog.getByRole("button", { name: "Add" }));
  await waitFor(() =>
    expect(sent.items[0]).toMatchObject({
      kind: "loan",
      liquid: false,
      value: "12000.50",
    }),
  );
  expect(
    (await lineOf("Bank loan")).getByText("−€12,000.50"),
  ).toBeInTheDocument();
});

test("switching back to Asset starts again at its first kind, liquid off", async () => {
  serveItems([]);
  const user = userEvent.setup();
  renderCard();
  const dialog = await openAdd(user);
  await user.click(dialog.getByRole("radio", { name: "Vehicle" }));
  await user.click(dialog.getByRole("switch", { name: "Counts as liquid" }));
  await user.click(dialog.getByRole("radio", { name: "Debt" }));
  await user.click(dialog.getByRole("radio", { name: "Asset" }));
  expect(dialog.getByRole("radio", { name: "Property" })).toBeChecked();
  expect(
    dialog.getByRole("switch", { name: "Counts as liquid" }),
  ).not.toBeChecked();
});

test("arrow keys move along the type's options and choose", async () => {
  serveItems([]);
  const user = userEvent.setup();
  renderCard();
  const dialog = await openAdd(user);
  dialog.getByRole("radio", { name: "Asset" }).focus();
  await user.keyboard("{ArrowRight}");
  expect(dialog.getByRole("radio", { name: "Debt" })).toBeChecked();
  expect(dialog.getByRole("radio", { name: "Debt" })).toHaveFocus();
});

test("errors show on submit and on leaving a field, never while typing", async () => {
  const sent = serveItems([]);
  const user = userEvent.setup();
  renderCard();
  const dialog = await openAdd(user);
  await user.click(dialog.getByRole("button", { name: "Add" }));
  expect(dialog.getByText("Give it a name.")).toBeInTheDocument();
  expect(dialog.getByText("Enter an amount, 0 or more.")).toBeInTheDocument();
  expect(sent.items).toEqual([]);

  await user.type(dialog.getByLabelText("Name"), "Hillside flat");
  expect(dialog.queryByText("Give it a name.")).toBeNull();

  const value = dialog.getByLabelText("Value");
  await user.type(value, "-5");
  // Still typing: the error stays cleared until the field is left.
  expect(dialog.queryByText("Enter an amount, 0 or more.")).toBeNull();
  await user.tab();
  expect(dialog.getByText("Enter an amount, 0 or more.")).toBeInTheDocument();

  const since = dialog.getByLabelText("Owned since");
  await user.clear(since);
  await user.type(since, "2026-12-01");
  await user.tab();
  expect(dialog.getByText("Pick a date up to today.")).toBeInTheDocument();
  expect(since).toHaveAttribute("max", "2026-11-10");
});

test("the currency starts at the household's base currency, listed first", async () => {
  server.use(
    http.get("/api/v1/household", () =>
      HttpResponse.json({
        id: "h",
        name: "Maple Street",
        base_currency: "GBP",
        locale: "en-GB",
        number_format: "auto",
        setup_completed: true,
        setup_progress: {},
      }),
    ),
  );
  const sent = serveItems([]);
  const user = userEvent.setup();
  renderCard();
  const dialog = await openAdd(user);
  const currency = dialog.getByLabelText("Currency");
  await waitFor(() => expect(currency).toHaveValue("GBP"));
  expect(within(currency).getAllByRole("option")[0]).toHaveValue("GBP");
  await user.selectOptions(currency, "USD");
  await user.type(dialog.getByLabelText("Name"), "Blue hatchback");
  await user.click(dialog.getByRole("radio", { name: "Vehicle" }));
  await user.click(dialog.getByRole("switch", { name: "Counts as liquid" }));
  await user.type(dialog.getByLabelText("Value"), "8500");
  await user.click(dialog.getByRole("button", { name: "Add" }));
  await waitFor(() =>
    expect(sent.items[0]).toMatchObject({
      kind: "vehicle",
      currency: "USD",
      liquid: true,
    }),
  );
});

test("Edit offers only the same side's kinds and no currency, date or value", async () => {
  const sent = serveItems([
    itemFixture({
      id: "item-loan",
      name: "Bank loan",
      kind: "loan",
      side: "owed",
      value: "12000.0000",
    }),
  ]);
  const user = userEvent.setup();
  renderCard();
  await user.click(
    (await lineOf("Bank loan")).getByRole("button", {
      name: "More for Bank loan",
    }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Edit" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Edit Bank loan" }),
  );
  expect(dialog.getAllByRole("radio").map((r) => r.textContent)).toEqual([
    "Mortgage",
    "Loan",
    "Other",
  ]);
  expect(dialog.getByRole("radio", { name: "Loan" })).toBeChecked();
  expect(dialog.queryByLabelText("Currency")).toBeNull();
  expect(dialog.queryByLabelText("Amount owed")).toBeNull();
  expect(dialog.queryByLabelText("Owed since")).toBeNull();
  expect(dialog.queryByRole("radiogroup", { name: "Type" })).toBeNull();
  expect(dialog.queryByRole("switch")).toBeNull();
  // Nothing changed yet: nothing to save.
  const save = dialog.getByRole("button", { name: "Save" });
  expect(save).toBeDisabled();
  await user.click(dialog.getByRole("radio", { name: "Mortgage" }));
  expect(save).toBeEnabled();
  await user.click(save);
  await waitFor(() =>
    expect(sent.patches).toEqual([
      { id: "item-loan", body: { kind: "mortgage" } },
    ]),
  );
  expect(await screen.findByText("Bank loan updated")).toBeInTheDocument();
});

test("Edit of a thing owned can rename it and make it liquid", async () => {
  const sent = serveItems([itemFixture()]);
  const user = userEvent.setup();
  renderCard();
  await user.click(
    (await lineOf("Hillside flat")).getByRole("button", {
      name: "More for Hillside flat",
    }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Edit" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Edit Hillside flat" }),
  );
  expect(dialog.getAllByRole("radio").map((r) => r.textContent)).toEqual([
    "Property",
    "Vehicle",
    "Other",
  ]);
  const name = dialog.getByLabelText("Name");
  expect(name).toHaveFocus();
  await user.clear(name);
  await user.type(name, "Hillside cottage");
  await user.click(dialog.getByRole("switch", { name: "Counts as liquid" }));
  await user.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(sent.patches).toEqual([
      {
        id: "item-flat",
        body: { name: "Hillside cottage", liquid: true },
      },
    ]),
  );
  expect(
    await (await card()).findByText("Hillside cottage"),
  ).toBeInTheDocument();
});

test("an emptied name in Edit is refused on save", async () => {
  const sent = serveItems([itemFixture()]);
  const user = userEvent.setup();
  renderCard();
  await user.click(
    (await lineOf("Hillside flat")).getByRole("button", {
      name: "More for Hillside flat",
    }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Edit" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Edit Hillside flat" }),
  );
  await user.clear(dialog.getByLabelText("Name"));
  await user.click(dialog.getByRole("button", { name: "Save" }));
  expect(dialog.getByText("Give it a name.")).toBeInTheDocument();
  expect(sent.patches).toEqual([]);
});
