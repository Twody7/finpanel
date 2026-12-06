import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse, problem } from "@/test/server";
import { ConnectDialog } from "./ConnectDialog";

const CODE = {
  user_code: "ABCD-EFGH",
  verification_url: "https://www.google.com/device",
  expires_in: 1800,
  interval: 5,
};
const CONNECTED = {
  configured: true,
  connected: true,
  email: "person@example.com",
  folder_name: "Family backups",
  folder_url: "https://drive.google.com/drive/folders/f1",
  connected_at: "2026-10-20T09:00:00Z",
};

type Answer =
  | { state: string; interval: number; email?: string | null }
  | "offline"
  /** An error status; a 429 may carry a Retry-After (seconds). */
  | { status: number; retryAfter?: number }
  /** Held open until the test resolves it. */
  | { hold: Promise<Answer> };

const REFUSED =
  "Add the client ID and secret you created in Google Cloud first.";

async function respond(next: Answer): Promise<Response> {
  if (next === "offline") return HttpResponse.error();
  if ("hold" in next) return respond(await next.hold);
  if ("status" in next) {
    const r = problem(
      next.status,
      next.status === 409 ? "conflict" : "error",
      next.status === 409 ? REFUSED : "",
    );
    if (next.retryAfter !== undefined)
      r.headers.set("Retry-After", String(next.retryAfter));
    return r;
  }
  const { email, ...rest } = next;
  return HttpResponse.json({
    ...rest,
    status: {
      ...CONNECTED,
      email: email === undefined ? CONNECTED.email : email,
    },
  });
}

/** A poll answer the test releases later. */
function held() {
  let release!: (a: Answer) => void;
  const hold = new Promise<Answer>((r) => (release = r));
  return { answer: { hold } as Answer, release };
}

/** Serves Connect with CODE (or `code`) and each poll with the next answer (the last repeats). */
function serve(polls: Answer[], code: typeof CODE = CODE) {
  const seen = { connect: [] as unknown[], polls: 0 };
  server.use(
    http.post(
      "/api/v1/integrations/google-drive/connect",
      async ({ request }) => {
        seen.connect.push(await request.json());
        return HttpResponse.json(code);
      },
    ),
    http.post("/api/v1/integrations/google-drive/connect/poll", () => {
      const next = polls[Math.min(seen.polls, polls.length - 1)]!;
      seen.polls += 1;
      return respond(next);
    }),
  );
  return seen;
}

function show(
  props: Partial<Parameters<typeof ConnectDialog>[0]> = {},
): ReturnType<typeof vi.fn> {
  const onClose = vi.fn();
  render(
    <TestProviders>
      <ConnectDialog
        mode="connect"
        folderName="finpanel backups"
        onClose={onClose}
        {...props}
      />
    </TestProviders>,
  );
  return onClose;
}

const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** Opens the dialog and gets past the name step to the code. */
async function toCode(
  props: Partial<Parameters<typeof ConnectDialog>[0]> = {},
) {
  const onClose = show(props);
  await user().click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByText("ABCD-EFGH");
  return onClose;
}

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => vi.useRealTimers());

test("the name step: the field has focus with the default name, and is checked on leaving it", async () => {
  const seen = serve([{ state: "pending", interval: 5 }]);
  show();
  expect(screen.getByRole("dialog", { name: "Connect Google Drive" })).toBe(
    screen.getByRole("dialog"),
  );
  const field = screen.getByLabelText("Folder name in your Drive");
  expect(field).toHaveFocus();
  expect(field).toHaveValue("finpanel backups");
  // No maxLength: it would cut a pasted name silently.
  expect(field).not.toHaveAttribute("maxLength");
  await user().clear(field);
  await user().tab();
  expect(
    screen.getByText("Give the folder a name of up to 100 characters."),
  ).toBeInTheDocument();
  await user().type(field, "  Family backups  ");
  expect(
    screen.queryByText("Give the folder a name of up to 100 characters."),
  ).toBeNull();
  await user().click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByText("ABCD-EFGH");
  expect(seen.connect).toEqual([{ folder_name: "Family backups" }]);
});

