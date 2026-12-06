import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, useMutation, useQuery } from "@tanstack/react-query";
import { SessionGate } from "@/app/SessionUnavailable";
import { AuthGuard } from "@/app/AuthGuard";
import { FinishSignInGate } from "./FinishSignInGate";
import { api, unwrap } from "@/shared/api/client";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse, problem } from "@/test/server";

const OTPAUTH =
  "otpauth://totp/finpanel:pat?secret=JBSWY3DPEHPK3PXP&issuer=finpanel";
const CODES = ["aaaa-1111", "bbbb-2222"];
const TEMPORARY = "Temp-Password-2026!";
const STRONG = "Plum-Orbit-Cascade-71!";

type User = {
  must_change_password: boolean;
  totp_enabled: boolean;
  setup_completed?: boolean;
};

/** A server whose session follows what the first sign-in has done so far. */
function serve(initial: User) {
  const state = { ...initial, signedIn: true, expired: false };
  const calls = { password: [] as unknown[], enroll: 0, logout: 0 };
  server.use(
    http.get("/api/v1/auth/session", () =>
      state.expired
        ? problem(401, "sign-in-expired")
        : state.signedIn
          ? HttpResponse.json({
              user: {
                id: "u1",
                username: "pat",
                setup_completed: true,
                ...state,
              },
              csrf_token: "t",
            })
          : problem(401, "unauthorized"),
    ),
    http.post("/api/v1/auth/password", async ({ request }) => {
      const body = (await request.json()) as { current_password: string };
      calls.password.push(body);
      if (body.current_password !== TEMPORARY)
        return problem(400, "bad-request", "Invalid current password");
      state.must_change_password = false;
      return new HttpResponse(null, { status: 204 });
    }),
    http.post("/api/v1/auth/totp/enroll", () => {
      calls.enroll += 1;
      return HttpResponse.json({ otpauth_uri: OTPAUTH });
    }),
    http.post("/api/v1/auth/totp/confirm", () => {
      state.totp_enabled = true;
      return HttpResponse.json({ recovery_codes: CODES });
    }),
    http.post("/api/v1/auth/logout", () => {
      calls.logout += 1;
      state.signedIn = false;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return { state, calls };
}

/** The signed-in shell as the router mounts it: the gate above the layout, the guard inside. */
function Shell({ children }: { children?: React.ReactNode }) {
  return (
    <SessionGate>
      <nav aria-label="Main">shell</nav>
      <AuthGuard pathname="/">
        <p>the page</p>
        {children}
      </AuthGuard>
    </SessionGate>
  );
}

test("a temporary password: Choose your password, then 2FA, then the page", async () => {
  const { calls } = serve({ must_change_password: true, totp_enabled: false });
  const navigate = vi.fn();
  render(
    <TestProviders navigate={navigate}>
      <Shell />
    </TestProviders>,
  );
  const user = userEvent.setup();
  expect(
    await screen.findByRole("heading", { name: "Choose your password" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Step 1 of 2 · Signed in as pat"),
  ).toBeInTheDocument();
  // The app's shell stays out of it: nothing behind can be reached yet.
  expect(screen.queryByText("shell")).not.toBeInTheDocument();
  expect(screen.queryByText("the page")).not.toBeInTheDocument();
  // The same strength meter as everywhere else.
  expect(screen.getByTestId("password-strength")).toBeInTheDocument();

  await user.type(screen.getByLabelText("Temporary password"), TEMPORARY);
  await user.type(screen.getByLabelText("New password"), STRONG);
  await user.type(screen.getByLabelText("Confirm new password"), STRONG);
  await user.click(screen.getByRole("button", { name: "Save password" }));

  expect(
    await screen.findByRole("heading", {
      name: "Set up two-factor authentication",
    }),
  ).toBeInTheDocument();
  expect(calls.password).toEqual([
    { current_password: TEMPORARY, new_password: STRONG },
  ]);
  expect(screen.getByText("Step 2 of 2")).toBeInTheDocument();
  expect(
    screen.getByText(
      "Everyone signs in with a code from an authenticator app.",
    ),
  ).toBeInTheDocument();
  // The QR is asked for at once: no Enable button, no "Not enabled" badge.
  expect(await screen.findByTestId("totp-secret")).toHaveTextContent(
    "JBSWY3DPEHPK3PXP",
  );
  expect(calls.enroll).toBe(1);
  expect(screen.queryByText("Not enabled")).not.toBeInTheDocument();

  await user.type(screen.getByLabelText("Authentication code"), "123456");
  await user.click(screen.getByRole("button", { name: "Confirm" }));
  expect(await screen.findAllByTestId("recovery-code")).toHaveLength(2);
  // The session now says 2FA is on, but the codes stay on screen until they are saved.
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByText("the page")).not.toBeInTheDocument();
  const open = screen.getByRole("button", { name: "Open finpanel" });
  expect(open).toBeDisabled();
  await user.click(
    screen.getByRole("checkbox", { name: "I have saved these codes" }),
  );
  await user.click(open);
  expect(await screen.findByText("the page")).toBeInTheDocument();
  expect(navigate).toHaveBeenCalledWith({ to: "/" });
  expect(screen.queryByRole("heading", { name: /two-factor/i })).toBeNull();
});

test("an account without 2FA sees only the 2FA step, with its own intro and no step line", async () => {
  serve({ must_change_password: false, totp_enabled: false });
  render(
    <TestProviders>
      <Shell />
    </TestProviders>,
  );
  expect(
    await screen.findByRole("heading", {
      name: "Set up two-factor authentication",
    }),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      "finpanel now asks everyone for a code from an authenticator app. Set it up to continue.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByText(/Step \d of 2/)).not.toBeInTheDocument();
  expect(screen.queryByText("Choose your password")).not.toBeInTheDocument();
  expect(await screen.findByTestId("totp-secret")).toBeInTheDocument();
});

test("the temporary password must be right, and the new one must differ from it", async () => {
  serve({ must_change_password: true, totp_enabled: false });
  render(
    <TestProviders>
      <Shell />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: "Choose your password" });
  const temporary = screen.getByLabelText("Temporary password");
  const next = screen.getByLabelText("New password");
  await user.type(temporary, STRONG);
  await user.type(next, STRONG);
  await user.type(screen.getByLabelText("Confirm new password"), STRONG);
  await user.click(screen.getByRole("button", { name: "Save password" }));
  expect(
    await screen.findByText(
      "Choose a password different from the temporary one.",
    ),
  ).toBeInTheDocument();

  await user.clear(temporary);
  await user.type(temporary, "Not-The-Temp-2026!");
  await user.click(screen.getByRole("button", { name: "Save password" }));
  expect(
    await screen.findByText("That isn't the temporary password."),
  ).toBeInTheDocument();
  expect(temporary).toHaveAccessibleDescription(
    "That isn't the temporary password.",
  );
  // Still on the first step.
  expect(
    screen.getByRole("heading", { name: "Choose your password" }),
  ).toBeInTheDocument();
});

test("Log out stays available and ends the session", async () => {
  const { calls } = serve({ must_change_password: true, totp_enabled: false });
  const navigate = vi.fn();
  render(
    <TestProviders navigate={navigate}>
      <Shell />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: "Choose your password" });
  await user.click(screen.getByRole("button", { name: "Log out" }));
  await waitFor(() => expect(calls.logout).toBe(1));
  await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: "/login" }));
});

