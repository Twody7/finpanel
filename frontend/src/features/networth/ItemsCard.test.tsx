import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, problem, server } from "@/test/server";
import type { LeftOut } from "./api";
import { itemFixture } from "./fixtures";
import { ItemsCard } from "./ItemsCard";
import { serveItems } from "./itemsServer";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
});
afterEach(() => vi.useRealTimers());

const flat = itemFixture();
const car = itemFixture({
  id: "item-car",
  name: "Blue hatchback",
  kind: "vehicle",
  liquid: true,
  value: "8500.0000",
  value_day: "2025-06-30",
  since: "2021-02-01",
});
const loan = itemFixture({
  id: "item-loan",
  name: "Bank loan",
  kind: "loan",
  side: "owed",
  value: "12000.0000",
  value_day: "2026-11-01",
  since: "2024-01-15",
});
const mortgage = itemFixture({
  id: "item-mortgage",
  name: "Hillside mortgage",
  kind: "mortgage",
  side: "owed",
  value: "180000.0000",
  value_day: "2026-10-31",
  since: "2019-04-01",
});

const renderCard = (leftOut: LeftOut[] = []) =>
  render(<ItemsCard leftOut={leftOut} />, { wrapper: TestProviders });

const card = async () =>
  within(await screen.findByRole("region", { name: "Things you own and owe" }));

/** The line of the item named `name`. */
const lineOf = async (name: string) => {
  const c = await card();
  return within(
    (await c.findByText(name, { selector: "li *" })).closest("li")!,
  );
};

/** The names of the lines under a group's heading, in order. */
const namesUnder = async (group: string) => {
  const c = await card();
  const heading = await c.findByRole("heading", { name: group, level: 3 });
  const list = heading.closest("[data-group]")!.querySelector("ul")!;
  return [...list.querySelectorAll(":scope > li")].map(
    (li) => li.querySelector("[data-name]")!.textContent,
  );
};

test("things owned and debts are grouped, by kind then name", async () => {
  serveItems([loan, flat, mortgage, car]);
  renderCard();
  expect(await namesUnder("You own")).toEqual([
    "Hillside flat",
    "Blue hatchback",
  ]);
  expect(await namesUnder("You owe")).toEqual([
    "Hillside mortgage",
    "Bank loan",
  ]);
});

test("a thing owned shows its value unsigned, a debt shows it negative", async () => {
  serveItems([flat, loan]);
  renderCard();
  expect(
    (await lineOf("Hillside flat")).getByText("€350,000.00"),
  ).toBeInTheDocument();
  expect(
    (await lineOf("Bank loan")).getByText("−€12,000.00"),
  ).toBeInTheDocument();
});

test("a line says its kind and when it was updated, with the year when not this one", async () => {
  serveItems([flat, car]);
  renderCard();
  const flatLine = await lineOf("Hillside flat");
  expect(flatLine.getAllByText("Property · 10 Nov").length).toBeGreaterThan(0);
  const carLine = await lineOf("Blue hatchback");
  expect(carLine.getAllByText("Vehicle · 30 Jun 2025").length).toBeGreaterThan(
    0,
  );
  // A thing that counts as liquid says so.
  expect(carLine.getByText("Liquid")).toBeInTheDocument();
  expect(flatLine.queryByText("Liquid")).not.toBeInTheDocument();
});

test("each line has its update button named after it, and a menu", async () => {
  serveItems([flat, loan]);
  renderCard();
  const flatLine = await lineOf("Hillside flat");
  expect(
    flatLine.getByRole("button", { name: "Update value of Hillside flat" }),
  ).toHaveTextContent("Update value");
  expect(
    flatLine.getByRole("button", { name: "More for Hillside flat" }),
  ).toBeInTheDocument();
  const loanLine = await lineOf("Bank loan");
  expect(
    loanLine.getByRole("button", { name: "Update amount of Bank loan" }),
  ).toHaveTextContent("Update amount");
});

test("the menu offers Edit, History of values and Delete", async () => {
  serveItems([flat]);
  const user = userEvent.setup();
  renderCard();
  await user.click(
    (await lineOf("Hillside flat")).getByRole("button", {
      name: "More for Hillside flat",
    }),
  );
  expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual([
    "Edit",
    "History of values",
    "Delete",
  ]);
});

test("with nothing added, one line says what goes here and Add stays the only button", async () => {
  serveItems([]);
  renderCard();
  const c = await card();
  expect(await c.findByText("Nothing added yet")).toBeInTheDocument();
  expect(
    c.getByText("A home, a car, a loan: what no bank tracks."),
  ).toBeInTheDocument();
  expect(c.getAllByRole("button").map((b) => b.textContent)).toEqual(["Add"]);
});

test("a failed read says so and offers to try again, with Add still there", async () => {
  let fail = true;
  server.use(
    http.get("/api/v1/networth/items", () =>
      fail
        ? problem(500, "error", "The database is resting")
        : HttpResponse.json([flat]),
    ),
  );
  const user = userEvent.setup();
  renderCard();
  const c = await card();
  expect(await c.findByRole("alert")).toHaveTextContent(
    "Couldn't load them. The database is resting",
  );
  expect(c.getByRole("button", { name: "Add" })).toBeInTheDocument();
  fail = false;
  await user.click(c.getByRole("button", { name: "Try again" }));
  expect(await c.findByText("Hillside flat")).toBeInTheDocument();
});

test("an item in a currency with no exchange rate is marked as not counted", async () => {
  serveItems([flat, { ...car, currency: "THB" }]);
  renderCard([{ name: "Blue hatchback", currency: "THB" }]);
  const carLine = await lineOf("Blue hatchback");
  expect(
    carLine.getByRole("button", { name: "Not counted" }),
  ).toBeInTheDocument();
  const flatLine = await lineOf("Hillside flat");
  expect(
    flatLine.queryByRole("button", { name: "Not counted" }),
  ).not.toBeInTheDocument();
});

test("Delete asks first, saying every month loses it, then the item is gone", async () => {
  const sent = serveItems([flat, loan]);
  const user = userEvent.setup();
  renderCard();
  await user.click(
    (await lineOf("Bank loan")).getByRole("button", {
      name: "More for Bank loan",
    }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Delete" }));
  const dialog = await screen.findByRole("dialog", {
    name: "Delete Bank loan?",
  });
  expect(
    within(dialog).getByText(
      "It and its values leave every month, closed ones included.",
    ),
  ).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(sent.itemsDeleted).toEqual(["item-loan"]));
  expect(await screen.findByText("Bank loan deleted")).toBeInTheDocument();
  const c = await card();
  await waitFor(() =>
    expect(c.queryByText("Bank loan", { selector: "li *" })).toBeNull(),
  );
  // The group goes with its last line.
  expect(c.queryByRole("heading", { name: "You owe" })).toBeNull();
  // Focus lands on the card's heading: the line it came from is gone.
  await waitFor(() =>
    expect(
      c.getByRole("heading", { name: "Things you own and owe" }),
    ).toHaveFocus(),
  );
});

test("a refused delete says why inside the confirmation", async () => {
  serveItems([flat]);
  server.use(
    http.delete("/api/v1/networth/items/:id", () =>
      problem(404, "not_found", "Item not found"),
    ),
  );
  const user = userEvent.setup();
  renderCard();
  await user.click(
    (await lineOf("Hillside flat")).getByRole("button", {
      name: "More for Hillside flat",
    }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Delete" }));
  const dialog = await screen.findByRole("dialog", {
    name: "Delete Hillside flat?",
  });
  await user.click(within(dialog).getByRole("button", { name: "Delete" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Item not found",
  );
});
