import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { http, problem, server } from "@/test/server";
import type { Item, Value } from "./api";
import { itemFixture } from "./fixtures";
import { ItemsCard } from "./ItemsCard";
import { serveItems } from "./itemsServer";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
});
afterEach(() => vi.useRealTimers());

const loan = itemFixture({
  id: "item-loan",
  name: "Bank loan",
  kind: "loan",
  side: "owed",
  value: "11000.0000",
  value_day: "2026-10-31",
  since: "2024-01-15",
});
// Sent oldest first: the dialog lists them newest first whatever the order.
const loanValues: Value[] = [
  { id: "v-start", day: "2024-01-15", amount: "15000.0000" },
  { id: "v-sep", day: "2026-09-30", amount: "11500.0000" },
  { id: "v-oct", day: "2026-10-31", amount: "11000.0000" },
];

const renderCard = () =>
  render(<ItemsCard leftOut={[]} />, { wrapper: TestProviders });

async function openHistory(
  user: ReturnType<typeof userEvent.setup>,
  item: Item = loan,
) {
  const card = within(
    await screen.findByRole("region", { name: "Things you own and owe" }),
  );
  const line = within(
    (await card.findByText(item.name, { selector: "li *" })).closest("li")!,
  );
  await user.click(line.getByRole("button", { name: `More for ${item.name}` }));
  await user.click(screen.getByRole("menuitem", { name: "History of values" }));
  return within(
    await screen.findByRole("dialog", { name: `${item.name}: values` }),
  );
}

const rowsOf = async (dialog: ReturnType<typeof within>) => {
  const list = await dialog.findByRole("list");
  return within(list).getAllByRole("listitem");
};

test("values are listed newest first, positive, the oldest marked Start", async () => {
  serveItems([loan], { [loan.id]: loanValues });
  const user = userEvent.setup();
  renderCard();
  const dialog = await openHistory(user);
  expect(dialog.getByText("Amount owed")).toBeInTheDocument();
  const rows = await rowsOf(dialog);
  expect(rows.map((r) => r.querySelector("[data-day]")!.textContent)).toEqual([
    "31 Oct 2026",
    "30 Sept 2026",
    "15 Jan 2024",
  ]);
  expect(within(rows[0]!).getByText("€11,000.00")).toBeInTheDocument();
  expect(within(rows[2]!).getByText("Start")).toBeInTheDocument();
  expect(within(rows[0]!).queryByText("Start")).toBeNull();
  expect(
    within(rows[0]!).getByRole("button", {
      name: "Edit value of 31 Oct 2026",
    }),
  ).toBeInTheDocument();
  expect(
    within(rows[0]!).getByRole("button", {
      name: "Delete value of 31 Oct 2026",
    }),
  ).toBeInTheDocument();
  // The footer's Close (the title bar has the dialog's own ✕, also "Close").
  await user.click(dialog.getAllByRole("button", { name: "Close" }).at(-1)!);
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Bank loan: values" }),
    ).toBeNull(),
  );
});

test("the only value can't be deleted", async () => {
  serveItems([loan], {
    [loan.id]: [{ id: "v-oct", day: "2026-10-31", amount: "11000.0000" }],
  });
  const user = userEvent.setup();
  renderCard();
  const dialog = await openHistory(user);
  const [row] = await rowsOf(dialog);
  expect(
    within(row!).queryByRole("button", { name: /Delete value/ }),
  ).toBeNull();
  expect(
    within(row!).getByRole("button", { name: "Edit value of 31 Oct 2026" }),
  ).toBeInTheDocument();
});

test("a value is edited in place", async () => {
  const sent = serveItems([loan], { [loan.id]: loanValues });
  const user = userEvent.setup();
  renderCard();
  const dialog = await openHistory(user);
  const [row] = await rowsOf(dialog);
  await user.click(
    within(row!).getByRole("button", { name: "Edit value of 31 Oct 2026" }),
  );
  const amount = within(row!).getByLabelText("Amount owed");
  expect(amount).toHaveValue("11000.00");
  await user.clear(amount);
  await user.type(amount, "10900");
  await user.click(within(row!).getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(sent.updated).toEqual([
      {
        itemId: loan.id,
        valueId: "v-oct",
        body: { day: "2026-10-31", amount: "10900" },
      },
    ]),
  );
  expect(await dialog.findByText("€10,900.00")).toBeInTheDocument();
});

