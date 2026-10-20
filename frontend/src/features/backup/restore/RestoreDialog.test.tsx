import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setCsrfToken } from "@/shared/api/client";
import { TestProviders } from "@/test/providers";
import { server, http } from "@/test/server";
import {
  FakeXhr,
  installFakeXhr,
  sentXhr,
  XHR_TEST_TIMEOUT,
} from "@/test/fakeXhr";
import { RestoreDialog } from "./RestoreDialog";

// The upload tests wait on an MSW answer first: room for a loaded machine (fakeXhr.ts).
vi.setConfig({ testTimeout: XHR_TEST_TIMEOUT });

const KEY = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";

beforeEach(() => {
  installFakeXhr();
  setCsrfToken("csrf-1");
});
afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
});

function show() {
  const navigate = vi.fn();
  const onClose = vi.fn();
  render(
    <TestProviders navigate={navigate}>
      <RestoreDialog open onClose={onClose} />
    </TestProviders>,
  );
  return { navigate, onClose };
}

async function startUpload() {
  const user = userEvent.setup();
  await user.upload(
    screen.getByLabelText("Backup files", { selector: "input" }),
    [new File(["x"], "b.sql.enc"), new File(["x"], "b.sql.enc.hmac")],
  );
  await user.type(screen.getByLabelText("Encryption key"), KEY);
  await user.type(screen.getByLabelText("Your password"), "p");
  await user.type(
    screen.getByLabelText('To confirm, type "replace everything"'),
    "replace everything",
  );
  await user.click(
    screen.getByRole("button", { name: "Restore and replace everything" }),
  );
  await sentXhr();
  return FakeXhr.last!;
}

/** Escape on a <dialog>: a cancelable cancel event; prevented means it stays open. */
function pressEscape() {
  const cancel = new Event("cancel", { cancelable: true });
  fireEvent(screen.getByRole("dialog"), cancel);
  return cancel;
}

test("the warning is titled, and the danger button carries it", () => {
  show();
  expect(
    screen.getByRole("heading", { name: "Restore from a backup" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText("This replaces all of finpanel's data"),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Restore and replace everything" }),
  ).toHaveAccessibleDescription(/^This replaces all of finpanel's data/);
});

test("it opens on Choose files, and Cancel closes it", async () => {
  const { onClose } = show();
  expect(screen.getByRole("button", { name: "Choose files" })).toHaveFocus();
  await userEvent.setup().click(screen.getByRole("button", { name: "Cancel" }));
  expect(onClose).toHaveBeenCalled();
});

test("Escape closes while idle, and not while uploading", async () => {
  const { onClose } = show();
  expect(pressEscape().defaultPrevented).toBe(false);
  expect(onClose).toHaveBeenCalledTimes(1);
  await startUpload();
  expect(pressEscape().defaultPrevented).toBe(true);
  expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("a press on the backdrop never closes it", () => {
  const { onClose } = show();
  const dialog = screen.getByRole("dialog");
  // Outside the dialog's box: jsdom's box is all zeros, so any point off it is outside.
  fireEvent.pointerDown(dialog, { clientX: 500, clientY: 500 });
  fireEvent.click(dialog, { clientX: 500, clientY: 500 });
  expect(onClose).not.toHaveBeenCalled();
});

test("restart_required goes to the required page, replacing this one", async () => {
  const { navigate } = show();
  const xhr = await startUpload();
  act(() =>
    xhr.respond(202, {
      state: "restart_required",
      key_source: "env",
      boot_id: "b1",
    }),
  );
  await vi.waitFor(() =>
    expect(navigate).toHaveBeenCalledWith({
      to: "/restarting",
      search: { state: "required", source: "env", boot: "b1", via: "admin" },
      replace: true,
    }),
  );
});

test("while finpanel is asked before the upload, Escape doesn't close it", async () => {
  server.use(http.get("/api/v1/ready", () => new Promise<Response>(() => {})));
  const { onClose } = show();
  const user = userEvent.setup();
  await user.upload(
    screen.getByLabelText("Backup files", { selector: "input" }),
    [new File(["x"], "b.sql.enc"), new File(["x"], "b.sql.enc.hmac")],
  );
  await user.type(screen.getByLabelText("Encryption key"), KEY);
  await user.type(screen.getByLabelText("Your password"), "p");
  await user.type(
    screen.getByLabelText('To confirm, type "replace everything"'),
    "replace everything",
  );
  await user.click(
    screen.getByRole("button", { name: "Restore and replace everything" }),
  );
  await vi.waitFor(() => expect(pressEscape().defaultPrevented).toBe(true));
  expect(onClose).not.toHaveBeenCalled();
  expect(FakeXhr.all).toHaveLength(0);
});
