import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SetupWizard } from "./SetupWizard";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

test("fresh instance starts at Account, bootstrap then moves to Household; skipping reaches Review", async () => {
  let bootstrapped = false;
  server.use(
    http.get("/api/v1/setup/status", () =>
      HttpResponse.json({
        needs_bootstrap: !bootstrapped,
        setup_completed: false,
      }),
    ),
    http.post("/api/v1/setup/bootstrap", () => {
      bootstrapped = true;
      return HttpResponse.json({ status: "ok" });
    }),
    http.get("/api/v1/auth/session", () =>
      bootstrapped
        ? HttpResponse.json({
            user: {
              id: "1",
              username: "dave",
              totp_enabled: false,
              setup_completed: false,
            },
            csrf_token: "t",
          })
        : HttpResponse.json({ status: 401 }, { status: 401 }),
    ),
    http.get("/api/v1/household", () =>
      HttpResponse.json({
        id: "h",
        name: "My household",
        base_currency: "EUR",
        locale: "en-GB",
        number_format: "auto",
        setup_completed: false,
        setup_progress: { encryption: "done" },
      }),
    ),
    http.get("/api/v1/settings/schema", () => HttpResponse.json([])),
    http.get("/api/v1/categories", () => HttpResponse.json([])),
    http.post("/api/v1/setup/complete", () =>
      HttpResponse.json({ setup_completed: true }),
    ),
  );
  const navigate = vi.fn();
  render(
    <TestProviders navigate={navigate}>
      <SetupWizard />
    </TestProviders>,
  );
  const user = userEvent.setup();
  expect(
    await screen.findByRole("heading", {
      name: /create your account/i,
    }),
  ).toBeInTheDocument();
  await user.type(screen.getByLabelText(/^username/i), "dave");
  await user.type(
    screen.getByLabelText(/^password/i),
    "Correct-horse-battery-2026",
  );
  await user.type(
    screen.getByLabelText(/confirm password/i),
    "Correct-horse-battery-2026",
  );
  await user.type(screen.getByLabelText(/setup token/i), "test-setup-token");
  await user.click(screen.getByRole("button", { name: /set password/i }));
  await user.click(await screen.findByRole("button", { name: /^continue$/i }));
  // The encryption key comes right after the account and cannot be skipped.
  expect(
    await screen.findByRole("heading", { name: /save your encryption key/i }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /skip/i })).toBeNull();
  await user.click(screen.getByRole("checkbox"));
  await user.click(screen.getByRole("button", { name: /^continue$/i }));
  expect(
    await screen.findByRole("heading", { name: /household/i }),
  ).toBeInTheDocument();
  // Skip step and Skip the rest act, so they are bordered buttons, not underlined text.
  for (const name of [/skip this step/i, /skip the rest and review/i])
    expect(screen.getByRole("button", { name })).toHaveClass(
      "border-border-strong",
    );
  await user.click(
    screen.getByRole("button", { name: /skip the rest and review/i }),
  );
  expect(
    await screen.findByRole("heading", { name: /review/i }),
  ).toBeInTheDocument();
  expect(screen.getAllByText(/skipped/i).length).toBeGreaterThanOrEqual(3);
  await user.click(screen.getByRole("button", { name: /finish setup/i }));
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: "/" }));
});

test("existing account: all five steps are shown, Account is done and the wizard opens on Household", async () => {
  server.use(
    http.get("/api/v1/setup/status", () =>
      HttpResponse.json({ needs_bootstrap: false, setup_completed: false }),
    ),
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "dave",
          totp_enabled: false,
          setup_completed: false,
        },
        csrf_token: "t",
      }),
    ),
    http.get("/api/v1/household", () =>
      HttpResponse.json({
        id: "h",
        name: "My household",
        base_currency: "EUR",
        locale: "en-GB",
        number_format: "auto",
        setup_completed: false,
        setup_progress: { encryption: "done" },
      }),
    ),
  );
  render(
    <TestProviders>
      <SetupWizard />
    </TestProviders>,
  );
  expect(
    await screen.findByRole("heading", { name: /household/i }),
  ).toBeInTheDocument();
  const steps = screen.getAllByRole("listitem");
  expect(steps).toHaveLength(6);
  expect(steps[0]).toHaveTextContent(/account/i);
  expect(steps[0]).toHaveTextContent("✓"); // completed, not renumbered away
  expect(steps[1]).toHaveTextContent(/encryption/i);
  expect(steps[1]).toHaveTextContent("✓");
  expect(steps[2]).toHaveAttribute("aria-current", "step");
  expect(steps[2]).toHaveTextContent("3");
});

test("after reset-account the wizard jumps to Review and says the data survived", async () => {
  // needs_bootstrap is true again, but the household is still fully configured: replaying
  // all six steps (encryption included) over it would be wrong and unexplained.
  server.use(
    http.get("/api/v1/setup/status", () =>
      HttpResponse.json({ needs_bootstrap: true, setup_completed: false }),
    ),
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "dave",
          totp_enabled: false,
          setup_completed: false,
        },
        csrf_token: "t",
      }),
    ),
    http.get("/api/v1/household", () =>
      HttpResponse.json({
        id: "h",
        name: "My household",
        base_currency: "EUR",
        locale: "en-GB",
        number_format: "auto",
        setup_completed: true,
        setup_progress: { encryption: "done", household: "done" },
      }),
    ),
  );
  render(
    <TestProviders>
      <SetupWizard />
    </TestProviders>,
  );
  expect(
    await screen.findByRole("heading", { name: /^review$/i }),
  ).toBeInTheDocument();
  expect(
    screen.getByText(/your household data is still here/i),
  ).toBeInTheDocument();
});

