import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AccountStep } from "./AccountStep";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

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