test("a first sign-in that runs out mid-way signs out and lands on sign-in with the expired note", async () => {
  const { state, calls } = serve({
    must_change_password: true,
    totp_enabled: false,
  });
  server.use(
    http.post("/api/v1/auth/password", () => {
      state.expired = true;
      return problem(401, "sign-in-expired");
    }),
  );
  const navigate = vi.fn();
  render(
    <TestProviders navigate={navigate}>
      <Shell />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: "Choose your password" });
  await user.type(screen.getByLabelText("Temporary password"), TEMPORARY);
  await user.type(screen.getByLabelText("New password"), STRONG);
  await user.type(screen.getByLabelText("Confirm new password"), STRONG);
  await user.click(screen.getByRole("button", { name: "Save password" }));
  await waitFor(() =>
    expect(navigate).toHaveBeenCalledWith({
      to: "/login",
      search: { expired: 1 },
    }),
  );
  expect(calls.logout).toBe(1);
});

/** A page reading something a limited session may not. */
function Reader() {
  const q = useQuery({
    queryKey: ["something"],
    queryFn: async () => unwrap(await api.GET("/household")),
  });
  return <p>{q.isError ? "read failed" : "reading"}</p>;
}

test("a 403 sign-in-unfinished from any read brings the first sign-in back", async () => {
  const { state } = serve({ must_change_password: false, totp_enabled: true });
  server.use(
    http.get("/api/v1/household", () => {
      // Someone reset this person's sign-in while the page was open.
      state.must_change_password = true;
      state.totp_enabled = false;
      return problem(403, "sign-in-unfinished");
    }),
  );
  render(
    <TestProviders>
      <Shell>
        <Reader />
      </Shell>
    </TestProviders>,
  );
  const heading = await screen.findByRole("heading", {
    name: "Choose your password",
  });
  expect(heading).toBeInTheDocument();
  expect(screen.queryByText("the page")).not.toBeInTheDocument();
  expect(within(document.body).queryByText("read failed")).toBeNull();
});

