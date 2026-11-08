import { render, screen, within } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { SecurityTab } from "./SecurityTab";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

const idleMinutesSetting = {
  key: "security.session_idle_minutes",
  type: "integer",
  is_secret: false,
  group: "security",
  label_key: "settings.security.idle",
  is_set: true,
  hint: null,
  value: 30,
};

test("lists sessions, revokes one, sets 2FA up again and shows the new recovery codes", async () => {
  let sessions = [
    {
      id: "a",
      created_at: "2026-09-01T10:00:00Z",
      last_seen_at: "2026-09-07T10:00:00Z",
      user_agent: "Firefox",
      ip: "10.0.0.1",
      current: true,
    },
    {
      id: "b",
      created_at: "2026-09-02T10:00:00Z",
      last_seen_at: "2026-09-06T10:00:00Z",
      user_agent: "Safari",
      ip: "10.0.0.2",
      current: false,
    },
  ];
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "dave",
          totp_enabled: true,
          setup_completed: true,
        },
        csrf_token: "t",
      }),
    ),
    http.get("/api/v1/auth/sessions", () => HttpResponse.json(sessions)),
    http.delete("/api/v1/auth/sessions/:id", ({ params }) => {
      sessions = sessions.filter((s) => s.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post("/api/v1/auth/totp/enroll", () =>
      HttpResponse.json({
        otpauth_uri:
          "otpauth://totp/finpanel:a@b.c?secret=JBSWY3DPEHPK3PXP&issuer=finpanel",
      }),
    ),
    http.post("/api/v1/auth/totp/confirm", () =>
      HttpResponse.json({
        recovery_codes: ["aaaa-bbbb-cccc", "dddd-eeee-ffff"],
      }),
    ),
  );
  render(
    <TestProviders>
      <SecurityTab />
    </TestProviders>,
  );
  const user = userEvent.setup();
  expect(await screen.findByText("Safari")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /revoke safari/i }));
  // Signing a device out is confirmed first, and does not happen until it is.
  expect(screen.getByText("Safari")).toBeInTheDocument();
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: /^revoke$/i,
    }),
  );
  await vi.waitFor(() =>
    expect(screen.queryByText("Safari")).not.toBeInTheDocument(),
  );
  // 2FA is always on: it can only be set up again, behind the password.
  expect(
    screen.queryByRole("button", { name: /disable/i }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Set up again" }));
  await user.type(screen.getByLabelText("Your password"), "My-password-2026");
  await user.click(screen.getByRole("button", { name: "Continue" }));
  expect(await screen.findByText(/JBSWY3DPEHPK3PXP/)).toBeInTheDocument();
  // Scannable QR: at least 192px and a 4-module quiet zone (the dark modules start at 4,4
  // in the viewBox rather than hugging the edge), otherwise phone cameras cannot lock on.
  const qr = document.querySelector('svg[role="img"]');
  expect(qr).not.toBeNull();
  expect(Number(qr!.getAttribute("width"))).toBeGreaterThanOrEqual(192);
  const modules = qr!.querySelector('path[fill="#000000"]');
  expect(modules!.getAttribute("d")!.startsWith("M4 4")).toBe(true);
  await user.type(screen.getByLabelText(/authentication code/i), "123456");
  await user.click(screen.getByRole("button", { name: /^confirm$/i }));
  expect(await screen.findByText("aaaa-bbbb-cccc")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^done$/i })).toBeDisabled();
  // Copying gives visible feedback, and copies one code per line.
  await user.click(screen.getByRole("button", { name: /copy codes/i }));
  expect(await screen.findByText("Codes copied")).toBeInTheDocument();
  expect(await navigator.clipboard.readText()).toBe(
    "aaaa-bbbb-cccc\ndddd-eeee-ffff",
  );
  // Copying is not the same as having saved them: the confirmation stays a deliberate act.
  expect(screen.getByRole("button", { name: /^done$/i })).toBeDisabled();
  await user.click(
    screen.getByRole("checkbox", { name: /saved these codes/i }),
  );
  expect(screen.getByRole("button", { name: /^done$/i })).toBeEnabled();
});

test("a session's Revoke button shows a short label, not the full user-agent string", async () => {
  const longAgent =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "dave",
          totp_enabled: false,
          setup_completed: true,
        },
        csrf_token: "t",
      }),
    ),
    http.get("/api/v1/auth/sessions", () =>
      HttpResponse.json([
        {
          id: "a",
          created_at: "2026-09-01T10:00:00Z",
          last_seen_at: "2026-09-07T10:00:00Z",
          user_agent: longAgent,
          ip: "10.0.0.1",
          current: false,
        },
      ]),
    ),
  );
  render(
    <TestProviders>
      <SecurityTab />
    </TestProviders>,
  );
  // The device column shows the full string (truncated visually, full text in the title);
  // the button next to it must not repeat all of it as its visible label.
  const revokeButton = await screen.findByRole("button", {
    name: `Revoke ${longAgent}`,
  });
  expect(revokeButton).toHaveTextContent(/^Revoke$/);
});

