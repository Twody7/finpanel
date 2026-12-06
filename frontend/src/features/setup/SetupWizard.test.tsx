import { render, screen, within } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { SetupWizard } from "./SetupWizard";
import { FinishSignInGate } from "@/features/auth/FinishSignInGate";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import {
  FakeXhr,
  installFakeXhr,
  sentXhr,
  XHR_TEST_TIMEOUT,
} from "@/test/fakeXhr";

// The upload tests wait on an MSW answer first: room for a loaded machine (fakeXhr.ts).
vi.setConfig({ testTimeout: XHR_TEST_TIMEOUT });

test("fresh instance starts at Account, bootstrap and 2FA then move to Household; skipping reaches Review", async () => {
  let bootstrapped = false;
  let totp = false;
  // Nothing past the account is read until its 2FA is on: the server would refuse it.
  let householdReadEarly = false;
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
              totp_enabled: totp,
              setup_completed: false,
            },
            csrf_token: "t",
          })
        : HttpResponse.json({ status: 401 }, { status: 401 }),
    ),
    http.post("/api/v1/auth/totp/enroll", () =>
      HttpResponse.json({
        otpauth_uri:
          "otpauth://totp/finpanel:dave?secret=JBSWY3DPEHPK3PXP&issuer=finpanel",
      }),
    ),
    http.post("/api/v1/auth/totp/confirm", () => {
      totp = true;
      return HttpResponse.json({ recovery_codes: ["aaaa-1111"] });
    }),
    http.get("/api/v1/household", () => {
      if (!totp) householdReadEarly = true;
      return HttpResponse.json({
        id: "h",
        name: "My household",
        base_currency: "EUR",
        locale: "en-GB",
        number_format: "auto",
        setup_completed: false,
        setup_progress: { encryption: "done" },
      });
    }),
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
  await user.click(
    await screen.findByRole("button", { name: "Set up a new finpanel" }),
  );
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
  // 2FA is part of the account: Continue waits for it.
  await user.type(
    await screen.findByLabelText("Authentication code"),
    "123456",
  );
  expect(screen.getByRole("button", { name: /^continue$/i })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Confirm" }));
  await user.click(
    await screen.findByRole("checkbox", { name: "I have saved these codes" }),
  );
  const next = screen.getByRole("button", { name: /^continue$/i });
  await vi.waitFor(() => expect(next).toBeEnabled());
  expect(householdReadEarly).toBe(false);
  await user.click(next);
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

test("existing account: every step is shown, Account is done and the wizard opens on Household", async () => {
  server.use(
    http.get("/api/v1/setup/status", () =>
      HttpResponse.json({ needs_bootstrap: false, setup_completed: false }),
    ),
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "dave",
          totp_enabled: true,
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
  expect(steps).toHaveLength(7);
  expect(steps[0]).toHaveTextContent(/account/i);
  expect(steps[0]).toHaveTextContent("✓"); // completed, not renumbered away
  expect(steps[1]).toHaveTextContent(/encryption/i);
  expect(steps[1]).toHaveTextContent("✓");
  expect(steps[2]).toHaveAttribute("aria-current", "step");
  expect(steps[2]).toHaveTextContent("3");
});

test("after reset-account the new login sets up 2FA on the first sign-in's screen, then opens Home", async () => {
  // reset-account removes every login but keeps the household, set up: the wizard makes the
  // new login, then the first sign-in's screen takes over (as /setup mounts it) for its 2FA
  // and opens Home. The wizard's other steps (People included) never show again.
  let bootstrapped = false;
  let totp = false;
  server.use(
    http.get("/api/v1/setup/status", () =>
      HttpResponse.json({
        needs_bootstrap: !bootstrapped,
        setup_completed: true,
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
              username: "new.login",
              totp_enabled: totp,
              setup_completed: true,
            },
            csrf_token: "t",
          })
        : HttpResponse.json({ status: 401 }, { status: 401 }),
    ),
    http.post("/api/v1/auth/totp/enroll", () =>
      HttpResponse.json({
        otpauth_uri:
          "otpauth://totp/finpanel:new.login?secret=JBSWY3DPEHPK3PXP&issuer=finpanel",
      }),
    ),
    http.post("/api/v1/auth/totp/confirm", () => {
      totp = true;
      return HttpResponse.json({ recovery_codes: ["aaaa-1111"] });
    }),
  );
  const navigate = vi.fn();
  render(
    <TestProviders navigate={navigate}>
      <FinishSignInGate inSetup>
        <SetupWizard />
      </FinishSignInGate>
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: "Set up a new finpanel" }),
  );
  await user.type(await screen.findByLabelText(/^username/i), "new.login");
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
  expect(
    await screen.findByText(
      "finpanel now asks everyone for a code from an authenticator app. Set it up to continue.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByText(/Step \d of 7/)).not.toBeInTheDocument();
  await user.type(
    await screen.findByLabelText("Authentication code"),
    "123456",
  );
  await user.click(screen.getByRole("button", { name: "Confirm" }));
  await user.click(
    await screen.findByRole("checkbox", { name: "I have saved these codes" }),
  );
  await user.click(screen.getByRole("button", { name: "Open finpanel" }));
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: "/" }));
  expect(
    screen.queryByRole("heading", { name: "Who else signs in?" }),
  ).not.toBeInTheDocument();
});

