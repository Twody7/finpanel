import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { formatMoney } from "@/shared/format";
import { http, HttpResponse, server } from "@/test/server";
import { settingsFixture } from "./fixtures";
import { PlanTab } from "./PlanTab";

const renderTab = () =>
  render(
    <TestProviders>
      <PlanTab />
    </TestProviders>,
  );

test("a share is saved with the stored role, which nothing on this tab changes", async () => {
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
  await user.clear(within(row).getByLabelText(/^share$/i));
  await user.type(within(row).getByLabelText(/^share$/i), "20");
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
  await user.clear(within(broker).getByLabelText(/^share$/i));
  await user.type(within(broker).getByLabelText(/^share$/i), "120");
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
  await user.clear(within(row).getByLabelText(/^share$/i));
  await user.type(within(row).getByLabelText(/^share$/i), "5");
  await user.click(within(row).getByRole("button", { name: /save/i }));
  expect(await within(row).findByRole("alert")).toHaveTextContent(
    /can't be negative/i,
  );
  expect(
    within(screen.getByRole("group", { name: /saving/i })).queryByRole("alert"),
  ).not.toBeInTheDocument();
});

test("shares that don't reach 100% say so", async () => {
  // Saving 50 + Broker 15 + Crypto 25.
  withBrokerShare("15.00");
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
  await user.clear(within(row).getByLabelText(/^share$/i));
  await user.type(within(row).getByLabelText(/^share$/i), "10");
  expect(
    screen.getByText(/with your unsaved changes: 85%/i),
  ).toBeInTheDocument();
  // The large figure is still what is saved.
  expect(screen.getByText("100%")).toBeInTheDocument();
});

test("shares over 100% say by how much", async () => {
  // Saving 50 + Broker 35 + Crypto 25.
  withBrokerShare("35.00");
  renderTab();
  expect(await screen.findByText(/they are 10% over/i)).toBeInTheDocument();
});

test("only accounts with a role are listed, in the API's order, and the others are counted", async () => {
  renderTab();
  await screen.findByRole("group", { name: /joint/i });
  const names = screen
    .getAllByRole("group")
    .map(
      (g) =>
        document.getElementById(g.getAttribute("aria-labelledby")!)!
          .textContent,
    );
  expect(names).toEqual(["Joint", "Saving", "Broker", "Crypto"]);
  // Travel has no role (and another currency): it is summed up under the rows.
  expect(
    screen.queryByRole("group", { name: /travel/i }),
  ).not.toBeInTheDocument();
  const line = screen.getByText(
    "1 other account isn’t in the monthly plan. To add it, give it a role on the Accounts tab.",
  );
  expect(line).toHaveClass("text-text-muted");
  const go = within(line.closest("p")!).getByRole("link", {
    name: "Go to Accounts",
  });
  expect(go).toHaveAttribute("href", "/admin/accounts");
  expect(go).toHaveClass("link");
});

test("the not-in-routine line counts every account without a role, and goes when there is none", async () => {
  const others = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      ...settingsFixture().accounts[4]!,
      account_id: `a-other-${i}`,
      display_name: `Other ${i}`,
      currency: "EUR",
      eligible: true,
    }));
  const withAccounts = (extra: number) =>
    server.use(
      http.get("/api/v1/plan/settings", () =>
        HttpResponse.json(
          settingsFixture({
            accounts: [
              ...settingsFixture().accounts.slice(0, 4),
              ...others(extra),
            ],
          }),
        ),
      ),
    );
  withAccounts(2);
  const { unmount } = renderTab();
  expect(
    await screen.findByText(
      "2 other accounts aren’t in the monthly plan. To add one, give it a role on the Accounts tab.",
    ),
  ).toBeInTheDocument();
  unmount();
  withAccounts(0);
  renderTab();
  await screen.findByRole("group", { name: /joint/i });
  expect(screen.queryByText(/monthly plan\. to add/i)).not.toBeInTheDocument();
  expect(
    screen.queryByRole("link", { name: "Go to Accounts" }),
  ).not.toBeInTheDocument();
});

