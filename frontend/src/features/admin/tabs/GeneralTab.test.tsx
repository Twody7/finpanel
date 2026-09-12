import { render, screen } from "@testing-library/react";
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
          value: ["home", "expenses", "transfers", "investments"],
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
    .click(await screen.findByRole("switch", { name: /transfers/i }));
  await vi.waitFor(() =>
    expect(saved).toEqual(["home", "expenses", "investments"]),
  );
});