test("a reload before 2FA reopens the account's 2FA, and Continue picks up where setup left off", async () => {
  let totp = false;
  let householdReadEarly = false;
  server.use(
    http.get("/api/v1/setup/status", () =>
      HttpResponse.json({ needs_bootstrap: false, setup_completed: false }),
    ),
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "dave",
          totp_enabled: totp,
          setup_completed: false,
        },
        csrf_token: "t",
      }),
    ),
    http.post("/api/v1/auth/totp/enroll", () =>
      HttpResponse.json({
        otpauth_uri:
          "otpauth://totp/finpanel:dave?secret=JBSWY3DPEHPK3PXP&issuer=finpanel",
      }),
    ),
    http.post("/api/v1/auth/totp/confirm", () => {
      totp = true;
      return HttpResponse.json({ recovery_codes: ["aaaa-1111"] });
    }),
    http.get("/api/v1/household", () => {
      if (!totp) householdReadEarly = true;
      return HttpResponse.json({
        id: "h",
        name: "My household",
        base_currency: "EUR",
        locale: "en-GB",
        number_format: "auto",
        setup_completed: false,
        setup_progress: { encryption: "done" },
      });
    }),
  );
  render(
    <TestProviders>
      <SetupWizard />
    </TestProviders>,
  );
  expect(
    await screen.findByRole("heading", {
      name: "Account created — you're signed in as dave",
    }),
  ).toBeInTheDocument();
  const steps = screen.getAllByRole("listitem");
  expect(steps[0]).toHaveAttribute("aria-current", "step");
  const user = userEvent.setup();
  await user.type(
    await screen.findByLabelText("Authentication code"),
    "123456",
  );
  await user.click(screen.getByRole("button", { name: "Confirm" }));
  await user.click(
    await screen.findByRole("checkbox", { name: "I have saved these codes" }),
  );
  // 2FA is on and the household can be read now, but the codes stay until Continue.
  const next = screen.getByRole("button", { name: /^continue$/i });
  await vi.waitFor(() => expect(next).toBeEnabled());
  expect(screen.getByTestId("recovery-code")).toBeInTheDocument();
  expect(householdReadEarly).toBe(false);
  await user.click(next);
  expect(
    await screen.findByRole("heading", { name: /household/i }),
  ).toBeInTheDocument();
  expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("✓");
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
          totp_enabled: true,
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
          people: "skipped",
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
  expect(steps[5]).toHaveAttribute("aria-current", "step");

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
        people: "skipped",
        integrations: "skipped",
        categories: "done",
      },
    ]),
  );
});

function peopleStepHandlers(saved: unknown[]) {
  return [
    http.get("/api/v1/setup/status", () =>
      HttpResponse.json({ needs_bootstrap: false, setup_completed: false }),
    ),
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "first.person",
          totp_enabled: true,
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
    http.put("/api/v1/setup/progress", async ({ request }) => {
      saved.push(((await request.json()) as { steps: unknown }).steps);
      return HttpResponse.json({});
    }),
    http.get("/api/v1/settings/schema", () => HttpResponse.json([])),
  ];
}

