import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AccountStep } from "./AccountStep";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { setCsrfToken } from "@/shared/api/client";

function fieldError(labelRe: RegExp) {
  const input = screen.getByLabelText(labelRe);
  const described = input.getAttribute("aria-describedby");
  if (!described) return null;
  return document.getElementById(described);
}

test("client-side rules render under their own fields and block the request", async () => {
  let called = false;
  server.use(
    http.post("/api/v1/setup/bootstrap", () => {
      called = true;
      return HttpResponse.json({ status: "ok" });
    }),
  );
  render(
    <TestProviders>
      <AccountStep onDone={() => {}} />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^username/i), "2D");
  await user.type(screen.getByLabelText(/^password/i), "short");
  await user.type(screen.getByLabelText(/confirm password/i), "different");
  await user.click(screen.getByRole("button", { name: /set password/i }));

  expect(fieldError(/^username/i)).toHaveTextContent(/at least 3 characters/i);
  expect(fieldError(/^password/i)).toHaveTextContent(/at least 12 characters/i);

  // Long enough but missing an uppercase letter: the specific rule is named.
  await user.clear(screen.getByLabelText(/^password/i));
  await user.type(
    screen.getByLabelText(/^password/i),
    "correct-horse-battery-2026",
  );
  await user.click(screen.getByRole("button", { name: /set password/i }));
  expect(fieldError(/^password/i)).toHaveTextContent(/uppercase letter/i);
  expect(fieldError(/confirm password/i)).toHaveTextContent(/do not match/i);
  expect(called).toBe(false);
});

test("username keeps its case and invalid characters are reported", async () => {
  render(
    <TestProviders>
      <AccountStep onDone={() => {}} />
    </TestProviders>,
  );
  const user = userEvent.setup();
  const username = screen.getByLabelText(/^username/i);
  await user.type(username, "Dave Smith");
  expect(username).toHaveValue("Dave Smith");
  // Fill the other fields validly so only the username rule can fail.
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
  expect(fieldError(/^username/i)).toHaveTextContent(/letters, digits/i);
});

test("server-side field errors are placed under the matching field", async () => {
  server.use(
    http.post("/api/v1/setup/bootstrap", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/validation-error",
          title: "Invalid request",
          status: 422,
          detail: "username: String should match pattern",
          errors: [
            { field: "username", message: "String should match pattern" },
          ],
        },
        { status: 422 },
      ),
    ),
  );
  render(
    <TestProviders>
      <AccountStep onDone={() => {}} />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^username/i), "valid.name");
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

  const err = await screen.findByText(/should match pattern/i);
  expect(fieldError(/^username/i)).toBe(err);
  expect(screen.queryByRole("alert", { name: "" })).not.toHaveTextContent(
    /body\./,
  );
  expect(
    within(document.body).queryByText(/body\.username/),
  ).not.toBeInTheDocument();
});

test("rules are checked as soon as a field is left, before any submit", async () => {
  render(
    <TestProviders>
      <AccountStep onDone={() => {}} />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^username/i), "2D");
  await user.tab(); // leave the username field
  expect(fieldError(/^username/i)).toHaveTextContent(/at least 3 characters/i);

  await user.type(screen.getByLabelText(/^password/i), "Correct-horse-battery");
  await user.tab(); // leave the password field
  expect(fieldError(/^password/i)).toHaveTextContent(/digit/i);

  // Fixing the value clears the message live once the field has been touched.
  await user.type(screen.getByLabelText(/^username/i), "ave");
  expect(fieldError(/^username/i)).toBeNull();
});

test("a server error with no message still says which HTTP status came back", async () => {
  server.use(
    http.post(
      "/api/v1/setup/bootstrap",
      () => new Response(null, { status: 500 }),
    ),
  );
  render(
    <TestProviders>
      <AccountStep onDone={() => {}} />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^username/i), "valid.name");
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
    await screen.findByText(/^Something went wrong \(HTTP 500\)\. Try again\./),
  ).toBeInTheDocument();
});

test("a restore running on this finpanel says no login was made and what comes next, never 'reload this page'", async () => {
  server.use(
    http.post("/api/v1/setup/bootstrap", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/conflict",
          title: "Conflict",
          status: 409,
          detail:
            "A backup is being restored on this finpanel. Wait for it to finish, then reload this page.",
          reason: "running",
        },
        {
          status: 409,
          headers: { "Content-Type": "application/problem+json" },
        },
      ),
    ),
  );
  render(
    <TestProviders>
      <AccountStep onDone={() => {}} />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^username/i), "valid.name");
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
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(
    "A backup is being restored on this finpanel, so no login was made. When it finishes, sign in with the login from the backup.",
  );
  expect(alert).not.toHaveTextContent(/reload/i);
  // Once the restore has finished, sign-in is where that login works.
  expect(within(alert).getByRole("link", { name: "Sign in" })).toHaveAttribute(
    "href",
    "/login",
  );
});

