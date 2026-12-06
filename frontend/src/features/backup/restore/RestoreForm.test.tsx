import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { QueryClient } from "@tanstack/react-query";
import { setCsrfToken } from "@/shared/api/client";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import {
  FakeXhr,
  installFakeXhr,
  problemBody,
  sentXhr,
  XHR_TEST_TIMEOUT,
} from "@/test/fakeXhr";
import { RestoreForm } from "./RestoreForm";

// The upload tests wait on an MSW answer first: room for a loaded machine (fakeXhr.ts).
vi.setConfig({ testTimeout: XHR_TEST_TIMEOUT });

// 32 bytes of 0x01, as master_key.parse expects: 43 characters and "=".
const KEY = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
const NAME = "finpanel-auto-20261019-030000-000001.sql.enc";
const CONFIRM_LABEL = 'To confirm, type "replace everything"';
const CONFIRM_MISSING =
  'Type "replace everything" to confirm that the backup replaces all your data.';
const NOT_A_KEY =
  "That isn't a finpanel encryption key. Paste the whole key setup asked you to save: 44 characters ending in =.";
const SUBMIT = {
  admin: "Restore and replace everything",
  setup: "Restore this backup",
} as const;

const enc = (name = NAME) => new File(["Salted__"], name);
const mac = (name = `${NAME}.hmac`) => new File(["a".repeat(64)], name);

beforeEach(() => {
  installFakeXhr();
  setCsrfToken("csrf-1");
});
afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
});

function show(mode: "admin" | "setup") {
  const onRestored = vi.fn();
  const onLeave = vi.fn();
  const onBusy = vi.fn();
  render(
    <TestProviders>
      <RestoreForm
        mode={mode}
        onRestored={onRestored}
        onLeave={onLeave}
        onBusy={onBusy}
      />
    </TestProviders>,
  );
  return { onRestored, onLeave, onBusy };
}

const filesInput = () =>
  screen.getByLabelText("Backup files", { selector: "input" });
const chooseButton = () => screen.getByRole("button", { name: "Choose files" });

async function fill(
  user: ReturnType<typeof userEvent.setup>,
  mode: "admin" | "setup",
) {
  await user.upload(filesInput(), [enc(), mac()]);
  await user.type(screen.getByLabelText("Encryption key"), KEY);
  if (mode === "admin") {
    await user.type(screen.getByLabelText("Your password"), "Pa55word!x");
    await user.type(screen.getByLabelText(CONFIRM_LABEL), "replace everything");
  } else {
    await user.type(screen.getByLabelText("Setup token"), "  t ");
  }
}

/** Fill, submit, and return the request once it is on its way. */
async function send(mode: "admin" | "setup" = "admin") {
  const user = userEvent.setup();
  const props = show(mode);
  await fill(user, mode);
  await user.click(screen.getByRole("button", { name: SUBMIT[mode] }));
  await sentXhr();
  return { user, xhr: FakeXhr.last!, ...props };
}

const live = () =>
  document.querySelector("[aria-live='polite'][aria-atomic='true']")!;