test("People follows Household: Skip while nobody was added, and Continue saves it done once someone was", async () => {
  const saved: unknown[] = [];
  const you = {
    id: "1",
    username: "first.person",
    last_login_at: null,
    you: true,
    setup_until: null as string | null,
    expired: false,
  };
  let people = [you];
  server.use(
    ...peopleStepHandlers(saved),
    http.get("/api/v1/household/people", () => HttpResponse.json(people)),
    http.post("/api/v1/auth/people", () => {
      const sam = {
        ...you,
        id: "2",
        username: "sam",
        you: false,
        setup_until: "2026-11-15T10:00:00Z",
      };
      people = [you, sam];
      return HttpResponse.json(
        { person: sam, temporary_password: "tmp-Pass-1234-abcd" },
        { status: 201 },
      );
    }),
  );
  render(
    <TestProviders>
      <SetupWizard />
    </TestProviders>,
  );
  expect(
    await screen.findByRole("heading", { name: "Who else signs in?" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      "Add anyone who shares this household's money. They choose their own password and 2FA.",
    ),
  ).toBeInTheDocument();
  expect(screen.getByText("Step 4 of 7 — People")).toBeInTheDocument();
  expect(await screen.findByRole("list", { name: "People" })).toHaveTextContent(
    "first.person",
  );
  expect(
    screen.getByRole("button", { name: /skip this step/i }),
  ).toBeInTheDocument();
  // Back to Household: People is not the first step that can be revisited.
  expect(screen.getByRole("button", { name: /^back$/i })).toBeInTheDocument();

  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Add person" }));
  const dialog = await screen.findByRole("dialog", { name: "Add person" });
  await user.type(screen.getByLabelText("Username"), "sam");
  await user.type(
    screen.getByLabelText("Your password"),
    "Correct-horse-battery-2026",
  );
  await user.click(within(dialog).getByRole("button", { name: "Add person" }));
  await user.click(await screen.findByRole("button", { name: "Done" }));
  await vi.waitFor(() =>
    expect(screen.getByRole("list", { name: "People" })).toHaveTextContent(
      "sam",
    ),
  );
  expect(screen.queryByRole("button", { name: /skip this step/i })).toBeNull();
  await user.click(screen.getByRole("button", { name: /^continue$/i }));
  expect(
    await screen.findByRole("heading", { name: /^integrations$/i }),
  ).toBeInTheDocument();
  await vi.waitFor(() =>
    expect(saved).toEqual([
      { encryption: "done", household: "done", people: "done" },
    ]),
  );
});

test("Skip the rest on People saves it done once someone else can sign in", async () => {
  const saved: unknown[] = [];
  const person = {
    id: "1",
    username: "first.person",
    last_login_at: null,
    you: true,
    setup_until: null,
    expired: false,
  };
  server.use(
    ...peopleStepHandlers(saved),
    http.get("/api/v1/household/people", () =>
      HttpResponse.json([
        person,
        {
          ...person,
          id: "2",
          username: "sam",
          you: false,
          setup_until: "2026-11-15T10:00:00Z",
        },
      ]),
    ),
  );
  render(
    <TestProviders>
      <SetupWizard />
    </TestProviders>,
  );
  await screen.findByRole("heading", { name: "Who else signs in?" });
  await vi.waitFor(() =>
    expect(screen.getByRole("list", { name: "People" })).toHaveTextContent(
      "sam",
    ),
  );
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: /skip the rest and review/i }),
  );
  await screen.findByRole("heading", { name: /^review$/i });
  await vi.waitFor(() =>
    expect(saved).toEqual([
      {
        encryption: "done",
        household: "done",
        people: "done",
        integrations: "skipped",
        categories: "skipped",
      },
    ]),
  );
  expect(screen.getByRole("row", { name: /people/i })).not.toHaveTextContent(
    /skipped/i,
  );
});

test("Continue on People with nobody added saves it done: a household of one has nobody to add", async () => {
  const saved: unknown[] = [];
  server.use(...peopleStepHandlers(saved));
  render(
    <TestProviders>
      <SetupWizard />
    </TestProviders>,
  );
  await screen.findByRole("heading", { name: "Who else signs in?" });
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: /^continue$/i }));
  await screen.findByRole("heading", { name: /^integrations$/i });
  await vi.waitFor(() =>
    expect(saved).toEqual([
      { encryption: "done", household: "done", people: "done" },
    ]),
  );
  await user.click(
    screen.getByRole("button", { name: /skip the rest and review/i }),
  );
  await screen.findByRole("heading", { name: /^review$/i });
  expect(screen.getByRole("row", { name: /people/i })).not.toHaveTextContent(
    /skipped/i,
  );
});

test("Skip on People saves it skipped, and Review lists it", async () => {
  const saved: unknown[] = [];
  server.use(...peopleStepHandlers(saved));
  render(
    <TestProviders>
      <SetupWizard />
    </TestProviders>,
  );
  await screen.findByRole("heading", { name: "Who else signs in?" });
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: /skip this step/i }),
  );
  await screen.findByRole("heading", { name: /^integrations$/i });
  await vi.waitFor(() =>
    expect(saved).toEqual([
      { encryption: "done", household: "done", people: "skipped" },
    ]),
  );
  await user.click(
    screen.getByRole("button", { name: /skip the rest and review/i }),
  );
  await screen.findByRole("heading", { name: /^review$/i });
  expect(screen.getByRole("row", { name: /people/i })).toHaveTextContent(
    /skipped/i,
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
          totp_enabled: true,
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
          people: "skipped",
        },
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

