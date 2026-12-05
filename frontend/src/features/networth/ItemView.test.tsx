import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { setHideAmounts } from "@/shared/privacy";
import { TestProviders } from "@/test/providers";
import { delay } from "msw";
import { http, HttpResponse, problem, server } from "@/test/server";
import type { LeftOut, Value } from "./api";
import { itemFixture } from "./fixtures";
import { ItemsCard } from "./ItemsCard";
import { serveItems } from "./itemsServer";

// Invented items and values only.

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  setHideAmounts(false);
});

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
const carValues: Value[] = [
  { id: "c1", day: "2021-02-01", amount: "11000.0000" },
  { id: "c2", day: "2023-03-15", amount: "9800.0000" },
  { id: "c3", day: "2025-06-30", amount: "8500.0000" },
];

function renderCard({
  leftOut = [],
  queryClient,
}: { leftOut?: LeftOut[]; queryClient?: QueryClient } = {}) {
  const user = userEvent.setup();
  render(
    <TestProviders queryClient={queryClient}>
      <ItemsCard leftOut={leftOut} />
    </TestProviders>,
  );
  return user;
}

const card = async () =>
  within(await screen.findByRole("region", { name: "Assets and debts" }));

/** The line (`<li>`) of the item named `name`. */
const lineOf = async (name: string) => {
  const c = await card();
  return (await c.findByText(name, { selector: "li *" })).closest("li")!;
};

/** The definition a `<dt>` with this text names, in the dialog. */
const fact = (dialog: HTMLElement, label: string) => {
  const term = within(dialog)
    .getAllByRole("term")
    .find((dt) => dt.textContent === label);
  return term?.nextElementSibling as HTMLElement | undefined;
};

/** The Values section's lines, each as its shown text. */
const valueLines = (dialog: HTMLElement) =>
  within(within(dialog).getByRole("list", { name: "Values" }))
    .getAllByRole("listitem")
    .map((li) => li.textContent);