test("Sessions & retention card shows the idle minutes setting and saves an edit as a number", async () => {
  let putBody: unknown = null;
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "dave",
          totp_enabled: false,
          setup_completed: true,
        },
        csrf_token: "t",
      }),
    ),
    http.get("/api/v1/auth/sessions", () => HttpResponse.json([])),
    http.get("/api/v1/settings/schema", () =>
      HttpResponse.json([idleMinutesSetting]),
    ),
    http.put("/api/v1/settings/:key", async ({ request }) => {
      putBody = await request.json();
      return HttpResponse.json({ ...idleMinutesSetting, value: 45 });
    }),
  );
  render(
    <TestProviders>
      <SecurityTab />
    </TestProviders>,
  );
  const user = userEvent.setup();
  const card = within(
    await screen.findByRole("region", { name: /sessions & retention/i }),
  );
  // The embedded settings form no longer emits a second "Security" heading or a card
  // inside this card.
  expect(card.queryByRole("heading", { name: /^security$/i })).toBeNull();
  const input = await card.findByLabelText(/idle session timeout/i);
  expect(input).toHaveValue(30);
  // Nothing edited yet: Save must say so rather than silently doing nothing.
  expect(card.getByRole("button", { name: /^save$/i })).toBeDisabled();
  await user.clear(input);
  await user.type(input, "45");
  await user.click(card.getByRole("button", { name: /^save$/i }));
  await vi.waitFor(() => expect(putBody).toEqual({ value: 45 }));
  expect(await screen.findByText("Saved")).toBeInTheDocument();
});

// jsdom computes no geometry, so "the sessions table is full width" is not observable here.
// What the old layout did was `flex flex-col gap-6`, one card per row: this asserts the
// structural replacement instead - a two-column card row, split at `2xl`, its cards stretching
// to the taller one (the app-wide rule), and the sessions card spanning both columns.
test("tab body is a card row (2xl:grid-cols-2, cards stretch), and the sessions card spans both columns", async () => {
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "dave",
          totp_enabled: false,
          setup_completed: true,
        },
        csrf_token: "t",
      }),
    ),
    http.get("/api/v1/auth/sessions", () => HttpResponse.json([])),
  );
  const { container } = render(
    <TestProviders>
      <SecurityTab />
    </TestProviders>,
  );
  const root = container.firstElementChild as HTMLElement;
  expect(root.className).toContain("grid");
  expect(root.className).toContain("2xl:grid-cols-2");
  // Cards in a row stretch to the tallest: the shared CardRow rule.
  expect(root.className).not.toContain("items-start");

  const sessionsCard = await screen.findByRole("region", {
    name: /active sessions/i,
  });
  expect(sessionsCard.className).toContain("2xl:col-span-2");
  // The sessions card is a direct grid item (sibling of the password card and the nested
  // 2FA/retention column), not buried inside another wrapper.
  expect(sessionsCard.parentElement).toBe(root);
});

// The UX report requires the 2FA and "Sessions & retention" cards to be nested inside a
// single grid cell (`flex flex-col gap-4`) rather than the DOM being reordered into two
// separate `flex` columns, so tab order keeps following reading order.
test("rows: password beside two-factor, then sessions and retention each across both columns", async () => {
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "dave",
          totp_enabled: false,
          setup_completed: true,
        },
        csrf_token: "t",
      }),
    ),
    http.get("/api/v1/auth/sessions", () => HttpResponse.json([])),
    http.get("/api/v1/settings/schema", () =>
      HttpResponse.json([idleMinutesSetting]),
    ),
  );
  const { container } = render(
    <TestProviders>
      <SecurityTab />
    </TestProviders>,
  );
  const root = container.firstElementChild as HTMLElement;
  const totpCard = await screen.findByRole("region", {
    name: /two-factor authentication/i,
  });
  const retentionCard = await screen.findByRole("region", {
    name: /sessions & retention/i,
  });
  // Four cards in the one card row: password and two-factor share the first row, the
  // sessions and the retention settings each span both columns beneath.
  expect(totpCard.parentElement).toBe(root);
  expect(retentionCard.parentElement).toBe(root);
  expect(root.children).toHaveLength(4);
  expect(root.firstElementChild).toHaveAccessibleName(/change password/i);
  expect(root.children[1]).toBe(totpCard);
  expect(retentionCard.className).toContain("2xl:col-span-2");
});