test("the CoinGecko guide opens on the Integrations step too, and closes when the wizard moves on", async () => {
  server.use(
    http.get("/api/v1/setup/status", () =>
      HttpResponse.json({ needs_bootstrap: false, setup_completed: false }),
    ),
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "dave",
          totp_enabled: true,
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
          people: "skipped",
        },
      }),
    ),
    http.put("/api/v1/setup/progress", () => HttpResponse.json({})),
    http.get("/api/v1/settings/schema", () =>
      HttpResponse.json([
        {
          key: "pricing.coingecko.api_key",
          type: "string",
          is_secret: true,
          group: "pricing",
          label_key: "settings.pricing.coingecko",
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
      name: "Set up CoinGecko: step by step",
    }),
  );
  const panel = () =>
    screen.queryByRole("complementary", { name: "Set up CoinGecko" });
  expect(panel()).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: /skip this step/i }));
  expect(
    await screen.findByRole("heading", { name: /^categories$/i }),
  ).toBeInTheDocument();
  expect(panel()).not.toBeInTheDocument();
});

// A fresh install: no login, so no session and no household to read.
function freshInstall() {
  server.use(
    http.get("/api/v1/setup/status", () =>
      HttpResponse.json({ needs_bootstrap: true, setup_completed: false }),
    ),
  );
}

const KEY = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
const NAME = "finpanel-auto-20261019-030000-000001.sql.enc";
const TOKEN = "fresh-setup-token";

