import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { People } from "./People";
import { TestProviders } from "@/test/providers";
import { problem, server, http, HttpResponse } from "@/test/server";
import type { Person } from "./usePeople";

const PASSWORD = "Correct-horse-battery-2026";

const person = (over: Partial<Person>): Person => ({
  id: "p",
  username: "someone",
  last_login_at: null,
  you: false,
  setup_until: null,
  expired: false,
  ...over,
});

const YOU = person({
  id: "1",
  username: "first.person",
  you: true,
  last_login_at: new Date(Date.now() - 3 * 3600_000).toISOString(),
});
const SAM = person({
  id: "2",
  username: "sam",
  last_login_at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
});
const ALEX = person({
  id: "3",
  username: "alex",
  setup_until: "2026-11-14T10:00:00Z",
});
const ROBIN = person({
  id: "4",
  username: "robin",
  setup_until: "2026-10-01T10:00:00Z",
  expired: true,
});

function peopleHandler(list: () => Person[]) {
  return http.get("/api/v1/household/people", () => HttpResponse.json(list()));
}

function renderPeople() {
  render(
    <TestProviders>
      <People />
    </TestProviders>,
  );
}

const list = () => screen.getByRole("list", { name: "People" });

test("you come first with You, then the others A–Z, each with how far their sign-in got", async () => {
  // The server orders by username: you are not necessarily first.
  server.use(peopleHandler(() => [ALEX, YOU, ROBIN, SAM]));
  renderPeople();
  await screen.findByText("first.person");
  const rows = within(list()).getAllByRole("listitem");
  expect(
    rows.map((r) => within(r).getAllByText(/\S+/)[0]!.textContent),
  ).toEqual(["first.person", "alex", "robin", "sam"]);
  expect(
    screen.getByText(
      "Each has their own password and 2FA, and the same access.",
    ),
  ).toBeInTheDocument();

  const [you, alex, robin, sam] = rows as [
    HTMLElement,
    HTMLElement,
    HTMLElement,
    HTMLElement,
  ];
  expect(within(you).getByText("You")).toBeInTheDocument();
  expect(within(you).getByText(/^Last signed in/)).toBeInTheDocument();
  // Your own row has no actions: the Security tab is yours.
  expect(within(you).queryByRole("button")).toBeNull();

  expect(within(alex).getByText("Not set up yet")).toBeInTheDocument();
  expect(
    within(alex).getByText("Has until 14/11/2026 to finish signing in"),
  ).toBeInTheDocument();

  expect(within(robin).getByText("Expired")).toBeInTheDocument();
  expect(
    within(robin).getByText("Needs a new temporary password"),
  ).toBeInTheDocument();

  const when = within(sam).getByText(/2 days ago/);
  expect(when.tagName).toBe("TIME");
  expect(when).toHaveAttribute("datetime", SAM.last_login_at);
  expect(when).toHaveAttribute("title");
  // Reset first, Remove in the outer slot.
  const actions = within(sam).getAllByRole("button");
  expect(actions.map((b) => b.getAttribute("aria-label"))).toEqual([
    "Reset sign-in for sam",
    "Remove sam",
  ]);
});

test("a list that couldn't be read says so with Try again", async () => {
  let fail = true;
  server.use(
    http.get("/api/v1/household/people", () =>
      fail
        ? problem(500, "internal", "Something broke")
        : HttpResponse.json([YOU]),
    ),
  );
  renderPeople();
  expect(await screen.findByText("Something broke")).toBeInTheDocument();
  fail = false;
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: /retry|try again/i }));
  expect(await screen.findByText("first.person")).toBeInTheDocument();
});