test("the setup token's hint and refusal name finpanel's api log", async () => {
  server.use(
    http.post("/api/v1/setup/bootstrap", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/forbidden",
          title: "Forbidden",
          status: 403,
          detail: "Setup token required",
        },
        {
          status: 403,
          headers: { "Content-Type": "application/problem+json" },
        },
      ),
    ),
  );
  render(
    <TestProviders>
      <AccountStep onDone={() => {}} />
    </TestProviders>,
  );
  expect(
    screen.getByText(
      "Printed in finpanel's api log when it started: docker compose logs api",
    ),
  ).toBeInTheDocument();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^username/i), "valid.name");
  await user.type(
    screen.getByLabelText(/^password/i),
    "Correct-horse-battery-2026",
  );
  await user.type(
    screen.getByLabelText(/confirm password/i),
    "Correct-horse-battery-2026",
  );
  await user.type(screen.getByLabelText(/setup token/i), "wrong");
  await user.click(screen.getByRole("button", { name: /set password/i }));
  expect(
    await screen.findByText(
      "That setup token is not right. It is in finpanel's api log (docker compose logs api) and in the api container at /data/bootstrap-token.",
    ),
  ).toBeInTheDocument();
});

const URI = "otpauth://totp/finpanel:a?secret=JBSWY3DPEHPK3PXP&issuer=finpanel";

/** Bootstrap, then a session whose 2FA turns on once a code is confirmed. As the api does,
 *  a write without the session's CSRF token is refused. */
function accountServer() {
  let totp = false;
  // No token from an earlier test: only this session's read hands one over.
  setCsrfToken(null);
  const csrfMissing = (request: Request) =>
    request.headers.get("X-CSRF-Token") !== "t"
      ? HttpResponse.json(
          {
            type: "https://finpanel.dev/problems/forbidden",
            title: "Forbidden",
            status: 403,
            detail: "Missing or invalid CSRF token",
          },
          {
            status: 403,
            headers: { "Content-Type": "application/problem+json" },
          },
        )
      : null;
  server.use(
    http.post("/api/v1/setup/bootstrap", () =>
      HttpResponse.json({ status: "ok" }),
    ),
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "first.person",
          totp_enabled: totp,
          setup_completed: false,
        },
        csrf_token: "t",
      }),
    ),
    http.post(
      "/api/v1/auth/totp/enroll",
      ({ request }) =>
        csrfMissing(request) ?? HttpResponse.json({ otpauth_uri: URI }),
    ),
    http.post("/api/v1/auth/totp/confirm", ({ request }) => {
      const refused = csrfMissing(request);
      if (refused) return refused;
      totp = true;
      return HttpResponse.json({ recovery_codes: ["aaaa-1111", "bbbb-2222"] });
    }),
  );
}

async function createAccount(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/^username/i), "first.person");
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
}

test("the intro says two-factor authentication comes next", () => {
  render(
    <TestProviders>
      <AccountStep onDone={() => {}} />
    </TestProviders>,
  );
  expect(
    screen.getByText(
      "This password protects everything stored here. Two-factor authentication comes next.",
    ),
  ).toBeInTheDocument();
});

test("2FA is part of making the account: open at once, and Continue waits for the saved recovery codes", async () => {
  accountServer();
  const onDone = vi.fn();
  render(
    <TestProviders>
      <AccountStep onDone={onDone} />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await createAccount(user);
  expect(
    await screen.findByRole("heading", {
      name: "Account created — you're signed in as first.person",
    }),
  ).toBeInTheDocument();
  // Not tucked away behind a disclosure: the QR code is asked for at once.
  expect(document.querySelector("details")).toBeNull();
  const section = screen.getByRole("region", {
    name: "Set up two-factor authentication",
  });
  expect(await within(section).findByTestId("totp-secret")).toHaveTextContent(
    "JBSWY3DPEHPK3PXP",
  );
  const next = screen.getByRole("button", { name: "Continue" });
  expect(next).toBeDisabled();
  expect(next).toHaveAccessibleDescription(
    "Finish two-factor setup to continue.",
  );
  await user.type(
    within(section).getByLabelText("Authentication code"),
    "123456",
  );
  await user.click(within(section).getByRole("button", { name: "Confirm" }));
  await within(section).findAllByTestId("recovery-code");
  // 2FA is on now, but the codes haven't been saved yet: still no way on, and the
  // recovery codes' own Done is not a second way forward.
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  expect(
    within(section).queryByRole("button", { name: "Done" }),
  ).not.toBeInTheDocument();
  await user.click(
    within(section).getByRole("checkbox", { name: "I have saved these codes" }),
  );
  await vi.waitFor(() =>
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled(),
  );
  expect(
    screen.queryByText("Finish two-factor setup to continue."),
  ).not.toBeInTheDocument();
  // The codes stay on screen until the person moves on.
  expect(within(section).getAllByTestId("recovery-code")).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "Continue" }));
  expect(onDone).toHaveBeenCalledTimes(1);
});

test("an account made before a reload reopens on its 2FA section", async () => {
  accountServer();
  render(
    <TestProviders>
      <AccountStep onDone={() => {}} createdAs="first.person" />
    </TestProviders>,
  );
  expect(
    screen.getByRole("heading", {
      name: "Account created — you're signed in as first.person",
    }),
  ).toBeInTheDocument();
  expect(screen.queryByLabelText(/^username/i)).not.toBeInTheDocument();
  expect(await screen.findByTestId("totp-secret")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
});