describe("a fresh install's first screen", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("asks how to start, with no stepper and no step count", async () => {
    freshInstall();
    render(
      <TestProviders>
        <SetupWizard />
      </TestProviders>,
    );
    expect(
      await screen.findByRole("heading", { name: "How do you want to start?" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Start a new finpanel, or bring back one you had from its backup.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/step 1 of 7/i)).toBeNull();
    expect(screen.queryByRole("list", { name: "Setup progress" })).toBeNull();
    // "New" first, and the context's one primary; the restore is secondary.
    const buttons = screen
      .getAllByRole("button")
      .filter((b) => /finpanel$|backup$/.test(b.textContent ?? ""));
    expect(buttons.map((b) => b.textContent)).toEqual([
      "Set up a new finpanel",
      "Restore from a backup",
    ]);
    expect(
      screen.getByRole("heading", { name: "A new finpanel" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "A finpanel you had before" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /You need the backup's two files and your encryption key\./,
      ),
    ).toBeInTheDocument();
    expect(document.title).toBe("Setup — finpanel");
  });

  test("a new setup shows the steps, and Back before the account exists returns to the choice", async () => {
    freshInstall();
    render(
      <TestProviders>
        <SetupWizard />
      </TestProviders>,
    );
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Set up a new finpanel" }),
    );
    const heading = await screen.findByRole("heading", {
      name: "Create your account",
    });
    await vi.waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByText("Step 1 of 7 — Account")).toBeInTheDocument();
    expect(
      screen.getByRole("list", { name: "Setup progress" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back" }));
    const again = await screen.findByRole("button", {
      name: "Set up a new finpanel",
    });
    expect(again).toHaveFocus();
    expect(screen.queryByText(/step 1 of 7/i)).toBeNull();
  });

  test("from the moment the account is being made, the account step offers no way back", async () => {
    let bootstrapped = false;
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    server.use(
      http.get("/api/v1/setup/status", () =>
        HttpResponse.json({
          needs_bootstrap: !bootstrapped,
          setup_completed: false,
        }),
      ),
      http.post("/api/v1/setup/bootstrap", async () => {
        await held;
        bootstrapped = true;
        return HttpResponse.json({ status: "ok" });
      }),
    );
    render(
      <TestProviders>
        <SetupWizard />
      </TestProviders>,
    );
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Set up a new finpanel" }),
    );
    await screen.findByRole("heading", { name: "Create your account" });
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
    expect(screen.getByRole("button", { name: "Back" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /set password/i }));
    // Leaving now would hide a login that is about to exist.
    await vi.waitFor(() =>
      expect(screen.queryByRole("button", { name: "Back" })).toBeNull(),
    );
    release();
    expect(
      await screen.findByRole("button", { name: /^continue$/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  test("the restore asks for the files, the key and the setup token, and Back returns to the choice", async () => {
    freshInstall();
    render(
      <TestProviders>
        <SetupWizard />
      </TestProviders>,
    );
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Restore from a backup" }),
    );
    const heading = screen.getByRole("heading", {
      name: "Restore from a backup",
    });
    expect(heading).toHaveFocus();
    expect(
      screen.getByText(
        /If this finpanel already holds data, the backup replaces it/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("group", { name: "Backup files" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Encryption key")).toBeInTheDocument();
    expect(screen.getByLabelText("Setup token")).toBeInTheDocument();
    expect(screen.queryByLabelText("Your password")).toBeNull();
    expect(screen.queryByText(/replace everything/i)).toBeNull();
    // The key help is the form's own disclosure, not a loose paragraph.
    expect(screen.getByText("Where do I find my key?")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Restore this backup" }),
    ).toBeInTheDocument();
    // Not a wizard step: no stepper, no step count, and the tab says what the page is.
    expect(screen.queryByRole("list", { name: "Setup progress" })).toBeNull();
    expect(screen.queryByText(/step 1 of 7/i)).toBeNull();
    expect(document.title).toBe("Restore from a backup — finpanel");

    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(
      await screen.findByRole("button", { name: "Restore from a backup" }),
    ).toHaveFocus();
    expect(document.title).toBe("Setup — finpanel");
  });

  async function startRestore(queryClient?: QueryClient) {
    installFakeXhr();
    freshInstall();
    const navigate = vi.fn();
    render(
      <TestProviders navigate={navigate} queryClient={queryClient}>
        <SetupWizard />
      </TestProviders>,
    );
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Restore from a backup" }),
    );
    await user.upload(
      screen.getByLabelText("Backup files", { selector: "input" }),
      [
        new File(["Salted__"], NAME),
        new File(["a".repeat(64)], `${NAME}.hmac`),
      ],
    );
    await user.type(screen.getByLabelText("Encryption key"), KEY);
    await user.type(screen.getByLabelText("Setup token"), TOKEN);
    await user.click(
      screen.getByRole("button", { name: "Restore this backup" }),
    );
    await sentXhr();
    return { navigate, xhr: FakeXhr.last! };
  }

  test("a restore from the first screen sends the token as a header only, then opens the restarting page", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    // Every query's key and data, as the cache sees them, for the whole test: the cache is
    // cleared before the restarting page opens, so a look at the end would prove nothing.
    const cached: string[] = [];
    const unsubscribe = queryClient.getQueryCache().subscribe(({ query }) => {
      cached.push(JSON.stringify([query.queryKey, query.state.data]));
    });
    const { navigate, xhr } = await startRestore(queryClient);
    expect(new URL(xhr.url, "http://x").pathname).toBe("/api/v1/setup/restore");
    expect(xhr.headers["X-Setup-Token"]).toBe(TOKEN);
    const form = xhr.body as FormData;
    expect([...form.keys()].sort()).toEqual(["backup", "key", "sidecar"]);
    expect(xhr.url).not.toContain(TOKEN);
    xhr.finishUpload();
    xhr.respond(202, {
      state: "restarting",
      key_source: "generated",
      boot_id: "b1",
    });
    await vi.waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        to: "/restarting",
        search: { state: "restarting", boot: "b1", via: "setup" },
        replace: true,
      }),
    );
    unsubscribe();
    // The token lives in the form's state only: never stored, cached or put in a URL.
    expect(cached.length).toBeGreaterThan(0);
    const stored = [
      ...Object.values(localStorage),
      ...Object.values(sessionStorage),
      ...cached,
      JSON.stringify(navigate.mock.calls),
    ].join(" ");
    expect(stored).not.toContain(TOKEN);
  });

  test("a restart_required answer opens the page that says how to finish", async () => {
    const { navigate, xhr } = await startRestore();
    xhr.finishUpload();
    xhr.respond(202, {
      state: "restart_required",
      key_source: "env",
      boot_id: "b1",
    });
    await vi.waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        to: "/restarting",
        search: { state: "required", boot: "b1", via: "setup", source: "env" },
        replace: true,
      }),
    );
  });

  test("an answer lost after the upload opens the page that checks how it ended", async () => {
    const { navigate, xhr } = await startRestore();
    xhr.finishUpload();
    xhr.fail();
    await vi.waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        to: "/restarting",
        search: expect.objectContaining({
          state: "check",
          boot: "b0",
          via: "setup",
          since: expect.any(Number),
        }),
        replace: true,
      }),
    );
  });
});