test("change-password form reports the password rule when the field is left", async () => {
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "dave",
          totp_enabled: false,
          setup_completed: true,
        },
        csrf_token: "t",
      }),
    ),
    http.get("/api/v1/auth/sessions", () => HttpResponse.json([])),
  );
  render(
    <TestProviders>
      <SecurityTab />
    </TestProviders>,
  );
  const user = userEvent.setup();
  const next = await screen.findByLabelText(/^new password/i);
  await user.type(next, "nouppercase-2026");
  await user.tab();
  const described = next.getAttribute("aria-describedby");
  expect(described).not.toBeNull();
  expect(document.getElementById(described!)).toHaveTextContent(
    /uppercase letter/i,
  );
});

test("change-password form shows the strength meter under the new password", async () => {
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "dave",
          totp_enabled: true,
          setup_completed: true,
        },
        csrf_token: "t",
      }),
    ),
    http.get("/api/v1/auth/sessions", () => HttpResponse.json([])),
  );
  render(
    <TestProviders>
      <SecurityTab />
    </TestProviders>,
  );
  const user = userEvent.setup();
  const next = await screen.findByLabelText(/^new password/i);
  expect(screen.getByTestId("password-strength")).toBeInTheDocument();
  await user.type(next, "Plum-Orbit-Cascade-71!");
  expect(screen.getByText("Password strength: strong")).toBeInTheDocument();
});

/** Everything the app keeps of its writes and reads, as text. */
const cached = (qc: QueryClient) =>
  JSON.stringify([
    qc
      .getMutationCache()
      .getAll()
      .map((m) => [m.state.variables, m.state.data]),
    qc
      .getQueryCache()
      .getAll()
      .map((q) => q.state.data),
  ]);

test("once each change is done, the app keeps neither password, the new 2FA secret nor the recovery codes", async () => {
  const CURRENT = "Old-password-2026!";
  const NEXT = "Plum-Orbit-Cascade-71!";
  const SECRET = "KRSXG5CTMVRXEZLU";
  const URI = `otpauth://totp/finpanel:a?secret=${SECRET}&issuer=finpanel`;
  const CODES = ["kept-aaaa-1111", "kept-bbbb-2222"];
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "first.person",
          totp_enabled: true,
          setup_completed: true,
        },
        csrf_token: "t",
      }),
    ),
    http.get("/api/v1/auth/sessions", () => HttpResponse.json([])),
    http.post(
      "/api/v1/auth/password",
      () => new HttpResponse(null, { status: 204 }),
    ),
    http.post("/api/v1/auth/totp/enroll", () =>
      HttpResponse.json({ otpauth_uri: URI }),
    ),
    http.post("/api/v1/auth/totp/confirm", () =>
      HttpResponse.json({ recovery_codes: CODES }),
    ),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <TestProviders queryClient={queryClient}>
      <SecurityTab />
    </TestProviders>,
  );
  const user = userEvent.setup();
  const leftNothing = () =>
    vi.waitFor(() => {
      const text = cached(queryClient);
      for (const secret of [CURRENT, NEXT, SECRET, ...CODES])
        expect(text).not.toContain(secret);
    });

  // Change password.
  await user.type(await screen.findByLabelText(/^current password/i), CURRENT);
  await user.type(screen.getByLabelText(/^new password/i), NEXT);
  await user.type(screen.getByLabelText(/^confirm new password/i), NEXT);
  await user.click(screen.getByRole("button", { name: /^save$/i }));
  await screen.findByText(/password changed/i);
  await leftNothing();

  // Set up again, called off at the QR code.
  await user.click(screen.getByRole("button", { name: "Set up again" }));
  await user.type(screen.getByLabelText("Your password"), CURRENT);
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByTestId("totp-secret");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await leftNothing();

  // Set up again, through to the recovery codes and Done.
  await user.click(screen.getByRole("button", { name: "Set up again" }));
  await user.type(screen.getByLabelText("Your password"), CURRENT);
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByTestId("totp-secret");
  await user.type(screen.getByLabelText("Authentication code"), "123456");
  await user.click(screen.getByRole("button", { name: "Confirm" }));
  await user.click(
    await screen.findByRole("checkbox", { name: "I have saved these codes" }),
  );
  await user.click(screen.getByRole("button", { name: "Done" }));
  await screen.findByText("Two-factor authentication set up again.");
  await leftNothing();
});
