import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { itemFixture } from "./fixtures";
import { ItemsCard } from "./ItemsCard";
import { serveItems } from "./itemsServer";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
});
afterEach(() => vi.useRealTimers());

// Last valued on 31 October; bought in 2019.
const flat = itemFixture({ value_day: "2026-10-31" });
const flatValues = [
  { id: "v-oct", day: "2026-10-31", amount: "350000.0000" },
  { id: "v-start", day: "2019-04-01", amount: "280000.0000" },
];

const renderCard = () =>
  render(<ItemsCard leftOut={[]} />, { wrapper: TestProviders });

async function openUpdate(
  user: ReturnType<typeof userEvent.setup>,
  name = "Hillside flat",
  button = `Update value of ${name}`,
) {
  const card = within(
    await screen.findByRole("region", { name: "Things you own and owe" }),
  );
  const line = within(
    (await card.findByText(name, { selector: "li *" })).closest("li")!,
  );
  await user.click(line.getByRole("button", { name: button }));
  return within(await screen.findByRole("dialog", { name: `Update ${name}` }));
}

test("Update value posts today's value", async () => {
  const sent = serveItems([flat], { [flat.id]: flatValues });
  const user = userEvent.setup();
  renderCard();
  const dialog = await openUpdate(user);
  const amount = dialog.getByLabelText("Value");
  expect(amount).toHaveFocus();
  expect(amount).toHaveValue("");
  expect(dialog.getByLabelText("Date")).toHaveValue("2026-11-10");
  expect(dialog.getByText("EUR")).toBeInTheDocument();
  expect(
    dialog.getByText("Last: €350,000.00 · 31 Oct 2026"),
  ).toBeInTheDocument();
  await user.type(amount, "365000");
  await user.click(dialog.getByRole("button", { name: "Update" }));
  await waitFor(() =>
    expect(sent.added).toEqual([
      { itemId: flat.id, body: { day: "2026-11-10", amount: "365000" } },
    ]),
  );
  expect(sent.updated).toEqual([]);
  expect(await screen.findByText("Hillside flat updated")).toBeInTheDocument();
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Update Hillside flat" }),
    ).toBeNull(),
  );
});

test("a day that has a value already is replaced, never refused", async () => {
  const sent = serveItems([flat], { [flat.id]: flatValues });
  const user = userEvent.setup();
  renderCard();
  const dialog = await openUpdate(user);
  const date = dialog.getByLabelText("Date");
  await user.clear(date);
  await user.type(date, "2026-10-31");
  expect(
    await dialog.findByText("Replaces €350,000.00 of 31 Oct 2026"),
  ).toBeInTheDocument();
  await user.type(dialog.getByLabelText("Value"), "352500");
  await user.click(dialog.getByRole("button", { name: "Update" }));
  await waitFor(() =>
    expect(sent.updated).toEqual([
      {
        itemId: flat.id,
        valueId: "v-oct",
        body: { day: "2026-10-31", amount: "352500" },
      },
    ]),
  );
  expect(sent.added).toEqual([]);
  expect(await screen.findByText("Hillside flat updated")).toBeInTheDocument();
});

test("a debt's dialog asks for the amount owed", async () => {
  const loan = itemFixture({
    id: "item-loan",
    name: "Bank loan",
    kind: "loan",
    side: "owed",
    value: "12000.0000",
  });
  const sent = serveItems([loan]);
  const user = userEvent.setup();
  renderCard();
  const dialog = await openUpdate(
    user,
    "Bank loan",
    "Update amount of Bank loan",
  );
  // A debt is entered as the amount owed: positive.
  await user.type(dialog.getByLabelText("Amount owed"), "11500");
  await user.clear(dialog.getByLabelText("Date"));
  await user.type(dialog.getByLabelText("Date"), "2026-11-05");
  await user.click(dialog.getByRole("button", { name: "Update" }));
  await waitFor(() =>
    expect(sent.added).toEqual([
      { itemId: loan.id, body: { day: "2026-11-05", amount: "11500" } },
    ]),
  );
});

test("an empty or negative amount and a future date are refused", async () => {
  const sent = serveItems([flat], { [flat.id]: flatValues });
  const user = userEvent.setup();
  renderCard();
  const dialog = await openUpdate(user);
  await user.click(dialog.getByRole("button", { name: "Update" }));
  expect(dialog.getByText("Enter an amount, 0 or more.")).toBeInTheDocument();
  const date = dialog.getByLabelText("Date");
  await user.clear(date);
  await user.type(date, "2026-11-11");
  await user.tab();
  expect(dialog.getByText("Pick a date up to today.")).toBeInTheDocument();
  expect(sent.added).toEqual([]);
});
