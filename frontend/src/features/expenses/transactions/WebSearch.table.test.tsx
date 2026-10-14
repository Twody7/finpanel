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

afterEach(() => vi.restoreAllMocks());

const LINK = "Search Google for “Corner Bakery” (opens in a new tab)";

test("a row links its search out from the table", async () => {
  renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  expect(await within(grid).findByRole("link", { name: LINK })).toHaveAttribute(
    "href",
    "https://www.google.com/search?q=Corner%20Bakery",
  );
  // Only the row with text to search has one.
  expect(within(grid).getAllByRole("link", { name: /^Search/ })).toHaveLength(
    1,
  );
});

test("the row menu's first item searches the engine in a new tab", async () => {
  const open = vi.spyOn(window, "open").mockImplementation(() => null);
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  await user.click(
    within(grid).getByRole("button", {
      name: "More actions for Corner Bakery",
    }),
  );
  const [first] = screen.getAllByRole("menuitem");
  expect(first).toHaveTextContent("Search Google");
  await user.click(first!);
  expect(open).toHaveBeenCalledWith(
    "https://www.google.com/search?q=Corner%20Bakery",
    "_blank",
    "noopener,noreferrer",
  );
});

test("a row with nothing to search has no search item", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  await user.click(
    within(grid).getByRole("button", { name: "More actions for Acme Gym" }),
  );
  const items = screen.getAllByRole("menuitem");
  expect(items.map((i) => i.textContent)).toEqual(["Count in another month"]);
});

test("with a Brave key the row opens the results dialog, and so does the menu", async () => {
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
  const [first] = screen.getAllByRole("menuitem");
  expect(first).toHaveTextContent("Search the web");
  await user.click(first!);
  expect(
    await screen.findByRole("dialog", {
      name: "Web results for “Corner Bakery”",
    }),
  ).toBeInTheDocument();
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
