import { act, render, screen, within } from "@testing-library/react";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse, problem } from "@/test/server";
import { Restarting } from "./RestartingPage";
import type { RestartingSearch } from "./search";

const MINUTE = 60_000;
const COMMAND = "docker compose up -d --force-recreate api worker";
const SIGN_IN = { to: "/login", search: { restored: "1" }, replace: true };
const OLD_MACHINE = /disconnect it there: two finpanels sending to one folder/;

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => vi.useRealTimers());

/** /ready answers in turn with these boot ids (null: the proxy's 502), the last one after. */
function serveReady(...answers: (string | null)[]) {
  let calls = 0;
  server.use(
    http.get("/api/v1/ready", () => {
      calls += 1;
      const boot = answers.length > 1 ? answers.shift()! : (answers[0] ?? null);
      return boot === null
        ? new HttpResponse("Bad Gateway", { status: 502 })
        : HttpResponse.json({
            status: "ok",
            database: "ok",
            version: "x",
            boot_id: boot,
          });
    }),
  );
  return () => calls;
}

const signedIn = () =>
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
  );

function show(search: RestartingSearch) {
  const navigate = vi.fn();
  render(
    <TestProviders navigate={navigate}>
      <Restarting search={search} />
    </TestProviders>,
  );
  return navigate;
}

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const live = () =>
  document.querySelector("[aria-live='polite'][aria-atomic='true']")!;

test("restarting: waits for a new api process, then opens sign-in with the restored note", async () => {
  serveReady("old", null, "new");
  const navigate = show({ state: "restarting", boot: "old", via: "admin" });
  const title = screen.getByRole("heading", {
    level: 1,
    name: "finpanel is restarting with your restored data",
  });
  expect(title).toHaveFocus();
  expect(
    screen.getByText("Waiting for finpanel to come back"),
  ).toBeInTheDocument();
  expect(screen.getByText(OLD_MACHINE)).toBeInTheDocument();
  await advance(4000);
  expect(navigate).not.toHaveBeenCalled();
  await advance(2000);
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(SIGN_IN));
  expect(live()).toHaveTextContent("finpanel is back. Opening sign-in.");
});

test("finishing: says the restore needed a restart to finish", async () => {
  serveReady("old");
  show({ state: "finishing", boot: "old", via: "admin" });
  expect(
    screen.getByText(
      "The restore needed a restart to finish, so finpanel is restarting now. This usually takes a minute. Then this page opens sign-in.",
    ),
  ).toBeInTheDocument();
});

test("two minutes without a new process: says to restart finpanel, and keeps polling", async () => {
  const calls = serveReady(null);
  const navigate = show({ state: "restarting", boot: "old", via: "admin" });
  await advance(2 * MINUTE);
  const title = await screen.findByRole("heading", {
    level: 1,
    name: "finpanel hasn't come back yet",
  });
  await vi.waitFor(() => expect(title).toHaveFocus());
  await vi.waitFor(() =>
    expect(live()).toHaveTextContent("finpanel hasn't come back yet"),
  );
  expect(
    screen.getByText(/It's been 2 minutes\. Restart finpanel/),
  ).toBeInTheDocument();
  expect(screen.getByText(COMMAND)).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Copy the command" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      "Not running finpanel with Docker? Stop it and start it again.",
    ),
  ).toBeInTheDocument();
  expect(calls()).toBeGreaterThanOrEqual(60);
  serveReady("new");
  await advance(2000);
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(SIGN_IN));
});

test("required (env): §7's sentence, the .env step, the paused warning and the command; no timeout", async () => {
  serveReady("old");
  const navigate = show({
    state: "required",
    boot: "old",
    via: "admin",
    source: "env",
  });
  expect(
    screen.getByRole("heading", { level: 1, name: "Finish the restore" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      "Restored. finpanel takes its key from FINPANEL_MASTER_KEY: set it to the key you used here and restart finpanel.",
    ),
  ).toBeInTheDocument();
  const steps = within(screen.getByRole("list"));
  expect(
    steps.getByText(
      "In the finpanel folder, open .env and set FINPANEL_MASTER_KEY to the key you pasted here.",
    ),
  ).toBeInTheDocument();
  expect(steps.getByText(COMMAND)).toBeInTheDocument();
  expect(
    screen.getByText(
      "Until finpanel restarts with that key, automatic backups and bank syncs stay paused.",
    ),
  ).toBeInTheDocument();
  expect(screen.getByText("Waiting for the restart")).toBeInTheDocument();
  expect(screen.getByText(OLD_MACHINE)).toBeInTheDocument();
  await advance(3 * MINUTE);
  expect(
    screen.getByRole("heading", { level: 1, name: "Finish the restore" }),
  ).toBeInTheDocument();
  serveReady("new");
  await advance(2000);
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(SIGN_IN));
});