test("Esc leaves an edit without saving, and keeps the dialog open", async () => {
  const sent = serveItems([loan], { [loan.id]: loanValues });
  const user = userEvent.setup();
  renderCard();
  const dialog = await openHistory(user);
  const [row] = await rowsOf(dialog);
  await user.click(
    within(row!).getByRole("button", { name: "Edit value of 31 Oct 2026" }),
  );
  await user.type(within(row!).getByLabelText("Amount owed"), "5");
  await user.keyboard("{Escape}");
  expect(within(row!).queryByLabelText("Amount owed")).toBeNull();
  expect(
    screen.getByRole("dialog", { name: "Bank loan: values" }),
  ).toBeInTheDocument();
  expect(sent.updated).toEqual([]);
});

test("moving a value onto a day that has one says so under the date", async () => {
  const sent = serveItems([loan], { [loan.id]: loanValues });
  const user = userEvent.setup();
  renderCard();
  const dialog = await openHistory(user);
  const [row] = await rowsOf(dialog);
  await user.click(
    within(row!).getByRole("button", { name: "Edit value of 31 Oct 2026" }),
  );
  const date = within(row!).getByLabelText("Date");
  await user.clear(date);
  await user.type(date, "2026-09-30");
  await user.tab();
  expect(
    within(row!).getByText("30 Sept 2026 already has a value."),
  ).toBeInTheDocument();
  await user.click(within(row!).getByRole("button", { name: "Save" }));
  expect(sent.updated).toEqual([]);
});

test("a 409 from the server shows under the date field", async () => {
  serveItems([loan], { [loan.id]: loanValues });
  // Another tab took the day in between.
  server.use(
    http.patch("/api/v1/networth/items/:id/values/:valueId", () =>
      problem(409, "conflict", "There's already a value on that day"),
    ),
  );
  const user = userEvent.setup();
  renderCard();
  const dialog = await openHistory(user);
  const [row] = await rowsOf(dialog);
  await user.click(
    within(row!).getByRole("button", { name: "Edit value of 31 Oct 2026" }),
  );
  const date = within(row!).getByLabelText("Date");
  await user.clear(date);
  await user.type(date, "2026-10-30");
  await user.click(within(row!).getByRole("button", { name: "Save" }));
  const error = await within(row!).findByText(
    "30 Oct 2026 already has a value.",
  );
  expect(date).toHaveAttribute("aria-describedby", error.closest("p")!.id);
});

test("a value is deleted in place, after asking", async () => {
  const sent = serveItems([loan], { [loan.id]: loanValues });
  const user = userEvent.setup();
  renderCard();
  const dialog = await openHistory(user);
  const rows = await rowsOf(dialog);
  await user.click(
    within(rows[1]!).getByRole("button", {
      name: "Delete value of 30 Sept 2026",
    }),
  );
  expect(within(rows[1]!).getByText("Delete this value?")).toBeInTheDocument();
  await user.click(within(rows[1]!).getByRole("button", { name: "Delete" }));
  await waitFor(() =>
    expect(sent.deleted).toEqual([{ itemId: loan.id, valueId: "v-sep" }]),
  );
  await waitFor(async () => expect(await rowsOf(dialog)).toHaveLength(2));
});

test("a refused delete shows the API's message", async () => {
  serveItems([loan], { [loan.id]: loanValues });
  // The other values went in another tab: this is the only one left.
  server.use(
    http.delete("/api/v1/networth/items/:id/values/:valueId", () =>
      problem(409, "conflict", "An item keeps at least one value"),
    ),
  );
  const user = userEvent.setup();
  renderCard();
  const dialog = await openHistory(user);
  const rows = await rowsOf(dialog);
  await user.click(
    within(rows[0]!).getByRole("button", {
      name: "Delete value of 31 Oct 2026",
    }),
  );
  await user.click(within(rows[0]!).getByRole("button", { name: "Delete" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent(
    "An item keeps at least one value",
  );
});
