import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, server } from "@/test/server";
import { settingsFixture } from "./fixtures";
import { PlanTab } from "./PlanTab";

const renderTab = () =>
  render(
    <TestProviders>
      <PlanTab />
    </TestProviders>,
  );

test("a role change is saved for that account", async () => {
  let body: unknown;
  server.use(
    http.put(
      "/api/v1/plan/settings/accounts/:id",
      async ({ request, params }) => {
        body = { id: params.id, ...((await request.json()) as object) };
        return new HttpResponse(null, { status: 204 });
      },
    ),
  );
  renderTab();
  const user = userEvent.setup();
  const row = await screen.findByRole("group", { name: /broker/i });
  const save = within(row).getByRole("button", { name: /save/i });
  expect(save).toBeDisabled();
  await user.clear(within(row).getByLabelText(/share/i));
  await user.type(within(row).getByLabelText(/share/i), "20");
  await user.click(save);
  expect(body).toEqual({ id: "a-broker", role: "investing", share: "20" });
  expect(await screen.findByText("Saved")).toBeInTheDocument();
});

test("a manual destination also sends its match text, an everyday account its buffer", async () => {
  const bodies: Record<string, unknown> = {};
  server.use(
    http.put(
      "/api/v1/plan/settings/accounts/:id",
      async ({ request, params }) => {
        bodies[String(params.id)] = await request.json();
        return new HttpResponse(null, { status: 204 });
      },
    ),
  );
  renderTab();
  const user = userEvent.setup();
  const crypto = await screen.findByRole("group", { name: /crypto/i });
  const match = within(crypto).getByLabelText(/transfers to it look like/i);
  await user.clear(match);
  await user.type(match, "COIN");
  await user.click(within(crypto).getByRole("button", { name: /save/i }));
  const joint = screen.getByRole("group", { name: /joint/i });
  await user.clear(within(joint).getByLabelText(/buffer/i));
  await user.type(within(joint).getByLabelText(/buffer/i), "150.50");
  await user.click(within(joint).getByRole("button", { name: /save/i }));
  expect(bodies).toEqual({
    "a-crypto": { role: "investing", share: "25.00", match_text: "COIN" },
    "a-joint": { role: "everyday", buffer: "150.50" },
  });
});

