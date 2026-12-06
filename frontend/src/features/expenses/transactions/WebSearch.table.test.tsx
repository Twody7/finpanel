import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { counts, page, summary, txn } from "../fixtures";
import { renderExpenses, searchSchema } from "../testing";

beforeEach(() => {
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page([
          txn({
            id: "t1",
            description: "Corner Bakery",
            search_text: "Corner Bakery",
          }),
          txn({ id: "t2", description: "Acme Gym" }),
        ]),
      ),
    ),
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ triage: 2, all: 2 })),
    ),
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json(summary({ booked: 2, unsorted: 2 })),
    ),
  );
});

const LINK = "Search Google for “Corner Bakery” (opens in a new tab)";

test("a row links its search out from its own column, before the description", async () => {
  renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  expect(
    within(grid).getByRole("columnheader", { name: "Web search" }),
  ).toBeInTheDocument();
  const link = await within(grid).findByRole("link", { name: LINK });
  expect(link).toHaveAttribute(
    "href",
    "https://www.google.com/search?q=Corner%20Bakery",
  );
  // Third cell, after select and date; the description is in the next one.
  const cells = within(link.closest("tr")!).getAllByRole("gridcell");
  expect(cells[2]).toContainElement(link);
  expect(cells[3]).toHaveTextContent("Corner Bakery");
  // Never hidden, whatever the column's width.
  expect(link.closest(".hidden")).toBeNull();
  // Only the row with text to search has one; the other keeps the empty cell, so every
  // description starts at the same place.
  expect(within(grid).getAllByRole("link", { name: /^Search/ })).toHaveLength(
    1,
  );
  const gym = within(grid).getByText("Acme Gym").closest("tr")!;
  expect(within(gym).getAllByRole("gridcell")[2]).toBeEmptyDOMElement();
});

test("the row menu has no search item", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  await within(grid).findByRole("link", { name: LINK });
  await user.click(
    within(grid).getByRole("button", {
      name: "More actions for Corner Bakery",
    }),
  );
  const items = screen.getAllByRole("menuitem");
  expect(items.map((i) => i.textContent)).toEqual(["Count in another month"]);
});

test("on the active row, Tab goes web search, category picker, then the menu", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  const link = await within(grid).findByRole("link", { name: LINK });
  const picker = within(grid).getByRole("combobox", {
    name: /Category for Corner Bakery/,
  });
  // The grid lands on the first row's picker; the search is one Shift+Tab back.
  await waitFor(() => expect(picker).toHaveFocus());
  expect(link).toHaveAttribute("tabindex", "0");
  await user.tab({ shift: true });
  expect(link).toHaveFocus();
  await user.tab();
  expect(picker).toHaveFocus();
  await user.tab();
  expect(
    within(grid).getByRole("button", {
      name: "More actions for Corner Bakery",
    }),
  ).toHaveFocus();
  // Tabbing through never opened the picker.
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
});

test("with a Brave key the row opens the results dialog; the menu has no search", async () => {
  server.use(
    searchSchema({ brave: true }),
    http.get("/api/v1/transactions/t1/web-search", () =>
      HttpResponse.json({ query: "Corner Bakery", results: [] }),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  await user.click(
    await within(grid).findByRole("button", {
      name: "Search the web for “Corner Bakery”",
    }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Web results for “Corner Bakery”",
  });
  // The footer's Close (the header has its own ✕).
  await user.click(
    within(dialog).getAllByRole("button", { name: "Close" }).at(-1)!,
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Web results for “Corner Bakery”" }),
    ).not.toBeInTheDocument(),
  );

  await user.click(
    within(grid).getByRole("button", {
      name: "More actions for Corner Bakery",
    }),
  );
  expect(
    screen.queryByRole("menuitem", { name: /Search/ }),
  ).not.toBeInTheDocument();
});

test("Enter on the search link is the link's: the category picker stays shut", async () => {
  renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  const link = await within(grid).findByRole("link", { name: LINK });
  link.focus();
  fireEvent.keyDown(link, { key: "Enter" });
  fireEvent.keyDown(link, { key: " " });
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  // The same key anywhere else in the row is the grid's, and opens the picker.
  fireEvent.keyDown(link.closest("td")!, { key: "Enter" });
  expect(await screen.findByRole("listbox")).toBeInTheDocument();
});

test("an entry added by hand has nothing to look up: no search, the empty cell kept", async () => {
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page([
          txn({
            id: "t1",
            description: "Corner Bakery",
            search_text: "Corner Bakery",
          }),
          txn({
            id: "t3",
            description: "Window cleaner",
            search_text: "Window cleaner",
            source: "manual",
          }),
        ]),
      ),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  await within(grid).findByRole("link", { name: LINK });
  const typed = within(grid).getByText("Window cleaner").closest("tr")!;
  expect(
    within(typed).queryByRole("link", { name: /^Search/ }),
  ).not.toBeInTheDocument();
  // Its cell stays, so its description starts where the others do.
  expect(within(typed).getAllByRole("gridcell")[2]).toBeEmptyDOMElement();
});