test("Add person checks the username on blur, then shows the temporary password once", async () => {
  let people = [YOU];
  let sent: unknown = null;
  server.use(
    peopleHandler(() => people),
    http.post("/api/v1/auth/people", async ({ request }) => {
      sent = await request.json();
      people = [
        YOU,
        person({
          id: "5",
          username: "sam",
          setup_until: "2026-11-15T10:00:00Z",
        }),
      ];
      return HttpResponse.json(
        {
          person: people[1],
          temporary_password: "tmp-Pass-1234-abcd",
        },
        { status: 201 },
      );
    }),
  );
  renderPeople();
  const user = userEvent.setup();
  const add = await screen.findByRole("button", { name: "Add person" });
  await user.click(add);
  const dialog = await screen.findByRole("dialog", { name: "Add person" });
  const username = within(dialog).getByLabelText("Username");
  expect(username).toHaveFocus();
  expect(username).toHaveAttribute("autocomplete", "off");

  await user.type(username, "ab");
  await user.tab();
  expect(
    within(dialog).getByText("Use at least 3 characters."),
  ).toBeInTheDocument();
  await user.clear(username);
  await user.type(username, " sam ");
  expect(within(dialog).queryByText("Use at least 3 characters.")).toBeNull();

  // An empty password is never sent.
  await user.click(within(dialog).getByRole("button", { name: "Add person" }));
  expect(within(dialog).getByText("Type your password.")).toBeInTheDocument();
  expect(sent).toBeNull();

  const password = within(dialog).getByLabelText("Your password");
  expect(password).toHaveAttribute("autocomplete", "current-password");
  await user.type(password, PASSWORD);
  await user.click(within(dialog).getByRole("button", { name: "Add person" }));

  const panel = await screen.findByRole("dialog", {
    name: "Temporary password for sam",
  });
  expect(sent).toEqual({ username: "sam", password: PASSWORD });
  expect(within(panel).getByText("tmp-Pass-1234-abcd")).toBeInTheDocument();
  expect(
    within(panel).getByRole("button", { name: "Copy temporary password" }),
  ).toHaveFocus();
  expect(
    within(panel).getByText(
      "Hand it to sam yourself. It won't be shown again, and they have 7 days to finish signing in.",
    ),
  ).toBeInTheDocument();
  expect(within(panel).queryByLabelText("Your password")).toBeNull();

  await user.click(within(panel).getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(add).toHaveFocus();
  // The list was read again.
  expect(await within(list()).findByText("sam")).toBeInTheDocument();
});

test("Escape on the temporary password acts as Done, and the password is gone for good", async () => {
  server.use(
    peopleHandler(() => [YOU]),
    http.post("/api/v1/auth/people", () =>
      HttpResponse.json(
        {
          person: person({
            id: "5",
            username: "sam",
            setup_until: "2026-11-15T10:00:00Z",
          }),
          temporary_password: "tmp-Pass-1234-abcd",
        },
        { status: 201 },
      ),
    ),
  );
  renderPeople();
  const user = userEvent.setup();
  const add = await screen.findByRole("button", { name: "Add person" });
  await user.click(add);
  const dialog = await screen.findByRole("dialog", { name: "Add person" });
  await user.type(within(dialog).getByLabelText("Username"), "sam");
  await user.type(within(dialog).getByLabelText("Your password"), PASSWORD);
  await user.click(within(dialog).getByRole("button", { name: "Add person" }));
  const panel = await screen.findByRole("dialog", {
    name: "Temporary password for sam",
  });
  // jsdom has no Escape on a dialog: the browser's own `cancel` event stands in for it.
  fireEvent(panel, new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("tmp-Pass-1234-abcd")).toBeNull();
  // Opening Add again starts empty.
  await user.click(add);
  const again = await screen.findByRole("dialog", { name: "Add person" });
  expect(within(again).getByLabelText("Username")).toHaveValue("");
});

test("Add person: a taken username and a wrong password land under their fields; anything else in the dialog", async () => {
  let answer: () => Response = () =>
    problem(409, "conflict", "That username is taken.");
  server.use(
    peopleHandler(() => [YOU]),
    http.post("/api/v1/auth/people", () => answer()),
  );
  renderPeople();
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Add person" }));
  const dialog = await screen.findByRole("dialog", { name: "Add person" });
  const username = within(dialog).getByLabelText("Username");
  const password = within(dialog).getByLabelText("Your password");
  await user.type(username, "Sam");
  await user.type(password, PASSWORD);
  const submit = within(dialog).getByRole("button", { name: "Add person" });
  await user.click(submit);
  expect(
    await within(dialog).findByText("That username is already in use."),
  ).toBeInTheDocument();
  expect(username).toHaveAttribute("aria-invalid", "true");

  answer = () => problem(403, "forbidden", "Wrong password");
  await user.clear(username);
  await user.type(username, "sam2");
  expect(
    within(dialog).queryByText("That username is already in use."),
  ).toBeNull();
  await user.click(submit);
  expect(
    await within(dialog).findByText("That password isn't right."),
  ).toBeInTheDocument();
  expect(password).toHaveAttribute("aria-invalid", "true");

  // A 403 that isn't the password (a missing CSRF token) is not blamed on it.
  answer = () => problem(403, "forbidden", "Missing or invalid CSRF token");
  await user.type(password, "x");
  expect(within(dialog).queryByText("That password isn't right.")).toBeNull();
  await user.click(submit);
  expect(
    await within(dialog).findByText("Missing or invalid CSRF token"),
  ).toBeInTheDocument();
  expect(within(dialog).queryByText("That password isn't right.")).toBeNull();
});

test("Reset sign-in asks for your password and ends on the new temporary password", async () => {
  let sent: unknown = null;
  server.use(
    peopleHandler(() => [YOU, SAM]),
    http.post("/api/v1/auth/people/2/reset", async ({ request }) => {
      sent = await request.json();
      return HttpResponse.json({
        person: { ...SAM, setup_until: "2026-11-15T10:00:00Z" },
        temporary_password: "new-Temp-9876-wxyz",
      });
    }),
  );
  renderPeople();
  const user = userEvent.setup();
  const reset = await screen.findByRole("button", {
    name: "Reset sign-in for sam",
  });
  await user.click(reset);
  const dialog = await screen.findByRole("dialog", {
    name: "Reset sign-in for sam?",
  });
  expect(
    within(dialog).getByText(
      "They're signed out everywhere, their 2FA is turned off, and they get a new temporary password.",
    ),
  ).toBeInTheDocument();
  const password = within(dialog).getByLabelText("Your password");
  expect(password).toHaveFocus();
  // Cancel left, the action right.
  const buttons = within(dialog)
    .getAllByRole("button")
    .filter((b) => /^(Cancel|Reset sign-in)$/.test(b.textContent ?? ""));
  expect(buttons.map((b) => b.textContent)).toEqual([
    "Cancel",
    "Reset sign-in",
  ]);
  await user.type(password, PASSWORD);
  await user.click(
    within(dialog).getByRole("button", { name: "Reset sign-in" }),
  );
  const panel = await screen.findByRole("dialog", {
    name: "New temporary password for sam",
  });
  expect(sent).toEqual({ password: PASSWORD });
  expect(within(panel).getByText("new-Temp-9876-wxyz")).toBeInTheDocument();
  await user.click(within(panel).getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("Remove is confirmed with your password, then a toast says so and focus goes to Add person", async () => {
  let people = [YOU, SAM];
  let sent: unknown = null;
  server.use(
    peopleHandler(() => people),
    http.post("/api/v1/auth/people/2/remove", async ({ request }) => {
      sent = await request.json();
      people = [YOU];
      return new HttpResponse(null, { status: 204 });
    }),
  );
  renderPeople();
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Remove sam" }));
  const dialog = await screen.findByRole("dialog", { name: "Remove sam?" });
  expect(
    within(dialog).getByText(
      "They're signed out everywhere and can't sign in again. What they entered stays.",
    ),
  ).toBeInTheDocument();
  await user.type(within(dialog).getByLabelText("Your password"), PASSWORD);
  const confirm = within(dialog).getByRole("button", { name: "Remove" });
  expect(confirm).toHaveClass("bg-danger");
  await user.click(confirm);
  expect(await screen.findByText("sam removed.")).toBeInTheDocument();
  expect(sent).toEqual({ password: PASSWORD });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "Add person" })).toHaveFocus();
  await vi.waitFor(() => expect(within(list()).queryByText("sam")).toBeNull());
});

test("Remove: the server's refusal shows in the dialog, a wrong password under the field", async () => {
  let answer = () => problem(403, "forbidden", "Wrong password");
  server.use(
    peopleHandler(() => [YOU, SAM]),
    http.post("/api/v1/auth/people/2/remove", () => answer()),
  );
  renderPeople();
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Remove sam" }));
  const dialog = await screen.findByRole("dialog", { name: "Remove sam?" });
  const password = within(dialog).getByLabelText("Your password");
  await user.type(password, "wrong-one");
  await user.click(within(dialog).getByRole("button", { name: "Remove" }));
  expect(
    await within(dialog).findByText("That password isn't right."),
  ).toBeInTheDocument();

  answer = () => problem(409, "conflict", "The last person can't be removed.");
  await user.clear(password);
  await user.type(password, PASSWORD);
  await user.click(within(dialog).getByRole("button", { name: "Remove" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "The last person can't be removed.",
  );
  // Cancel closes and leaves sam listed, focus back on the row's Remove.
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "Remove sam" })).toHaveFocus();
});

