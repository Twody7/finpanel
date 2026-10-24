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