/** A page that asks for the password again, as Security's Change password does. */
function Rechecker() {
  const m = useMutation({
    mutationFn: async () => {
      await api.POST("/auth/password", {
        body: { current_password: "wrong", new_password: STRONG },
      });
    },
  });
  return (
    <button type="button" onClick={() => m.mutate()}>
      Change it
    </button>
  );
}

test("a session the server signed out (too many wrong passwords) goes to sign-in at once", async () => {
  const { state } = serve({ must_change_password: false, totp_enabled: true });
  server.use(
    http.post("/api/v1/auth/password", () => {
      state.signedIn = false;
      return problem(
        401,
        "session-ended",
        "Too many wrong passwords: this browser was signed out. Sign in again.",
      );
    }),
  );
  const navigate = vi.fn();
  render(
    <TestProviders navigate={navigate}>
      <Shell>
        <Rechecker />
      </Shell>
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Change it" }));
  await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: "/login" }));
});

test("once the first sign-in is done, the app keeps neither password, the 2FA secret nor the recovery codes", async () => {
  serve({ must_change_password: true, totp_enabled: false });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <TestProviders queryClient={queryClient}>
      <Shell />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: "Choose your password" });
  await user.type(screen.getByLabelText("Temporary password"), TEMPORARY);
  await user.type(screen.getByLabelText("New password"), STRONG);
  await user.type(screen.getByLabelText("Confirm new password"), STRONG);
  await user.click(screen.getByRole("button", { name: "Save password" }));
  await user.type(
    await screen.findByLabelText("Authentication code"),
    "123456",
  );
  await user.click(screen.getByRole("button", { name: "Confirm" }));
  await user.click(
    await screen.findByRole("checkbox", { name: "I have saved these codes" }),
  );
  await user.click(screen.getByRole("button", { name: "Open finpanel" }));
  await screen.findByText("the page");
  await vi.waitFor(() => {
    const text = JSON.stringify(
      queryClient
        .getMutationCache()
        .getAll()
        .map((m) => [m.state.variables, m.state.data]),
    );
    for (const secret of [TEMPORARY, STRONG, "JBSWY3DPEHPK3PXP", ...CODES])
      expect(text).not.toContain(secret);
  });
});

test("on /setup before setup is finished, a temporary password still gets the first sign-in's screens", async () => {
  serve({
    must_change_password: true,
    totp_enabled: false,
    setup_completed: false,
  });
  render(
    <TestProviders>
      <FinishSignInGate inSetup>
        <p>the wizard</p>
      </FinishSignInGate>
    </TestProviders>,
  );
  expect(
    await screen.findByRole("heading", { name: "Choose your password" }),
  ).toBeInTheDocument();
  expect(screen.queryByText("the wizard")).not.toBeInTheDocument();
});

test("on /setup before setup is finished, the first account without 2FA stays in the wizard, which sets it up", async () => {
  serve({
    must_change_password: false,
    totp_enabled: false,
    setup_completed: false,
  });
  render(
    <TestProviders>
      <FinishSignInGate inSetup>
        <p>the wizard</p>
      </FinishSignInGate>
    </TestProviders>,
  );
  expect(await screen.findByText("the wizard")).toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: /two-factor/i }),
  ).not.toBeInTheDocument();
});

test("2FA already on: once the password is saved, Open finpanel follows, with no 2FA step", async () => {
  const { calls } = serve({ must_change_password: true, totp_enabled: true });
  const navigate = vi.fn();
  render(
    <TestProviders navigate={navigate}>
      <Shell />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: "Choose your password" });
  await user.type(screen.getByLabelText("Temporary password"), TEMPORARY);
  await user.type(screen.getByLabelText("New password"), STRONG);
  await user.type(screen.getByLabelText("Confirm new password"), STRONG);
  await user.click(screen.getByRole("button", { name: "Save password" }));
  expect(
    await screen.findByRole("heading", { name: "Password saved" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Two-factor authentication is already on for pat."),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: /two-factor/i }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("the page")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Open finpanel" }));
  expect(await screen.findByText("the page")).toBeInTheDocument();
  expect(navigate).toHaveBeenCalledWith({ to: "/" });
  expect(calls.enroll).toBe(0);
});