test("existing account: reopens on the first unfinished step and saves progress after each step", async () => {
  const saved: unknown[] = [];
  server.use(
    http.get("/api/v1/setup/status", () =>
      HttpResponse.json({ needs_bootstrap: false, setup_completed: false }),
    ),
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "dave",
          totp_enabled: false,
          setup_completed: false,
        },
        csrf_token: "t",
      }),
    ),
    http.get("/api/v1/household", () =>
      HttpResponse.json({
        id: "h",
        name: "My household",
        base_currency: "EUR",
        locale: "en-GB",
        number_format: "auto",
        setup_completed: false,
        setup_progress: {
          encryption: "done",
          household: "done",
          integrations: "skipped",
        },
      }),
    ),
    http.put("/api/v1/setup/progress", async ({ request }) => {
      saved.push(((await request.json()) as { steps: unknown }).steps);
      return HttpResponse.json({});
    }),
    http.get("/api/v1/categories", () =>
      HttpResponse.json([
        {
          id: "c1",
          name: "Rent",
          emoji: "🏠",
          kind: "expense",
          is_utility: false,
          sort_order: 0,
          archived_at: null,
        },
      ]),
    ),
  );
  render(
    <TestProviders>
      <SetupWizard />
    </TestProviders>,
  );
  // Household was done and Integrations skipped last time, so Categories is up.
  expect(
    await screen.findByRole("heading", { name: /^categories$/i }),
  ).toBeInTheDocument();
  const steps = screen.getAllByRole("listitem");
  expect(steps[2]).toHaveTextContent("✓");
  expect(steps[4]).toHaveAttribute("aria-current", "step");

  // Visited steps are clickable to go back; the account and future steps are not.
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: /^go to integrations$/i }),
  );
  expect(
    await screen.findByRole("heading", { name: /^integrations$/i }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^go to account$/i })).toBeNull();
  expect(
    screen.queryByRole("button", { name: /^go to encryption$/i }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: /^go to review$/i })).toBeNull();
  await user.click(screen.getByRole("button", { name: /^go to categories$/i }));
  expect(
    await screen.findByRole("heading", { name: /^categories$/i }),
  ).toBeInTheDocument();

  // Categories saves inline as you edit, so its forward button is a plain Continue.
  await user.click(screen.getByRole("button", { name: /^continue$/i }));
  expect(
    await screen.findByRole("heading", { name: /review/i }),
  ).toBeInTheDocument();
  await vi.waitFor(() =>
    expect(saved).toEqual([
      {
        encryption: "done",
        household: "done",
        integrations: "skipped",
        categories: "done",
      },
    ]),
  );
});

test("the setup wizard's logo plays once: no loop", async () => {
  server.use(
    http.get("/api/v1/setup/status", () =>
      HttpResponse.json({ needs_bootstrap: true, setup_completed: false }),
    ),
  );
  render(
    <TestProviders>
      <SetupWizard />
    </TestProviders>,
  );
  expect(await screen.findByRole("img", { name: "finpanel" })).not.toHaveClass(
    "animated-logo--loop",
  );
});

test("the Enable Banking guide opens on the Integrations step and closes when the wizard moves on", async () => {
  server.use(
    http.get("/api/v1/setup/status", () =>
      HttpResponse.json({ needs_bootstrap: false, setup_completed: false }),
    ),
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "dave",
          totp_enabled: false,
          setup_completed: false,
        },
        csrf_token: "t",
      }),
    ),
    http.get("/api/v1/household", () =>
      HttpResponse.json({
        id: "h",
        name: "My household",
        base_currency: "EUR",
        locale: "en-GB",
        number_format: "auto",
        setup_completed: false,
        setup_progress: { encryption: "done", household: "done" },
      }),
    ),
    http.put("/api/v1/setup/progress", () => HttpResponse.json({})),
    http.get("/api/v1/settings/schema", () =>
      HttpResponse.json([
        {
          key: "enable_banking.app_id",
          type: "string",
          is_secret: false,
          group: "enable_banking",
          label_key: "settings.eb.app_id",
          is_set: false,
          hint: null,
          value: null,
        },
        {
          key: "enable_banking.private_key",
          type: "pem",
          is_secret: true,
          group: "enable_banking",
          label_key: "settings.eb.private_key",
          is_set: false,
          hint: null,
          value: null,
        },
      ]),
    ),
    http.get("/api/v1/categories", () => HttpResponse.json([])),
  );
  render(
    <TestProviders>
      <SetupWizard />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", {
      name: "Set up Enable Banking: step by step",
    }),
  );
  const panel = () =>
    screen.queryByRole("complementary", { name: "Set up Enable Banking" });
  expect(panel()).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: /skip this step/i }));
  expect(
    await screen.findByRole("heading", { name: /^categories$/i }),
  ).toBeInTheDocument();
  expect(panel()).not.toBeInTheDocument();

  // Back on the step, it stays closed until asked for.
  await user.click(
    screen.getByRole("button", { name: /^go to integrations$/i }),
  );
  expect(
    await screen.findByRole("button", {
      name: "Set up Enable Banking: step by step",
    }),
  ).toBeInTheDocument();
  expect(panel()).not.toBeInTheDocument();
});