describe("an item's view", () => {
  test("a click on the line's name, kind, day or value opens its view; Update value, ⋯ and their cell don't", async () => {
    serveItems([flat]);
    const user = renderCard();
    const line = await lineOf("Hillside flat");

    await user.click(
      within(line).getByRole("button", {
        name: "Update value of Hillside flat",
      }),
    );
    const update = await screen.findByRole("dialog", {
      name: "Update Hillside flat",
    });
    await user.click(within(update).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await user.click(
      within(line).getByRole("button", { name: "More for Hillside flat" }),
    );
    expect(screen.getByRole("menu")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    // A near miss beside the buttons is the buttons' cell's: nothing opens.
    await user.click(line.querySelector("[data-row-control]")!);
    expect(screen.queryByRole("dialog")).toBeNull();

    // The kind, the day and the value open it, as the name does.
    await user.click(within(line).getByText("€350,000.00"));
    const dialog = await screen.findByRole("dialog", { name: "Hillside flat" });
    expect(
      within(dialog).getByRole("button", { name: "Edit Hillside flat" }),
    ).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(within(line).getAllByText("Property")[0]!);
    expect(
      await screen.findByRole("dialog", { name: "Hillside flat" }),
    ).toBeInTheDocument();
  });

  test("the not-counted tip only explains itself", async () => {
    serveItems([{ ...car, currency: "THB" }]);
    const user = renderCard({
      leftOut: [{ name: "Blue hatchback", currency: "THB" }],
    });
    const line = await lineOf("Blue hatchback");
    await user.click(within(line).getByRole("button", { name: "Not counted" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("the item's name is its one button: it says it opens a dialog, and focus comes back to it", async () => {
    serveItems([flat]);
    const user = renderCard();
    const line = await lineOf("Hillside flat");
    const name = within(line).getByRole("button", { name: "Hillside flat" });
    expect(name).toHaveAttribute("aria-haspopup", "dialog");
    name.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "Hillside flat" });
    // jsdom's <dialog> fires no cancel on Escape: the browser's event, sent by hand.
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await waitFor(() => expect(name).toHaveFocus());
  });

  test("an asset's view: its kind and side, Liquid, its value, the facts and its values newest first", async () => {
    serveItems([car], { [car.id]: carValues });
    const user = renderCard();
    await user.click(
      within(await lineOf("Blue hatchback")).getByRole("button", {
        name: "Blue hatchback",
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Blue hatchback",
    });
    expect(within(dialog).getByText("Vehicle · Asset")).toBeInTheDocument();
    expect(within(dialog).getByText("Liquid")).toBeInTheDocument();
    // The lead, then the newest of its values.
    expect(await within(dialog).findAllByText("€8,500.00")).toHaveLength(2);
    expect(fact(dialog, "Last valued")).toHaveTextContent("30 June 2025");
    expect(fact(dialog, "Tracked since")).toHaveTextContent("1 February 2021");
    expect(fact(dialog, "Currency")).toHaveTextContent("EUR");
    expect(fact(dialog, "Counts as liquid")).toHaveTextContent("Yes");
    expect(
      within(dialog).getByRole("heading", { name: "Values" }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(valueLines(dialog)).toEqual([
        "30 Jun 2025€8,500.00",
        "15 Mar 2023€9,800.00",
        "1 Feb 2021Start€11,000.00",
      ]),
    );
    // Read-only: values are corrected in ⋯ Value history, not here.
    expect(
      within(dialog).queryByRole("button", { name: /value of/ }),
    ).toBeNull();
    expect(
      within(dialog)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label") ?? b.textContent),
    ).toEqual(["Edit Blue hatchback", "Close"]);
  });

  test("a debt's view shows its amount negative, and says nothing of counting as liquid", async () => {
    serveItems([loan]);
    const user = renderCard();
    await user.click(
      within(await lineOf("Bank loan")).getByRole("button", {
        name: "Bank loan",
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Bank loan" });
    expect(within(dialog).getByText("Loan · Debt")).toBeInTheDocument();
    expect(within(dialog).getByText("−€12,000.00")).toBeInTheDocument();
    expect(fact(dialog, "Counts as liquid")).toBeUndefined();
    expect(fact(dialog, "Last valued")).toHaveTextContent("1 November 2026");
    // Its history, as Value history lists it: the amount owed.
    await waitFor(() =>
      expect(valueLines(dialog)).toEqual(["1 Nov 2026Start€12,000.00"]),
    );
  });

  test("an item left out of the figures says so beside its value", async () => {
    serveItems([{ ...car, currency: "THB" }]);
    const user = renderCard({
      leftOut: [{ name: "Blue hatchback", currency: "THB" }],
    });
    await user.click(
      within(await lineOf("Blue hatchback")).getByRole("button", {
        name: "Blue hatchback",
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Blue hatchback",
    });
    expect(
      within(dialog).getByRole("button", { name: "Not counted" }),
    ).toBeInTheDocument();
  });

  test("while the values load, three placeholder lines hold their place", async () => {
    serveItems([flat]);
    server.use(
      http.get("/api/v1/networth/items/:id/values", async () => {
        await delay("infinite");
        return HttpResponse.json([]);
      }),
    );
    const user = renderCard();
    await user.click(
      within(await lineOf("Hillside flat")).getByRole("button", {
        name: "Hillside flat",
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Hillside flat" });
    const busy = dialog.querySelector("[aria-busy='true']")!;
    expect(busy).not.toBeNull();
    expect(busy.children).toHaveLength(3);
    // The facts are there already.
    expect(fact(dialog, "Currency")).toHaveTextContent("EUR");
  });

  test("values that failed to load say so and can be asked for again", async () => {
    serveItems([flat]);
    let fail = true;
    server.use(
      http.get("/api/v1/networth/items/:id/values", () =>
        fail
          ? problem(500, "error", "The database is resting")
          : HttpResponse.json([
              { id: "v1", day: "2026-11-10", amount: "350000.0000" },
            ]),
      ),
    );
    const user = renderCard();
    await user.click(
      within(await lineOf("Hillside flat")).getByRole("button", {
        name: "Hillside flat",
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Hillside flat" });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Couldn't load the values. The database is resting",
    );
    fail = false;
    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(valueLines(dialog)).toEqual(["10 Nov 2026Start€350,000.00"]),
    );
  });

  test("past six values the list scrolls in its own box, which a keyboard can reach", async () => {
    const many: Value[] = Array.from({ length: 8 }, (_, i) => ({
      id: `m${i}`,
      day: `2026-0${i + 1}-01`,
      amount: `${300000 + i * 1000}.0000`,
    }));
    serveItems([flat], { [flat.id]: many });
    const user = renderCard();
    await user.click(
      within(await lineOf("Hillside flat")).getByRole("button", {
        name: "Hillside flat",
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Hillside flat" });
    await waitFor(() => expect(valueLines(dialog)).toHaveLength(8));
    const list = within(dialog).getByRole("list", { name: "Values" });
    expect(list.className).toMatch(/overflow-y-auto/);
    expect(list.className).toMatch(/max-h-/);
    expect(list).toHaveAttribute("tabindex", "0");
  });

  test("Hide amounts hides the value and every dated value", async () => {
    setHideAmounts(true);
    serveItems([car], { [car.id]: carValues });
    const user = renderCard();
    await user.click(
      within(await lineOf("Blue hatchback")).getByRole("button", {
        name: "Blue hatchback",
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Blue hatchback",
    });
    await waitFor(() => expect(valueLines(dialog)).toHaveLength(3));
    // The lead and the three values: each heard as "hidden".
    expect(within(dialog).getAllByText("hidden")).toHaveLength(4);
  });

  test("its pencil edits the item in place; Save shows the saved item, with focus on the pencil", async () => {
    const sent = serveItems([flat]);
    const user = renderCard();
    const c = await card();
    await user.click(
      within(await lineOf("Hillside flat")).getByRole("button", {
        name: "Hillside flat",
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Hillside flat" });
    await user.click(
      within(dialog).getByRole("button", { name: "Edit Hillside flat" }),
    );
    expect(
      within(dialog).getByRole("heading", { name: "Edit Hillside flat" }),
    ).toBeInTheDocument();
    // One dialog: the editor is in the view's place.
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    const save = within(dialog).getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    const name = within(dialog).getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Seaside flat");
    await user.click(save);
    await waitFor(() =>
      expect(sent.patches).toEqual([
        { id: "item-flat", body: { name: "Seaside flat" } },
      ]),
    );
    expect(
      await within(dialog).findByRole("heading", { name: "Seaside flat" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Edit Seaside flat" }),
    ).toHaveFocus();
    // The list read it again; closing gives focus back to the line's name.
    await c.findByRole("button", { name: "Seaside flat" });
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(c.getByRole("button", { name: "Seaside flat" })).toHaveFocus(),
    );
  });

  test("Cancel in the editor goes back to the view, unchanged, with focus on the pencil", async () => {
    const sent = serveItems([flat]);
    const user = renderCard();
    await user.click(
      within(await lineOf("Hillside flat")).getByRole("button", {
        name: "Hillside flat",
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Hillside flat" });
    await user.click(
      within(dialog).getByRole("button", { name: "Edit Hillside flat" }),
    );
    await user.type(within(dialog).getByLabelText("Name"), " B");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(
      within(dialog).getByRole("heading", { name: "Hillside flat" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Edit Hillside flat" }),
    ).toHaveFocus();
    expect(sent.patches).toEqual([]);
  });

  test("an item gone from the list while its view was open gives focus to the card's heading", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    let listed = [flat, loan];
    serveItems(listed);
    server.use(
      http.get("/api/v1/networth/items", () => HttpResponse.json(listed)),
    );
    server.use(
      http.get("/api/v1/networth/items", () => HttpResponse.json(listed)),
    );
    const user = renderCard({ queryClient });
    const c = await card();
    await user.click(
      within(await lineOf("Bank loan")).getByRole("button", {
        name: "Bank loan",
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Bank loan" });
    // Another tab deleted it: the view keeps its last copy.
    listed = [flat];
    await queryClient.invalidateQueries();
    await waitFor(() =>
      expect(c.queryByText("Bank loan", { selector: "li *" })).toBeNull(),
    );
    expect(
      within(dialog).getByRole("heading", { name: "Bank loan" }),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(
        c.getByRole("heading", { name: "Assets and debts" }),
      ).toHaveFocus(),
    );
  });
});