test("someone removed already: the dialog says so and the list is read again", async () => {
  let people = [YOU, SAM];
  server.use(
    peopleHandler(() => people),
    http.post("/api/v1/auth/people/2/reset", () => {
      people = [YOU];
      return problem(404, "not_found", "Person not found");
    }),
  );
  renderPeople();
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: "Reset sign-in for sam" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Reset sign-in for sam?",
  });
  await user.type(within(dialog).getByLabelText("Your password"), PASSWORD);
  await user.click(
    within(dialog).getByRole("button", { name: "Reset sign-in" }),
  );
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Person not found",
  );
  await vi.waitFor(() => expect(within(list()).queryByText("sam")).toBeNull());
});

/** What the app's caches hold, as text: no password may be left in it once a dialog closes. */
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

test("once each dialog has closed, the app keeps neither your password nor a temporary one", async () => {
  const TEMP_ADD = "tmp-Pass-1234-abcd";
  const TEMP_RESET = "new-Temp-9876-wxyz";
  let people = [YOU, SAM];
  server.use(
    peopleHandler(() => people),
    http.post("/api/v1/auth/people", () => {
      people = [YOU, SAM, ALEX];
      return HttpResponse.json(
        { person: ALEX, temporary_password: TEMP_ADD },
        { status: 201 },
      );
    }),
    http.post("/api/v1/auth/people/2/reset", () =>
      HttpResponse.json({ person: SAM, temporary_password: TEMP_RESET }),
    ),
    http.post("/api/v1/auth/people/2/remove", () => {
      people = [YOU, ALEX];
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <TestProviders queryClient={queryClient}>
      <People />
    </TestProviders>,
  );
  const user = userEvent.setup();
  const leftNothing = () =>
    vi.waitFor(() => {
      const text = cached(queryClient);
      for (const secret of [PASSWORD, TEMP_ADD, TEMP_RESET])
        expect(text).not.toContain(secret);
    });

  // Add.
  await user.click(await screen.findByRole("button", { name: "Add person" }));
  let dialog = await screen.findByRole("dialog", { name: "Add person" });
  await user.type(within(dialog).getByLabelText("Username"), "alex");
  await user.type(within(dialog).getByLabelText("Your password"), PASSWORD);
  await user.click(within(dialog).getByRole("button", { name: "Add person" }));
  dialog = await screen.findByRole("dialog", {
    name: "Temporary password for alex",
  });
  await user.click(within(dialog).getByRole("button", { name: "Done" }));
  await leftNothing();

  // Reset sign-in.
  await user.click(
    screen.getByRole("button", { name: "Reset sign-in for sam" }),
  );
  dialog = await screen.findByRole("dialog", {
    name: "Reset sign-in for sam?",
  });
  await user.type(within(dialog).getByLabelText("Your password"), PASSWORD);
  await user.click(
    within(dialog).getByRole("button", { name: "Reset sign-in" }),
  );
  dialog = await screen.findByRole("dialog", {
    name: "New temporary password for sam",
  });
  await user.click(within(dialog).getByRole("button", { name: "Done" }));
  await leftNothing();

  // Remove.
  await user.click(screen.getByRole("button", { name: "Remove sam" }));
  dialog = await screen.findByRole("dialog", { name: "Remove sam?" });
  await user.type(within(dialog).getByLabelText("Your password"), PASSWORD);
  await user.click(within(dialog).getByRole("button", { name: "Remove" }));
  await screen.findByText("sam removed.");
  await leftNothing();
});
