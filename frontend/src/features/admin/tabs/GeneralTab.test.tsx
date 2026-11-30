import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GeneralTab } from "./GeneralTab";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

test("toggling a page saves navigation.enabled_pages", async () => {
  let saved: unknown = null;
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
    http.get("/api/v1/settings/schema", () =>
      HttpResponse.json([
        {
          key: "navigation.enabled_pages",
          type: "json",
          is_secret: false,
          group: "general",
          label_key: "settings.navigation.pages",
          is_set: false,
          hint: null,
          value: ["home", "expenses", "plan", "investments"],
        },
      ]),
    ),
    http.put(
      "/api/v1/settings/navigation.enabled_pages",
      async ({ request }) => {
        saved = ((await request.json()) as { value: unknown }).value;
        return HttpResponse.json({});
      },
    ),
  );
  render(
    <TestProviders>
      <GeneralTab />
    </TestProviders>,
  );
  await userEvent
    .setup()
    .click(await screen.findByRole("switch", { name: /monthly plan/i }));
  await vi.waitFor(() =>
    expect(saved).toEqual(["home", "expenses", "investments"]),
  );
});

function schemaWith(pages: string[]) {
  return http.get("/api/v1/settings/schema", () =>
    HttpResponse.json([
      {
        key: "navigation.enabled_pages",
        type: "json",
        is_secret: false,
        group: "general",
        label_key: "settings.navigation.pages",
        is_set: true,
        hint: null,
        value: pages,
      },
    ]),
  );
}

test("Menu entries never lists Children, and toggling another page keeps it on", async () => {
  let saved: unknown = null;
  server.use(
    schemaWith(["home", "expenses", "plan", "investments", "children"]),
    http.get("/api/v1/household/children", () =>
      HttpResponse.json({ enabled: true, children: [] }),
    ),
    http.put(
      "/api/v1/settings/navigation.enabled_pages",
      async ({ request }) => {
        saved = ((await request.json()) as { value: unknown }).value;
        return HttpResponse.json({});
      },
    ),
  );
  render(
    <TestProviders>
      <GeneralTab />
    </TestProviders>,
  );
  const menu = await screen.findByRole("region", { name: "Menu entries" });
  expect(
    within(menu).queryByRole("switch", { name: "Children" }),
  ).not.toBeInTheDocument();
  await userEvent
    .setup()
    .click(within(menu).getByRole("switch", { name: "Expenses" }));
  await vi.waitFor(() =>
    expect(saved).toEqual(["home", "plan", "investments", "children"]),
  );
});

test("the Household card lists who signs in under its fields, below their Save", async () => {
  render(
    <TestProviders>
      <GeneralTab />
    </TestProviders>,
  );
  const card = await screen.findByRole("region", { name: "Household" });
  expect(
    within(card).getByText("Name, currency, formats and who signs in."),
  ).toBeInTheDocument();
  const people = await within(card).findByRole("list", { name: "People" });
  expect(within(people).getByText("first.person")).toBeInTheDocument();
  const save = within(card).getByRole("button", { name: "Save" });
  const add = within(card).getByRole("button", { name: "Add person" });
  // Save stays with the fields it saves; the people come after it.
  expect(
    save.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // One card: the people are a section of it, never a card inside it.
  expect(screen.queryByRole("region", { name: "People" })).toBeNull();
});

test("Menu entries are a grid, row by row in menu order, each with its sidebar icon", async () => {
  server.use(
    schemaWith(["home", "expenses", "plan", "investments", "networth"]),
  );
  render(
    <TestProviders>
      <GeneralTab />
    </TestProviders>,
  );
  const menu = await screen.findByRole("region", { name: "Menu entries" });
  const list = within(menu).getByRole("list");
  // Row-major: the tab order follows the eye across the two columns.
  expect(list).toHaveClass("grid", "[@container(min-width:28rem)]:grid-cols-2");
  expect(list).not.toHaveClass("divide-y");
  expect(menu).toHaveClass("[container-type:inline-size]");
  const rows = within(list).getAllByRole("listitem");
  // Top-aligned: Dashboard's two lines never push its row-mate's label down. The padding
  // centres a one-line row in its 44px as before.
  for (const row of rows)
    expect(row).toHaveClass("items-start", "min-h-11", "py-2.5");
  expect(rows.map((r) => r.textContent)).toEqual([
    "DashboardAlways visible",
    "Expenses",
    "Monthly plan",
    "Investments",
    "Net worth",
    "Utilities",
    "TrackersShows once a tracker exists",
  ]);
  const icons = rows.map((r) =>
    Array.from(r.querySelector("svg")!.classList).find((c) =>
      c.startsWith("lucide-"),
    ),
  );
  expect(icons).toEqual([
    "lucide-layout-dashboard",
    "lucide-receipt-text",
    "lucide-calendar-check",
    "lucide-trending-up",
    "lucide-gem",
    "lucide-gauge",
    "lucide-layers",
  ]);
});

test("Dashboard says it is always visible as its switch's description", async () => {
  server.use(schemaWith(["home", "expenses"]));
  render(
    <TestProviders>
      <GeneralTab />
    </TestProviders>,
  );
  const dashboard = await screen.findByRole("switch", { name: "Dashboard" });
  expect(dashboard).toBeDisabled();
  expect(dashboard).toHaveAccessibleDescription("Always visible");
});