test("required (file): names the key file", () => {
  serveReady("old");
  show({ state: "required", boot: "old", via: "setup", source: "file" });
  expect(
    screen.getByText(
      "Restored. finpanel takes its key from FINPANEL_MASTER_KEY_FILE: put the key you used here in that file and restart finpanel.",
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      "Open the file that FINPANEL_MASTER_KEY_FILE names in .env, and replace what's in it with the key you pasted here.",
    ),
  ).toBeInTheDocument();
});

describe("check: the answer was lost", () => {
  test("(setup) a new process with a login now: the restore went through, so sign-in", async () => {
    serveReady("new");
    server.use(
      http.get("/api/v1/setup/status", () =>
        HttpResponse.json({
          needs_bootstrap: false,
          setup_completed: true,
          bootstrap_token_required: true,
        }),
      ),
    );
    const navigate = show({
      state: "check",
      boot: "old",
      via: "setup",
      since: Date.now(),
    });
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Checking on your restore",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText(OLD_MACHINE)).toBeNull();
    await advance(2000);
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(SIGN_IN));
  });

  test("(admin) a new process, still signed in: the restore didn't go through, and polling stops", async () => {
    const calls = serveReady("new");
    signedIn();
    const navigate = show({
      state: "check",
      boot: "old",
      via: "admin",
      since: Date.now(),
    });
    await advance(2000);
    const title = await screen.findByRole("heading", {
      level: 1,
      name: "The restore didn't go through",
    });
    await vi.waitFor(() => expect(title).toHaveFocus());
    expect(
      screen.getByRole("link", { name: "Back to Backups" }),
    ).toHaveAttribute("href", "/admin/backups");
    expect(navigate).not.toHaveBeenCalled();
    const after = calls();
    await advance(10_000);
    expect(calls()).toBe(after);
  });

  test("(setup) the way back after a restore that didn't go through is the setup", async () => {
    serveReady("new");
    server.use(
      http.get("/api/v1/setup/status", () =>
        HttpResponse.json({
          needs_bootstrap: true,
          setup_completed: false,
          bootstrap_token_required: true,
        }),
      ),
    );
    show({ state: "check", boot: "old", via: "setup", since: Date.now() });
    await advance(2000);
    expect(
      await screen.findByRole("link", { name: "Back to setup" }),
    ).toHaveAttribute("href", "/setup");
  });

  test("the same process before the deadline: still restoring, nothing else asked", async () => {
    serveReady("old");
    let asked = false;
    server.use(
      http.get("/api/v1/auth/session", () => {
        asked = true;
        return problem(401, "unauthorized");
      }),
    );
    show({ state: "check", boot: "old", via: "admin", since: Date.now() });
    await advance(6000);
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Checking on your restore",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("Checking")).toBeInTheDocument();
    expect(screen.getByText(/Started/)).toBeInTheDocument();
    expect(asked).toBe(false);
  });

  test("the same process past the deadline, no session left: replaced but not restarted", async () => {
    serveReady("old");
    const navigate = show({
      state: "check",
      boot: "old",
      via: "admin",
      since: Date.now() - 12 * MINUTE,
    });
    await advance(2000);
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Finish the restore with a restart",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText(COMMAND)).toBeInTheDocument();
    expect(screen.getByText(OLD_MACHINE)).toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
    // Polled with no timeout: the restart, once done, opens sign-in.
    serveReady("new");
    await advance(2000);
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(SIGN_IN));
  });

  test("no answer at all, two minutes past the deadline: says to restart finpanel", async () => {
    serveReady(null);
    show({
      state: "check",
      boot: "old",
      via: "admin",
      since: Date.now() - 13 * MINUTE,
    });
    await advance(2000);
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "finpanel hasn't come back yet",
      }),
    ).toBeInTheDocument();
    // Counted from the end of the upload, not from when this page opened.
    expect(screen.getByText(/It's been 13 minutes\./)).toBeInTheDocument();
  });
});

test("a tab coming back into view polls at once", async () => {
  const calls = serveReady("old");
  show({ state: "restarting", boot: "old", via: "admin" });
  const before = calls();
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => "visible",
  });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  try {
    await vi.waitFor(() => expect(calls()).toBe(before + 1));
  } finally {
    delete (document as { visibilityState?: unknown }).visibilityState;
  }
});