describe("choosing the files", () => {
  test("one choice of both files fills both slots", async () => {
    const user = userEvent.setup();
    show("admin");
    await user.upload(filesInput(), [enc(), mac()]);
    const slots = within(screen.getByRole("list"));
    expect(slots.getByText(NAME)).toBeInTheDocument();
    expect(slots.getByText(`${NAME}.hmac`)).toBeInTheDocument();
    expect(slots.queryByText("Not chosen yet")).toBeNull();
  });

  test("two separate choices fill both slots too, in either order", async () => {
    const user = userEvent.setup();
    show("admin");
    await user.upload(filesInput(), mac());
    expect(screen.getByText(`${NAME}.hmac`)).toBeInTheDocument();
    expect(screen.getByText("Not chosen yet")).toBeInTheDocument();
    await user.upload(filesInput(), enc());
    expect(screen.getByText(NAME)).toBeInTheDocument();
    expect(screen.queryByText("Not chosen yet")).toBeNull();
  });

  test("a file that isn't a backup's is refused and the slots keep what they had", async () => {
    const user = userEvent.setup({ applyAccept: false });
    show("admin");
    await user.upload(filesInput(), enc());
    await user.upload(filesInput(), new File(["x"], "notes.txt"));
    expect(
      screen.getByText(
        "notes.txt isn't one of a backup's files. Choose the files that end in .sql.enc and .sql.enc.hmac.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(NAME)).toBeInTheDocument();
  });

  test("a backup over 200 MB is refused at once, and nothing is sent", async () => {
    const user = userEvent.setup();
    show("admin");
    const big = enc();
    Object.defineProperty(big, "size", { value: 201 * 1024 * 1024 });
    await user.upload(filesInput(), big);
    expect(
      screen.getByText(
        /This backup is over 200 MB, more than finpanel restores/,
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Not chosen yet")).toHaveLength(2);
    expect(FakeXhr.all).toHaveLength(0);
  });

  test("more than two files, or two of one kind, is refused", async () => {
    const user = userEvent.setup();
    show("admin");
    const tooMany = "Choose two files: one backup and its check file.";
    await user.upload(filesInput(), [enc(), enc("b.sql.enc")]);
    expect(screen.getByText(tooMany)).toBeInTheDocument();
    await user.upload(filesInput(), enc());
    expect(screen.queryByText(tooMany)).toBeNull();
    await user.upload(filesInput(), [mac(), mac("b.sql.enc.hmac")]);
    expect(screen.getByText(tooMany)).toBeInTheDocument();
    await user.upload(filesInput(), [enc(), mac(), mac("c.sql.enc.hmac")]);
    expect(screen.getByText(tooMany)).toBeInTheDocument();
    expect(screen.getAllByText("Not chosen yet")).toHaveLength(1);
  });

  test("names that don't match get a hint that doesn't block", async () => {
    const user = userEvent.setup();
    show("admin");
    await user.upload(filesInput(), [enc(), mac("other.sql.enc.hmac")]);
    expect(
      screen.getByText(
        "These names don't match. Check that the check file is the one saved with this backup.",
      ),
    ).toBeInTheDocument();
  });
});

describe("checks before anything is sent", () => {
  test("leaving the key empty asks for it, and a malformed key says it isn't one", async () => {
    const user = userEvent.setup();
    show("admin");
    const key = screen.getByLabelText("Encryption key");
    await user.click(key);
    await user.tab();
    expect(screen.getByText("Paste the encryption key.")).toBeInTheDocument();
    expect(key).toHaveAttribute("aria-invalid", "true");
    await user.type(key, KEY.slice(0, 43));
    // Typing clears the error; leaving checks again.
    expect(screen.queryByText("Paste the encryption key.")).toBeNull();
    await user.tab();
    expect(screen.getByText(NOT_A_KEY)).toBeInTheDocument();
  });

  test("a confirmation other than the phrase says so on leaving", async () => {
    const user = userEvent.setup();
    show("admin");
    await user.type(screen.getByLabelText(CONFIRM_LABEL), "replace");
    await user.tab();
    expect(screen.getByText(CONFIRM_MISSING)).toBeInTheDocument();
  });

  test("submitting with nothing chosen focuses Choose files, and sends nothing", async () => {
    let asked = false;
    server.use(
      http.get("/api/v1/ready", () => {
        asked = true;
        return HttpResponse.json({ boot_id: "b0" });
      }),
    );
    const user = userEvent.setup();
    show("admin");
    await user.click(screen.getByRole("button", { name: SUBMIT.admin }));
    expect(chooseButton()).toHaveFocus();
    expect(
      screen.getByText("Choose the backup's two files."),
    ).toBeInTheDocument();
    expect(screen.getByText("Paste the encryption key.")).toBeInTheDocument();
    expect(screen.getByText("Type your password.")).toBeInTheDocument();
    expect(screen.getByText(CONFIRM_MISSING)).toBeInTheDocument();
    expect(asked).toBe(false);
    expect(FakeXhr.all).toHaveLength(0);
  });

  test("a missing check file is named, with the backup chosen", async () => {
    const user = userEvent.setup();
    show("admin");
    await user.upload(filesInput(), enc());
    await user.click(screen.getByRole("button", { name: SUBMIT.admin }));
    expect(
      screen.getByText(
        "Choose the backup's check file too: it ends in .sql.enc.hmac.",
      ),
    ).toBeInTheDocument();
  });

  test("when finpanel doesn't answer before the upload, nothing is sent", async () => {
    server.use(
      http.get("/api/v1/ready", () => new HttpResponse(null, { status: 502 })),
    );
    const user = userEvent.setup();
    show("admin");
    await fill(user, "admin");
    await user.click(screen.getByRole("button", { name: SUBMIT.admin }));
    const message =
      "finpanel didn't answer, so nothing was sent. Check that this device is online, then try again.";
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(document.activeElement).toHaveTextContent(message);
    expect(FakeXhr.all).toHaveLength(0);
  });
});

describe("admin", () => {
  test("posts the files, key, password and confirmation with the CSRF token, then lands on restarting", async () => {
    const { xhr, onRestored, onBusy } = await send("admin");
    expect(xhr.url).toBe(
      new URL("/api/v1/backup/restore", location.origin).href,
    );
    expect(xhr.headers["X-CSRF-Token"]).toBe("csrf-1");
    expect(xhr.headers["X-Setup-Token"]).toBeUndefined();
    expect(xhr.fields()).toEqual({
      backup: NAME,
      sidecar: `${NAME}.hmac`,
      key: KEY,
      password: "Pa55word!x",
      confirm: "replace everything",
    });
    expect(onBusy).toHaveBeenLastCalledWith(true);
    act(() =>
      xhr.respond(202, {
        state: "restarting",
        key_source: "generated",
        boot_id: "b1",
      }),
    );
    await vi.waitFor(() =>
      expect(onRestored).toHaveBeenCalledWith({
        state: "restarting",
        boot: "b1",
        via: "admin",
      }),
    );
    expect(onBusy).toHaveBeenLastCalledWith(false);
  });

  test("the stages: a moving progress bar, then Check it and restore is the current step", async () => {
    const { xhr } = await send("admin");
    expect(live()).toHaveTextContent("Uploading the backup.");
    expect(screen.getByRole("button", { name: "Stop upload" })).toHaveFocus();
    // The fields are hidden, not gone: a refusal brings them back as typed.
    expect(screen.getByLabelText("Encryption key")).not.toBeVisible();
    act(() => xhr.progress(10, 40));
    const bar = screen.getByRole("progressbar");
    expect(bar).toHaveAttribute("aria-valuenow", "25");
    expect(live()).toHaveTextContent("Uploaded 25%.");
    act(() => xhr.progress(30, 40));
    expect(bar).toHaveAttribute("aria-valuenow", "75");
    act(() => xhr.finishUpload());
    const current = document.querySelector("[aria-current='step']")!;
    expect(current).toHaveTextContent("Check it and restore");
    expect(live()).toHaveTextContent(
      "Upload finished. Checking the backup and restoring it.",
    );
    expect(
      screen.getByText("A restore can't be stopped once the upload is done."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Stop upload" })).toBeNull();
  });

  test("Stop upload aborts, says nothing was restored, and keeps every value", async () => {
    const { user, xhr, onBusy } = await send("admin");
    await user.click(screen.getByRole("button", { name: "Stop upload" }));
    expect(xhr.aborted).toBe(true);
    expect(live()).toHaveTextContent("Upload stopped. Nothing was restored.");
    expect(screen.getByLabelText("Encryption key")).toHaveValue(KEY);
    expect(screen.getByText(NAME)).toBeVisible();
    expect(screen.getByRole("button", { name: SUBMIT.admin })).toHaveFocus();
    expect(onBusy).toHaveBeenLastCalledWith(false);
  });

  test("leaving the page while busy asks first", async () => {
    const { xhr } = await send("admin");
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
    act(() => xhr.respond(400, problemBody(400, "wrong_key", "x")));
    await screen.findByLabelText("Encryption key");
    const later = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(later);
    expect(later.defaultPrevented).toBe(false);
  });

  test("restart_required lands on the required state with where the key comes from", async () => {
    const { xhr, onRestored } = await send("admin");
    act(() =>
      xhr.respond(202, {
        state: "restart_required",
        key_source: "env",
        boot_id: "b1",
      }),
    );
    await vi.waitFor(() =>
      expect(onRestored).toHaveBeenCalledWith({
        state: "required",
        boot: "b1",
        via: "admin",
        source: "env",
      }),
    );
  });

  test("a signed-out answer says so and links to sign-in", async () => {
    const { xhr } = await send("admin");
    act(() =>
      xhr.respond(401, problemBody(401, null, "Authentication required")),
    );
    expect(
      await screen.findByText(
        "You were signed out, so nothing was restored. Sign in again, then restore.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/login",
    );
  });

  test("a refused CSRF token says the page is out of date", async () => {
    const { xhr } = await send("admin");
    act(() => xhr.respond(403, problemBody(403, null, "Missing")));
    expect(
      await screen.findByText(
        "This page is out of date, so nothing was restored. Reload it, then restore again.",
      ),
    ).toBeInTheDocument();
  });
});

describe("setup", () => {
  test("posts the files and key only, with the setup token in its header", async () => {
    const { xhr, onRestored } = await send("setup");
    expect(screen.queryByLabelText("Your password")).toBeNull();
    expect(xhr.url).toBe(
      new URL("/api/v1/setup/restore", location.origin).href,
    );
    expect(xhr.headers["X-Setup-Token"]).toBe("t");
    expect(Object.keys(xhr.fields()).sort()).toEqual([
      "backup",
      "key",
      "sidecar",
    ]);
    act(() =>
      xhr.respond(202, {
        state: "restarting",
        key_source: "generated",
        boot_id: "b1",
      }),
    );
    await vi.waitFor(() =>
      expect(onRestored).toHaveBeenCalledWith({
        state: "restarting",
        boot: "b1",
        via: "setup",
      }),
    );
  });

  test("a refused setup token lands under the token field", async () => {
    const { xhr } = await send("setup");
    act(() => xhr.respond(403, problemBody(403, null, "Setup token required")));
    const token = await screen.findByLabelText("Setup token");
    await vi.waitFor(() =>
      expect(token).toHaveAttribute("aria-invalid", "true"),
    );
    expect(token).toHaveFocus();
    expect(
      screen.getByText(
        "That setup token is not right. It is in finpanel's api log (docker compose logs api) and in the api container at /data/bootstrap-token.",
      ),
    ).toBeInTheDocument();
  });

  test("the footer has Back, which leaves", async () => {
    const user = userEvent.setup();
    const { onLeave } = show("setup");
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(onLeave).toHaveBeenCalledOnce();
  });
});

describe("refusals", () => {
  test.each([
    [
      "password",
      "Your password",
      "That isn't your current password, so nothing was restored. Type it again.",
    ],
    ["confirm", CONFIRM_LABEL, CONFIRM_MISSING],
    ["not_a_key", "Encryption key", NOT_A_KEY],
    [
      "key_mismatch",
      "Encryption key",
      "This key opens the backup file but not the data in it. Paste the key finpanel had when it made this backup.",
    ],
  ])(
    "a %s refusal shows under its field, which takes focus",
    async (reason, label, message) => {
      const { xhr } = await send("admin");
      act(() => xhr.respond(400, problemBody(400, reason, "server words")));
      const field = await screen.findByLabelText(label);
      await vi.waitFor(() =>
        expect(field).toHaveAttribute("aria-invalid", "true"),
      );
      expect(field).toHaveFocus();
      expect(screen.getByText(message)).toBeInTheDocument();
      expect(screen.queryByText("server words")).toBeNull();
    },
  );

  test.each([
    [
      "not_a_backup",
      `${NAME} isn't a finpanel backup. Choose the file that ends in .sql.enc.`,
    ],
    [
      "not_a_sidecar",
      `${NAME}.hmac isn't this backup's check file. Choose the file with the backup's name plus .hmac, saved beside it.`,
    ],
    [
      "not_finpanel",
      "This backup holds no finpanel data. Choose a backup finpanel made.",
    ],
    [
      "schema_differs",
      "This backup contains changes finpanel didn't make, so nothing was restored. Choose a backup finpanel made itself.",
    ],
    [
      "too_large",
      "This backup is over 200 MB, more than finpanel restores from the browser. Restore it with docker compose run --rm restore instead (docs/guides/backups.md).",
    ],
  ])(
    "a %s refusal shows under the files, with focus on Choose files",
    async (reason, message) => {
      const { xhr } = await send("admin");
      act(() => xhr.respond(400, problemBody(400, reason, "server words")));
      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(chooseButton()).toHaveFocus();
      expect(filesInput()).toHaveAttribute("aria-invalid", "true");
    },
  );

  test.each([
    [
      400,
      "wrong_key",
      "This key doesn't open this backup, or the file is damaged. Check you chose the .sql.enc with its .hmac and pasted the whole key.",
    ],
    [
      409,
      "newer",
      "This backup is from a newer finpanel. Update finpanel first, then restore.",
    ],
    [
      400,
      "load_failed",
      "finpanel couldn't read this backup in, so nothing changed. The reason is in finpanel's api log (docker compose logs api).",
    ],
    [
      409,
      "worker_busy",
      "A bank sync or backup was still running and didn't pause in time, so nothing changed. Try again in a few minutes.",
    ],
    [
      409,
      "out_of_time",
      "The restore ran out of time before it could put your data in place, so nothing changed. Try again, or restore with docker compose run --rm restore instead (docs/guides/backups.md).",
    ],
    [
      409,
      "restart_needed",
      "An earlier restore needs finpanel to restart before it can finish, so nothing new was restored. Restart finpanel: in its folder, run docker compose up -d --force-recreate api worker. Then sign in.",
    ],
    [
      500,
      "upload_failed",
      "finpanel ran out of room to receive the backup, so nothing was restored. Try again in a few minutes. If it happens again, restore it with docker compose run --rm restore instead (docs/guides/backups.md).",
    ],
    [
      500,
      "failed",
      "The restore stopped on an unexpected error, and your data is as it was. The reason is in finpanel's api log (docker compose logs api): fix it, then restore again.",
    ],
    [
      400,
      "other_user",
      "This backup belongs to another database user. Set POSTGRES_USER in .env to the one the old machine used, run docker compose up -d, then restore again.",
    ],
    [
      409,
      "no_createdb",
      "finpanel's database user isn't allowed to create databases and roles, which restoring needs (docs/guides/backups.md, \"The database user\"). Or restore with docker compose run --rm restore.",
    ],
  ])(
    "a %i %s refusal is an alert in plain words, which takes focus",
    async (status, reason, message) => {
      const { xhr } = await send("admin");
      act(() =>
        xhr.respond(status, problemBody(status, reason, "server words")),
      );
      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(document.activeElement).toHaveTextContent(message);
      expect(document.activeElement).toHaveAttribute("tabindex", "-1");
    },
  );

  test("a failed safety backup shows the server's own sentence, which names the cause", async () => {
    const { xhr } = await send("admin");
    const detail =
      "The safety backup of your current data failed, so nothing was restored. The disk is full. Fix it in Admin → Backups, then restore again.";
    act(() => xhr.respond(409, problemBody(409, "safety_failed", detail)));
    expect(await screen.findByText(detail)).toBeInTheDocument();
  });

  test("a setup_done refusal offers sign-in", async () => {
    const { xhr } = await send("setup");
    act(() => xhr.respond(409, problemBody(409, "setup_done", "x")));
    expect(
      await screen.findByText(
        "This finpanel is already set up. Sign in and restore from Admin → Backups.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/login",
    );
  });

  test("a restore already running offers to wait for it, on the check page", async () => {
    const { user, xhr, onRestored } = await send("admin");
    act(() => xhr.respond(409, problemBody(409, "running", "x")));
    expect(
      await screen.findByText(
        "A restore is already running on this finpanel. Wait for it here: this page shows how it ends.",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Wait for it" }));
    expect(onRestored).toHaveBeenCalledWith({
      state: "check",
      boot: "b0",
      via: "admin",
      since: expect.any(Number) as number,
      from: "running",
    });
  });

  test("a 409 with no reason reads as a restore already running", async () => {
    const { xhr } = await send("admin");
    act(() => xhr.respond(409, "<html>Conflict</html>"));
    expect(
      await screen.findByText(
        "A restore is already running on this finpanel. Wait for it here: this page shows how it ends.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Wait for it" }),
    ).toBeInTheDocument();
  });

  test("too many tries says how long to wait, in minutes", async () => {
    const { xhr } = await send("admin");
    act(() =>
      xhr.respond(429, problemBody(429, null, "Too many"), {
        "Retry-After": "1800",
      }),
    );
    expect(
      await screen.findByText(
        "That's 5 restore attempts in the last hour, the most finpanel allows. Try again in 30 minutes.",
      ),
    ).toBeInTheDocument();
  });

  test("a 500 restart_needed is not an error: finpanel restarts itself to finish", async () => {
    const { xhr, onRestored } = await send("admin");
    act(() => xhr.finishUpload());
    act(() => xhr.respond(500, problemBody(500, "restart_needed", "x")));
    await vi.waitFor(() =>
      expect(onRestored).toHaveBeenCalledWith({
        state: "finishing",
        boot: "b0",
        via: "admin",
      }),
    );
  });

  test("a dropped connection after the upload goes to the check page, never a retry", async () => {
    const { xhr, onRestored } = await send("admin");
    const before = Date.now();
    act(() => xhr.finishUpload());
    act(() => xhr.fail());
    await vi.waitFor(() => expect(onRestored).toHaveBeenCalled());
    const landing = onRestored.mock.calls[0]![0] as { since: number };
    expect(landing).toEqual({
      state: "check",
      boot: "b0",
      via: "admin",
      since: expect.any(Number) as number,
    });
    expect(landing.since).toBeGreaterThanOrEqual(before);
  });

  test("a dropped connection during the upload says nothing was restored", async () => {
    const { xhr, onRestored } = await send("admin");
    act(() => xhr.progress(5, 40));
    act(() => xhr.fail());
    expect(
      await screen.findByText(
        "The upload stopped because the connection dropped, so nothing was restored. Check that this device is online, then restore again.",
      ),
    ).toBeInTheDocument();
    expect(onRestored).not.toHaveBeenCalled();
  });

  test("the alert clears when a field changes", async () => {
    const { user, xhr } = await send("admin");
    act(() => xhr.respond(400, problemBody(400, "wrong_key", "x")));
    const message = /This key doesn't open this backup/;
    expect(await screen.findByText(message)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Encryption key"), "x");
    expect(screen.queryByText(message)).toBeNull();
  });
});

describe("cancelling and leaving", () => {
  /** Holds GET /ready until the test lets it answer. */
  function holdReady() {
    const held: { release?: () => void } = {};
    server.use(
      http.get("/api/v1/ready", async () => {
        await new Promise<void>((resolve) => {
          held.release = resolve;
        });
        return HttpResponse.json({
          status: "ok",
          database: "ok",
          version: "x",
          boot_id: "b0",
        });
      }),
    );
    return held;
  }

  /** The dialog's part: Cancel unmounts the form. */
  function Host({
    onRestored,
    onBusy,
  }: {
    onRestored: () => void;
    onBusy: (busy: boolean) => void;
  }) {
    const [open, setOpen] = useState(true);
    return open ? (
      <RestoreForm
        mode="admin"
        onRestored={onRestored}
        onBusy={onBusy}
        onLeave={() => setOpen(false)}
      />
    ) : (
      <p>closed</p>
    );
  }

  test("Cancel while finpanel is asked before the upload really cancels: nothing is sent", async () => {
    const held = holdReady();
    const onRestored = vi.fn();
    const onBusy = vi.fn();
    render(
      <TestProviders>
        <Host onRestored={onRestored} onBusy={onBusy} />
      </TestProviders>,
    );
    const user = userEvent.setup();
    await fill(user, "admin");
    await user.click(screen.getByRole("button", { name: SUBMIT.admin }));
    await vi.waitFor(() => expect(held.release).toBeDefined());
    // Preparing: busy, so the dialog can't be closed by Escape, and the button says so.
    expect(onBusy).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole("button", { name: SUBMIT.admin })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("closed")).toBeInTheDocument();
    held.release!();
    await new Promise((r) => setTimeout(r, 50));
    expect(FakeXhr.all).toHaveLength(0);
    expect(onRestored).not.toHaveBeenCalled();
  });

  test("a cancel the host doesn't close on brings the form back, ready to send", async () => {
    const held = holdReady();
    const onBusy = vi.fn();
    render(
      <TestProviders>
        <RestoreForm
          mode="setup"
          onRestored={() => {}}
          onBusy={onBusy}
          onLeave={() => {}}
        />
      </TestProviders>,
    );
    const user = userEvent.setup();
    await fill(user, "setup");
    await user.click(screen.getByRole("button", { name: SUBMIT.setup }));
    await vi.waitFor(() => expect(held.release).toBeDefined());
    await user.click(screen.getByRole("button", { name: "Back" }));
    held.release!();
    await vi.waitFor(() => expect(onBusy).toHaveBeenLastCalledWith(false));
    const submit = screen.getByRole("button", { name: SUBMIT.setup });
    expect(submit).not.toHaveAttribute("aria-busy", "true");
    expect(FakeXhr.all).toHaveLength(0);
    // Nothing was sent, so it can be sent now.
    server.resetHandlers();
    await user.click(submit);
    await vi.waitFor(() => expect(FakeXhr.all).toHaveLength(1));
  });

  test("the key's eye says what it shows", () => {
    show("admin");
    expect(
      screen.getByRole("button", { name: "Show key" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Show password" }),
    ).toBeInTheDocument();
  });

  test("leaving once the upload is done doesn't abort it: the server has the backup", async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <TestProviders>
        <RestoreForm mode="admin" onRestored={() => {}} onLeave={() => {}} />
      </TestProviders>,
    );
    await fill(user, "admin");
    await user.click(screen.getByRole("button", { name: SUBMIT.admin }));
    await sentXhr();
    const xhr = FakeXhr.last!;
    act(() => xhr.finishUpload());
    unmount();
    expect(xhr.aborted).toBe(false);
  });

  test("the cache is cleared before the restarting page takes over", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["household"], { name: "Old data" });
    let cachedWhenLanding = -1;
    const onRestored = vi.fn(() => {
      cachedWhenLanding = queryClient.getQueryCache().getAll().length;
    });
    const user = userEvent.setup();
    render(
      <TestProviders queryClient={queryClient}>
        <RestoreForm mode="admin" onRestored={onRestored} onLeave={() => {}} />
      </TestProviders>,
    );
    await fill(user, "admin");
    await user.click(screen.getByRole("button", { name: SUBMIT.admin }));
    await sentXhr();
    act(() =>
      FakeXhr.last!.respond(202, {
        state: "restarting",
        key_source: "generated",
        boot_id: "b1",
      }),
    );
    await vi.waitFor(() => expect(onRestored).toHaveBeenCalled());
    expect(cachedWhenLanding).toBe(0);
  });
});

describe("password managers", () => {
  test("the key is kept out of them; the password stays the sign-in password", () => {
    show("admin");
    const key = screen.getByLabelText("Encryption key");
    expect(key).toHaveAttribute("name", "restore-key");
    expect(key).toHaveAttribute("autocomplete", "off");
    expect(key).toHaveAttribute("data-1p-ignore");
    expect(key).toHaveAttribute("data-lpignore", "true");
    expect(key).toHaveAttribute("data-bwignore");
    expect(key).toHaveAttribute("data-form-type", "other");
    expect(screen.getByLabelText("Your password")).toHaveAttribute(
      "autocomplete",
      "current-password",
    );
  });

  test("where the browser can mask a text field, the key isn't a password field at all", async () => {
    vi.stubGlobal("CSS", { supports: () => true });
    show("admin");
    const key = screen.getByLabelText("Encryption key");
    expect(key).toHaveAttribute("type", "text");
    expect(key.className).toContain("[-webkit-text-security:disc]");
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Show key" }));
    expect(key).toHaveAttribute("type", "text");
    expect(key.className).not.toContain("[-webkit-text-security:disc]");
  });
});