test("an account in another currency is counted with the others, even with a role", async () => {
  server.use(
    http.get("/api/v1/plan/settings", () =>
      HttpResponse.json(
        settingsFixture({
          accounts: settingsFixture().accounts.map((a) =>
            a.account_id === "a-travel"
              ? { ...a, role: "everyday", buffer: "0.0000" }
              : a,
          ),
        }),
      ),
    ),
  );
  renderTab();
  await screen.findByRole("group", { name: /joint/i });
  expect(
    screen.queryByRole("group", { name: /travel/i }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByText(/^1 other account isn’t in the monthly plan/),
  ).toBeInTheDocument();
});

test("the role is shown as text with a link to change it on the Accounts tab", async () => {
  renderTab();
  const joint = await screen.findByRole("group", { name: /joint/i });
  expect(
    within(joint).queryByRole("combobox", { name: /role/i }),
  ).not.toBeInTheDocument();
  expect(screen.queryAllByRole("combobox", { name: /^role$/i })).toHaveLength(
    0,
  );
  const term = within(joint).getByRole("term");
  expect(term).toHaveTextContent("Role");
  const value = within(joint).getByRole("definition");
  expect(value).toHaveTextContent(/^Everyday/);
  const change = within(value).getByRole("link", {
    name: "Change on Accounts: Joint",
  });
  expect(change).toHaveTextContent("Change on Accounts");
  expect(change).toHaveAttribute("href", "/admin/accounts?account=a-joint");
  expect(change).toHaveClass("link");
  expect(
    within(joint).getByText(
      "Its balance counts toward what’s available, and it pays the bills.",
    ),
  ).toBeInTheDocument();
  const broker = screen.getByRole("group", { name: /broker/i });
  expect(within(broker).getByRole("definition")).toHaveTextContent(
    /^Investing/,
  );
  expect(
    within(broker).getByRole("link", { name: "Change on Accounts: Broker" }),
  ).toHaveAttribute("href", "/admin/accounts?account=a-broker");
});

test("a savings account's Save sends its stored role with the share", async () => {
  let body: unknown;
  server.use(
    http.put("/api/v1/plan/settings/accounts/:id", async ({ request }) => {
      body = await request.json();
      return new HttpResponse(null, { status: 204 });
    }),
  );
  renderTab();
  const user = userEvent.setup();
  const row = await screen.findByRole("group", { name: /saving/i });
  fireEvent.change(sliderIn(row), { target: { value: "45" } });
  await user.click(within(row).getByRole("button", { name: /save/i }));
  expect(body).toEqual({ role: "savings", share: "45" });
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
    "link",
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
  expect(screen.getByText(/no recurring bills yet/i)).toBeInTheDocument();
  expect(
    screen.getByText(
      "No savings or investing account yet. Give one the Savings or Investing role on the Accounts tab.",
    ),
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

test("the € and % units sit inside their input, clear of the typed value", async () => {
  // jsdom has no layout: this only pins the classes that put the unit at the input's edge.
  renderTab();
  const joint = await screen.findByRole("group", { name: /joint/i });
  expect(within(joint).getByLabelText(/buffer/i)).toHaveClass(
    "w-full",
    "pr-10",
  );
  // The share's number has a fixed width beside its slider.
  const broker = screen.getByRole("group", { name: /broker/i });
  expect(within(broker).getByLabelText(/^share$/i)).toHaveClass("w-24", "pr-8");
});

const withBrokerShare = (share: string) =>
  server.use(
    http.get("/api/v1/plan/settings", () =>
      HttpResponse.json(
        settingsFixture({
          accounts: settingsFixture().accounts.map((a) =>
            a.account_id === "a-broker" ? { ...a, share } : a,
          ),
        }),
      ),
    ),
  );

const sliderIn = (row: HTMLElement) =>
  within(row).getByRole("slider", { name: /share in 5% steps/i });

test("a share has a slider in 5% steps that drives the number", async () => {
  renderTab();
  const row = await screen.findByRole("group", { name: /broker/i });
  const slider = sliderIn(row);
  expect(slider).toHaveAttribute("min", "0");
  expect(slider).toHaveAttribute("max", "100");
  expect(slider).toHaveAttribute("step", "5");
  expect(slider).toHaveValue("25");
  expect(slider).toHaveAttribute("aria-valuetext", "25%");
  // The slider comes first, then the number: tab order follows reading order.
  const number = within(row).getByLabelText(/^share$/i);
  expect(
    slider.compareDocumentPosition(number) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.change(slider, { target: { value: "40" } });
  expect(within(row).getByLabelText(/^share$/i)).toHaveValue("40");
  expect(slider).toHaveAttribute("aria-valuetext", "40%");
  expect(within(row).getByRole("button", { name: /save/i })).toBeEnabled();
  // Saving 50 + Broker 40 + Crypto 25.
  expect(
    screen.getByText(/with your unsaved changes: 115%/i),
  ).toBeInTheDocument();
});

test("a stored share off the 5% grid shows as it is until the slider moves", async () => {
  withBrokerShare("33.33");
  renderTab();
  const row = await screen.findByRole("group", { name: /broker/i });
  expect(within(row).getByLabelText(/^share$/i)).toHaveValue("33.33");
  const slider = sliderIn(row);
  expect(slider).toHaveValue("35");
  expect(slider).toHaveAttribute("aria-valuetext", "33.33%");
  expect(within(row).getByRole("button", { name: /save/i })).toBeDisabled();
});

test("typing a share moves the slider to the nearest 5%, and names the typed value", async () => {
  renderTab();
  const user = userEvent.setup();
  const row = await screen.findByRole("group", { name: /broker/i });
  const number = within(row).getByLabelText(/^share$/i);
  const slider = sliderIn(row);
  await user.clear(number);
  await user.type(number, "12");
  expect(slider).toHaveValue("10");
  expect(slider).toHaveAttribute("aria-valuetext", "12%");
  await user.type(number, ".5");
  expect(slider).toHaveValue("15");
  expect(slider).toHaveAttribute("aria-valuetext", "12.5%");
});

test("an empty or unreadable share leaves the slider at 0, Not set, with no error until Save", async () => {
  renderTab();
  const user = userEvent.setup();
  const row = await screen.findByRole("group", { name: /broker/i });
  const number = within(row).getByLabelText(/^share$/i);
  const slider = sliderIn(row);
  await user.clear(number);
  expect(slider).toHaveValue("0");
  expect(slider).toHaveAttribute("aria-valuetext", "Not set");
  await user.type(number, "abc");
  expect(slider).toHaveValue("0");
  expect(slider).toHaveAttribute("aria-valuetext", "Not set");
  expect(within(row).queryByRole("alert")).not.toBeInTheDocument();
  expect(number).toHaveAttribute("aria-invalid", "false");
});

test("after a failed Save the number points at its error; the slider is never invalid", async () => {
  renderTab();
  const user = userEvent.setup();
  const row = await screen.findByRole("group", { name: /broker/i });
  const number = within(row).getByLabelText(/^share$/i);
  expect(number).not.toHaveAttribute("aria-describedby");
  await user.clear(number);
  await user.type(number, "120");
  await user.click(within(row).getByRole("button", { name: /save/i }));
  const error = within(row).getByText("Enter a share from 0 to 100.");
  expect(number).toHaveAttribute("aria-invalid", "true");
  expect(number.getAttribute("aria-describedby")).toBe(error.closest("p")!.id);
  const slider = sliderIn(row);
  expect(slider).not.toHaveAttribute("aria-invalid");
  expect(slider).not.toHaveAttribute("aria-describedby");
});

test("the accounts card says roles are chosen on the Accounts tab", async () => {
  renderTab();
  expect(
    await screen.findByRole("region", { name: "Accounts" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: /accounts and roles/i }),
  ).not.toBeInTheDocument();
  expect(
    await screen.findByText(
      "Each account’s buffer, or its share of what’s available. Roles are chosen on the Accounts tab. Only EUR accounts can take part for now.",
    ),
  ).toBeInTheDocument();
});

test("with accounts but no role yet, the card says where roles are given", async () => {
  server.use(
    http.get("/api/v1/plan/settings", () =>
      HttpResponse.json(
        settingsFixture({
          accounts: settingsFixture().accounts.map((a) => ({
            ...a,
            role: null,
            buffer: null,
            share: null,
            match_text: null,
          })),
          shares_total: "0.00",
        }),
      ),
    ),
  );
  renderTab();
  expect(
    await screen.findByText(
      "No account has a role yet. Give accounts the Everyday, Savings or Investing role on the Accounts tab, then set their buffers and shares here.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByRole("group")).not.toBeInTheDocument();
  expect(screen.queryByText(/other accounts?/i)).not.toBeInTheDocument();
  expect(screen.queryByText("No accounts yet.")).not.toBeInTheDocument();
  const go = screen.getByRole("link", { name: "Go to Accounts" });
  expect(go).toHaveAttribute("href", "/admin/accounts");
  expect(go).toHaveClass("link");
});

test("when the only roles are in another currency, the card says no account in the plan's currency has one", async () => {
  server.use(
    http.get("/api/v1/plan/settings", () =>
      HttpResponse.json(
        settingsFixture({
          accounts: settingsFixture().accounts.map((a) =>
            a.account_id === "a-travel"
              ? { ...a, role: "savings", share: "40.00" }
              : {
                  ...a,
                  role: null,
                  buffer: null,
                  share: null,
                  match_text: null,
                },
          ),
        }),
      ),
    ),
  );
  renderTab();
  expect(
    await screen.findByText(
      "No EUR account has a role yet. Give one the Everyday, Savings or Investing role on the Accounts tab, then set its buffer or share here.",
    ),
  ).toBeInTheDocument();
  expect(
    screen.queryByText(/no account has a role yet/i),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("group")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Go to Accounts" })).toHaveAttribute(
    "href",
    "/admin/accounts",
  );
});

test("a destination in another currency takes no part in the Shares card's total", async () => {
  // The plan splits only between accounts in its own currency, whatever the settings'
  // shares_total says.
  server.use(
    http.get("/api/v1/plan/settings", () =>
      HttpResponse.json(
        settingsFixture({
          accounts: settingsFixture().accounts.map((a) =>
            a.account_id === "a-travel"
              ? { ...a, role: "savings", share: "40.00" }
              : a,
          ),
          shares_total: "140.00",
        }),
      ),
    ),
  );
  renderTab();
  const shares = await screen.findByRole("region", { name: "Shares" });
  expect(within(shares).getByText("100%")).toBeInTheDocument();
  expect(
    within(shares).getByText(/shares add up to 100%/i),
  ).toBeInTheDocument();
  expect(within(shares).queryByText(/travel/i)).not.toBeInTheDocument();
  // An unsaved edit adds to the same total: Saving 50 + Broker 10 + Crypto 25.
  const user = userEvent.setup();
  const broker = screen.getByRole("group", { name: /broker/i });
  await user.clear(within(broker).getByLabelText(/^share$/i));
  await user.type(within(broker).getByLabelText(/^share$/i), "10");
  expect(
    screen.getByText(/with your unsaved changes: 85%/i),
  ).toBeInTheDocument();
});

test("an unnamed rule with an amount is listed with it", async () => {
  server.use(
    http.get("/api/v1/plan/settings", () =>
      HttpResponse.json(
        settingsFixture({
          expectations: [
            {
              rule_id: "r-films",
              label: "streamly",
              named: false,
              rule_amount: { value: "-9.99", currency: "EUR" },
              kind: "bill",
              category_id: "c-films",
              estimate: "9.99",
              months: 2,
              schedule: { frequency: "monthly", due_month: null },
              basis: "average",
              planned: false,
              planned_amount: null,
            },
          ],
        }),
      ),
    ),
  );
  renderTab();
  const money = formatMoney("-9.99", "EUR", "en-GB", {
    signDisplay: "exceptZero",
  });
  expect(await screen.findByText(`streamly at ${money}`)).toBeInTheDocument();
});

test("a Kraken destination offers what transfers to it look like, a bank's none", async () => {
  server.use(
    http.get("/api/v1/plan/settings", () =>
      HttpResponse.json(
        settingsFixture({
          accounts: settingsFixture().accounts.map((a) =>
            a.account_id === "a-crypto" ? { ...a, kind: "exchange" } : a,
          ),
        }),
      ),
    ),
  );
  renderTab();
  const crypto = await screen.findByRole("group", { name: /crypto/i });
  expect(
    within(crypto).getByLabelText(/transfers to it look like/i),
  ).toBeInTheDocument();
  const broker = screen.getByRole("group", { name: /broker/i });
  expect(
    within(broker).queryByLabelText(/transfers to it look like/i),
  ).not.toBeInTheDocument();
});

test("the expected table says when each bill falls due and what its estimate rests on", async () => {
  renderTab();
  const table = await screen.findByRole("table", {
    name: /expected incomes and bills/i,
  });
  const car = within(table).getByRole("row", { name: /car insurance/i });
  expect(within(car).getByText("Every year")).toBeInTheDocument();
  expect(within(car).getByText("March")).toBeInTheDocument();
  expect(within(car).getByText("Last payment")).toBeInTheDocument();
  const tax = within(table).getByRole("row", { name: /quarterly tax/i });
  expect(within(tax).getByText("Every 3 months")).toBeInTheDocument();
  expect(within(tax).getByText("Feb, May, Aug, Nov")).toBeInTheDocument();
  expect(within(tax).getByText("Amount you entered")).toBeInTheDocument();
  expect(within(tax).getByText("No payment linked yet")).toBeInTheDocument();
  const power = within(table).getByRole("row", { name: /power/i });
  expect(within(power).getByText("6 months")).toBeInTheDocument();
  expect(within(power).getByText("Every month")).toBeInTheDocument();
  expect(
    within(power).queryByText("No payment linked yet"),
  ).not.toBeInTheDocument();
});

test("only bills carry an edit button, and Add recurring bill opens the dialog", async () => {
  renderTab();
  const user = userEvent.setup();
  expect(
    await screen.findByRole("button", { name: "Edit Car insurance" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Edit Salary" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Add recurring bill" }));
  expect(
    await screen.findByRole("dialog", { name: "Add recurring bill" }),
  ).toBeInTheDocument();
});

test("the edit button opens the dialog for that bill", async () => {
  renderTab();
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: "Edit Quarterly tax" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Edit recurring bill",
  });
  expect(within(dialog).getByLabelText(/^name/i)).toHaveValue("Quarterly tax");
});