test("Continue with a name that is too long asks for another and sends nothing", async () => {
  const seen = serve([{ state: "pending", interval: 5 }]);
  show();
  const field = screen.getByLabelText("Folder name in your Drive");
  fireEvent.change(field, { target: { value: "x".repeat(101) } });
  await user().click(screen.getByRole("button", { name: "Continue" }));
  expect(
    screen.getByText("Give the folder a name of up to 100 characters."),
  ).toBeInTheDocument();
  expect(field).toHaveFocus();
  expect(seen.connect).toEqual([]);
});

test("Enter in the field continues", async () => {
  const seen = serve([{ state: "pending", interval: 5 }]);
  show();
  await user().type(
    screen.getByLabelText("Folder name in your Drive"),
    "{Enter}",
  );
  await screen.findByText("ABCD-EFGH");
  expect(seen.connect).toEqual([{ folder_name: "finpanel backups" }]);
});

test("the code: Copy has focus, Google's page opens in a new tab, then it says it is connected", async () => {
  const seen = serve([
    { state: "pending", interval: 5 },
    { state: "connected", interval: 5 },
  ]);
  const onClose = await toCode();
  const copy = screen.getByRole("button", { name: "Copy the code" });
  expect(copy).toHaveFocus();
  const open = screen.getByRole("link", { name: /open google's page/i });
  expect(open).toHaveAttribute("href", "https://www.google.com/device");
  expect(open).toHaveAttribute("target", "_blank");
  expect(open).toHaveTextContent("(opens in a new tab)");
  expect(
    screen.getByText("Waiting for you to approve in Google"),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      "Your code is ABCD-EFGH. Waiting for you to approve in Google.",
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByText("The code works for 30 more minutes."),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      "No new tab? Go to google.com/device on any phone or computer and enter the code there.",
    ),
  ).toBeInTheDocument();
  await tick(5000);
  expect(seen.polls).toBe(1);
  await tick(5000);
  const done = await screen.findByRole("button", { name: "Done" });
  expect(
    screen.getAllByText(
      'Connected as person@example.com. Backups now go to "Family backups" in your Drive.',
    ).length,
  ).toBeGreaterThan(0);
  expect(done).toHaveFocus();
  await user().click(done);
  expect(onClose).toHaveBeenCalledWith("connected");
});

test("connected without an email says so without one", async () => {
  serve([{ state: "connected", interval: 5, email: null }]);
  await toCode();
  await tick(5000);
  expect(
    (
      await screen.findAllByText(
        'Connected. Backups now go to "Family backups" in your Drive.',
      )
    ).length,
  ).toBeGreaterThan(0);
});

test("waits longer after Google says to slow down", async () => {
  const seen = serve([
    { state: "pending", interval: 10 },
    { state: "pending", interval: 10 },
  ]);
  await toCode();
  await tick(5000);
  expect(seen.polls).toBe(1);
  await tick(5000);
  expect(seen.polls).toBe(1);
  await tick(5000);
  expect(seen.polls).toBe(2);
});

test("coming back to the tab polls at once", async () => {
  const seen = serve([{ state: "pending", interval: 5 }]);
  await toCode();
  expect(seen.polls).toBe(0);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await tick(0);
  expect(seen.polls).toBe(1);
});

test("the time left counts down, and the dialog ends as expired when it runs out", async () => {
  serve([{ state: "pending", interval: 5 }], { ...CODE, expires_in: 120 });
  await toCode();
  expect(
    screen.getByText("The code works for 2 more minutes."),
  ).toBeInTheDocument();
  await tick(60_000);
  expect(
    screen.getByText("The code works for 1 more minute."),
  ).toBeInTheDocument();
  await tick(60_000);
  expect(
    await screen.findByText(
      "The code expired before it was approved. Start again.",
    ),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Start again" })).toHaveFocus();
});

test.each([
  ["denied", "Google access wasn't granted. Start again and choose Allow."],
  ["expired", "The code expired before it was approved. Start again."],
])(
  "a %s code says so, and Start again asks for a new one without the name step",
  async (state, message) => {
    const seen = serve([{ state, interval: 5 }]);
    await toCode();
    await tick(5000);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    const again = screen.getByRole("button", { name: "Start again" });
    expect(again).toHaveFocus();
    await user().click(again);
    await screen.findByText("ABCD-EFGH");
    expect(screen.queryByLabelText("Folder name in your Drive")).toBeNull();
    expect(seen.connect).toEqual([
      { folder_name: "finpanel backups" },
      { folder_name: "finpanel backups" },
    ]);
  },
);

const HICCUP =
  "The connection dropped for a moment. finpanel keeps checking while the code works.";

test.each([
  ["429", { status: 429 }],
  ["502", { status: 502 }],
  ["503", { status: 503 }],
  ["504", { status: 504 }],
  ["no answer", "offline"],
] as [string, Answer][])(
  "a poll that fails for a moment (%s) keeps the code and keeps checking",
  async (_, failure) => {
    const seen = serve([failure, { state: "pending", interval: 5 }]);
    await toCode();
    await tick(5000);
    expect(
      await screen.findByText(
        "The connection dropped for a moment. finpanel keeps checking while the code works.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("ABCD-EFGH")).toBeInTheDocument();
    await tick(5000);
    expect(seen.polls).toBe(2);
    expect(
      screen.queryByText(
        "The connection dropped for a moment. finpanel keeps checking while the code works.",
      ),
    ).toBeNull();
  },
);

test("a poll told to slow down (429) waits as long as Retry-After asks, then Google's interval again", async () => {
  const seen = serve([
    { status: 429, retryAfter: 20 },
    { state: "pending", interval: 5 },
  ]);
  await toCode();
  await tick(5000);
  expect(seen.polls).toBe(1);
  expect(await screen.findByText(HICCUP)).toBeInTheDocument();
  await tick(15_000);
  expect(seen.polls).toBe(1);
  await tick(5000);
  expect(seen.polls).toBe(2);
  await tick(5000);
  expect(seen.polls).toBe(3);
});

test("a tick skipped while an older poll is still out is not lost", async () => {
  // The first code runs out while its poll is still out; Start again gets a new code, whose
  // first tick finds that poll in flight. The old poll then ends without re-arming anything.
  const old = held();
  const seen = serve([old.answer, { state: "pending", interval: 5 }], {
    ...CODE,
    expires_in: 7,
  });
  await toCode();
  await tick(5000);
  expect(seen.polls).toBe(1);
  await tick(2000);
  await user().click(
    await screen.findByRole("button", { name: "Start again" }),
  );
  await screen.findByText("ABCD-EFGH");
  await tick(5000);
  expect(seen.polls).toBe(1);
  await act(async () => old.release({ status: 409 }));
  await tick(5000);
  expect(seen.polls).toBe(2);
});

test("closing while waiting stops the polls", async () => {
  const seen = serve([{ state: "pending", interval: 5 }]);
  await toCode();
  cleanup();
  await tick(20_000);
  expect(seen.polls).toBe(0);
});

test("a poll that lands after the dialog closed changes nothing on screen", async () => {
  const late = held();
  const seen = serve([late.answer]);
  const errors = vi.spyOn(console, "error");
  await toCode();
  await tick(5000);
  expect(seen.polls).toBe(1);
  cleanup();
  await act(async () => late.release({ state: "denied", interval: 5 }));
  await tick(10_000);
  expect(seen.polls).toBe(1);
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});

test("once connected, Escape closes as connected", async () => {
  serve([{ state: "connected", interval: 5 }]);
  const onClose = await toCode();
  await tick(5000);
  await screen.findByRole("button", { name: "Done" });
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(onClose).toHaveBeenCalledWith("connected");
  expect(onClose).not.toHaveBeenCalledWith("cancelled");
});

test("a poll the server refuses ends with its sentence", async () => {
  serve([{ status: 409 }]);
  await toCode();
  await tick(5000);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Add the client ID and secret you created in Google Cloud first.",
  );
  expect(screen.getByRole("button", { name: "Start again" })).toHaveFocus();
});

test("a refused start says what to do", async () => {
  server.use(
    http.post("/api/v1/integrations/google-drive/connect", () =>
      problem(
        409,
        "conflict",
        "Add the client ID and secret you created in Google Cloud first.",
      ),
    ),
  );
  show();
  await user().click(screen.getByRole("button", { name: "Continue" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Add the client ID and secret you created in Google Cloud first.",
  );
});

test("a start nobody answers says to check this device", async () => {
  server.use(
    http.post("/api/v1/integrations/google-drive/connect", () =>
      HttpResponse.error(),
    ),
  );
  show();
  await user().click(screen.getByRole("button", { name: "Continue" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "finpanel didn't answer. Check that this device is online, then start again.",
  );
});

test("Escape closes as cancelled", async () => {
  serve([{ state: "pending", interval: 5 }]);
  const onClose = await toCode();
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(onClose).toHaveBeenCalledWith("cancelled");
});

test("the backdrop closes the name step but not while waiting for the approval", async () => {
  serve([{ state: "pending", interval: 5 }]);
  const onClose = show();
  const backdrop = () => {
    const dialog = screen.getByRole("dialog");
    fireEvent.pointerDown(dialog);
    fireEvent.pointerUp(dialog);
    fireEvent.click(dialog);
  };
  await user().click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByText("ABCD-EFGH");
  backdrop();
  expect(onClose).not.toHaveBeenCalled();
  await user().click(screen.getByRole("button", { name: "Cancel" }));
  expect(onClose).toHaveBeenCalledWith("cancelled");
});

test("the name step's backdrop closes as cancelled", () => {
  const onClose = show();
  const dialog = screen.getByRole("dialog");
  fireEvent.pointerDown(dialog);
  fireEvent.pointerUp(dialog);
  fireEvent.click(dialog);
  expect(onClose).toHaveBeenCalledWith("cancelled");
});

test("Reconnect asks no name: Continue has focus and sends the stored one", async () => {
  const seen = serve([{ state: "pending", interval: 5 }]);
  show({ mode: "reconnect", folderName: "Family backups" });
  expect(
    screen.getByRole("dialog", { name: "Reconnect Google Drive" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      'Google asks you to approve finpanel again. Backups keep going to "Family backups".',
    ),
  ).toBeInTheDocument();
  expect(screen.queryByLabelText("Folder name in your Drive")).toBeNull();
  const go = screen.getByRole("button", { name: "Continue" });
  expect(go).toHaveFocus();
  await user().click(go);
  await screen.findByText("ABCD-EFGH");
  expect(seen.connect).toEqual([{ folder_name: "Family backups" }]);
});

test("Reconnect after the folder went says a new one is made", () => {
  show({
    mode: "reconnect",
    folderName: "Family backups",
    problem: "folder_missing",
  });
  expect(
    screen.getByText(
      'finpanel creates a new "Family backups" folder in your Drive when you continue.',
    ),
  ).toBeInTheDocument();
});

test("a page that isn't https is never linked", async () => {
  serve([{ state: "pending", interval: 5 }], {
    ...CODE,
    verification_url: "javascript:alert(1)",
  });
  await toCode();
  expect(
    screen.queryByRole("link", { name: /open google's page/i }),
  ).not.toBeInTheDocument();
  expect(document.querySelector('a[href^="javascript"]')).toBeNull();
});