test("setting an account back to Not in the routine removes its role", async () => {
  let removed = "";
  server.use(
    http.delete("/api/v1/plan/settings/accounts/:id", ({ params }) => {
      removed = String(params.id);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  renderTab();
  const user = userEvent.setup();
  const row = await screen.findByRole("group", { name: /saving/i });
  await user.selectOptions(
    within(row).getByRole("combobox", { name: /role/i }),
    "none",
  );
  expect(within(row).queryByLabelText(/share/i)).not.toBeInTheDocument();
  await user.click(within(row).getByRole("button", { name: /save/i }));
  expect(removed).toBe("a-saving");
});

test("a bad amount or share is named under its field and nothing is sent", async () => {
  let sent = 0;
  server.use(
    http.put("/api/v1/plan/settings/accounts/:id", () => {
      sent += 1;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  renderTab();
  const user = userEvent.setup();
  const broker = await screen.findByRole("group", { name: /broker/i });
  await user.clear(within(broker).getByLabelText(/share/i));
  await user.type(within(broker).getByLabelText(/share/i), "120");
  await user.click(within(broker).getByRole("button", { name: /save/i }));
  expect(
    within(broker).getByText("Enter a share from 0 to 100."),
  ).toBeInTheDocument();
  const joint = screen.getByRole("group", { name: /joint/i });
  await user.clear(within(joint).getByLabelText(/buffer/i));
  await user.type(within(joint).getByLabelText(/buffer/i), "1e3");
  await user.click(within(joint).getByRole("button", { name: /save/i }));
  expect(
    within(joint).getByText("Enter an amount like 100 or 100.50."),
  ).toBeInTheDocument();
  expect(sent).toBe(0);
});

test("a server refusal shows in the row that failed", async () => {
  server.use(
    http.put("/api/v1/plan/settings/accounts/:id", () =>
      HttpResponse.json(
        {
          type: "about:blank",
          title: "Bad request",
          status: 400,
          detail: "Share can't be negative.",
        },
        {
          status: 400,
          headers: { "content-type": "application/problem+json" },
        },
      ),
    ),
  );
  renderTab();
  const user = userEvent.setup();
  const row = await screen.findByRole("group", { name: /broker/i });
  await user.clear(within(row).getByLabelText(/share/i));
  await user.type(within(row).getByLabelText(/share/i), "5");
  await user.click(within(row).getByRole("button", { name: /save/i }));
  expect(await within(row).findByRole("alert")).toHaveTextContent(
    /can't be negative/i,
  );
  expect(
    within(screen.getByRole("group", { name: /saving/i })).queryByRole("alert"),
  ).not.toBeInTheDocument();
});

test("shares that don't reach 100% say so", async () => {
  server.use(
    http.get("/api/v1/plan/settings", () =>
      HttpResponse.json(settingsFixture({ shares_total: "90.00" })),
    ),
  );
  renderTab();
  expect(await screen.findByText(/90%/)).toBeInTheDocument();
  expect(screen.getByText(/must add up to 100%/i)).toBeInTheDocument();
  expect(screen.getByText(/10% isn.t given/i)).toBeInTheDocument();
});

test("shares that add up say so, and unsaved edits show their effect", async () => {
  renderTab();
  const user = userEvent.setup();
  expect(await screen.findByText(/shares add up to 100%/i)).toBeInTheDocument();
  expect(screen.queryByText(/unsaved changes/i)).not.toBeInTheDocument();
  const row = screen.getByRole("group", { name: /broker/i });
  await user.clear(within(row).getByLabelText(/share/i));
  await user.type(within(row).getByLabelText(/share/i), "10");
  expect(
    screen.getByText(/with your unsaved changes: 85%/i),
  ).toBeInTheDocument();
  // The large figure is still what is saved.
  expect(screen.getByText("100%")).toBeInTheDocument();
});

test("shares over 100% say by how much", async () => {
  server.use(
    http.get("/api/v1/plan/settings", () =>
      HttpResponse.json(settingsFixture({ shares_total: "110.00" })),
    ),
  );
  renderTab();
  expect(await screen.findByText(/they are 10% over/i)).toBeInTheDocument();
});

test("an account in another currency can't take a role and says why", async () => {
  renderTab();
  const row = await screen.findByRole("group", { name: /travel/i });
  expect(within(row).getByRole("combobox", { name: /role/i })).toBeDisabled();
  expect(within(row).getByText(/currency/i)).toBeInTheDocument();
  expect(within(row).getByText(/in usd/i)).toBeInTheDocument();
});

test("match text is offered only for an account tracked by hand", async () => {
  renderTab();
  expect(
    within(
      await screen.findByRole("group", { name: /crypto/i }),
    ).getByLabelText(/transfers to it look like/i),
  ).toBeInTheDocument();
  expect(
    within(screen.getByRole("group", { name: /saving/i })).queryByLabelText(
      /transfers to it look like/i,
    ),
  ).not.toBeInTheDocument();
});

test("accounts keep their order when a role changes", async () => {
  renderTab();
  const user = userEvent.setup();
  await screen.findByRole("group", { name: /joint/i });
  const names = () =>
    screen.getAllByRole("group").map((g) => g.getAttribute("aria-labelledby"));
  const before = names();
  const row = screen.getByRole("group", { name: /joint/i });
  await user.selectOptions(
    within(row).getByRole("combobox", { name: /role/i }),
    "savings",
  );
  expect(names()).toEqual(before);
});

test("the rounding step is a setting", async () => {
  let saved: unknown;
  server.use(
    http.put("/api/v1/settings/:key", async ({ request, params }) => {
      saved = { key: params.key, ...((await request.json()) as object) };
      return HttpResponse.json({
        key: params.key,
        value: "50",
        is_secret: false,
      });
    }),
  );
  renderTab();
  const user = userEvent.setup();
  const select = await screen.findByLabelText(/rounding/i);
  expect(
    within(select).getByRole("option", { name: "€50" }),
  ).toBeInTheDocument();
  await user.selectOptions(select, "50");
  expect(saved).toEqual({ key: "plan.rounding_step", value: "50" });
});

test("expected incomes and bills are listed with a link to the rules", async () => {
  renderTab();
  const table = await screen.findByRole("table");
  const salary = within(table).getByRole("row", { name: /salary/i });
  expect(within(salary).getByText("Income")).toBeInTheDocument();
  expect(within(salary).getByText("€2,000.00")).toBeInTheDocument();
  expect(within(salary).getByText("3 months")).toBeInTheDocument();
  expect(
    within(within(table).getByRole("row", { name: /power/i })).getByText(
      "Bill",
    ),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /manage rules/i })).toHaveClass(
    "link-action",
  );
  expect(screen.getByRole("link", { name: /manage rules/i })).toHaveAttribute(
    "href",
    "/expenses/rules",
  );
});

test("no accounts and no rules show their way forward", async () => {
  server.use(
    http.get("/api/v1/plan/settings", () =>
      HttpResponse.json(
        settingsFixture({
          accounts: [],
          expectations: [],
          shares_total: "0.00",
        }),
      ),
    ),
  );
  renderTab();
  expect(await screen.findByText("No accounts yet.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /go to accounts/i })).toHaveAttribute(
    "href",
    "/admin/accounts",
  );
  expect(screen.getByText(/no recurring rules yet/i)).toBeInTheDocument();
  expect(
    screen.getByText(/no savings or investing account yet/i),
  ).toBeInTheDocument();
});

test("a saved buffer shows in cents, and is not an unsaved change", async () => {
  // The API sends money at four decimals ("100.0000").
  renderTab();
  const joint = await screen.findByRole("group", { name: /joint/i });
  const buffer = within(joint).getByLabelText(/buffer/i);
  expect(buffer).toHaveValue("100.00");
  expect(within(joint).getByRole("button", { name: /save/i })).toBeDisabled();
});

test("the € and % units sit inside a full-width input, clear of the typed value", async () => {
  // jsdom has no layout: this only pins the classes that put the unit at the input's edge.
  renderTab();
  const joint = await screen.findByRole("group", { name: /joint/i });
  expect(within(joint).getByLabelText(/buffer/i)).toHaveClass(
    "w-full",
    "pr-10",
  );
  const broker = screen.getByRole("group", { name: /broker/i });
  expect(within(broker).getByLabelText(/share/i)).toHaveClass("w-full", "pr-8");
});
