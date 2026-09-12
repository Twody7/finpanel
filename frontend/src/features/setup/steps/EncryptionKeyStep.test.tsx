import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EncryptionKeyStep } from "./EncryptionKeyStep";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

const KEY = "9xK2vQ8pR4mL7nT1sW5yB0cF3dH6jZ+aE9gU2iO4kM=";

const shown = () =>
  screen.getByTestId("encryption-key").textContent?.replace(/\s/g, "") ?? "";

test("masks a generated key until revealed, and continues only after the owner confirms saving it", async () => {
  let acknowledged = false;
  server.use(
    http.get("/api/v1/setup/encryption-key", () =>
      HttpResponse.json({
        source: "generated",
        acknowledged,
        key: acknowledged ? null : KEY,
        expired: false,
      }),
    ),
    http.post("/api/v1/setup/encryption-key/ack", () => {
      acknowledged = true;
      return HttpResponse.json({
        source: "generated",
        acknowledged: true,
        key: null,
        expired: false,
      });
    }),
  );
  const onDone = vi.fn();
  render(
    <TestProviders>
      <EncryptionKeyStep onDone={onDone} />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await screen.findByTestId("encryption-key");
  // Masked: dots of the same length, and the confirmation is gated until seen or copied.
  expect(shown()).not.toContain(KEY);
  expect(screen.getByText("Key hidden.")).toBeInTheDocument();
  const box = screen.getByRole("checkbox", { name: /i have saved this key/i });
  expect(box).toBeDisabled();
  expect(screen.getByText(/reveal or copy the key first/i)).toBeInTheDocument();
  const next = screen.getByRole("button", { name: /^continue$/i });
  expect(next).toBeDisabled();

  const reveal = screen.getByRole("button", { name: /reveal key/i });
  expect(reveal).toHaveAttribute("aria-pressed", "false");
  await user.click(reveal);
  expect(shown()).toBe(KEY);
  expect(screen.getByRole("button", { name: /hide key/i })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(box).toBeEnabled();
  // Toggling back hides it again without un-gating the confirmation.
  await user.click(screen.getByRole("button", { name: /hide key/i }));
  expect(shown()).not.toContain(KEY);
  expect(box).toBeEnabled();

  // Copy always copies the raw key, never the display grouping.
  await user.click(screen.getByRole("button", { name: /copy key/i }));
  expect(await navigator.clipboard.readText()).toBe(KEY);

  await user.click(box);
  expect(next).toBeEnabled();
  await user.click(next);
  await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(acknowledged).toBe(true);
});

test("an operator-provided key is not shown, only confirmed", async () => {
  server.use(
    http.get("/api/v1/setup/encryption-key", () =>
      HttpResponse.json({
        source: "env",
        acknowledged: false,
        key: null,
        expired: false,
      }),
    ),
  );
  render(
    <TestProviders>
      <EncryptionKeyStep onDone={vi.fn()} />
    </TestProviders>,
  );
  expect(
    await screen.findByText(
      /supplied by you, through the FINPANEL_MASTER_KEY/i,
    ),
  ).toBeInTheDocument();
  expect(screen.queryByTestId("encryption-key")).toBeNull();
  expect(screen.queryByRole("button", { name: /copy key/i })).toBeNull();
  expect(
    screen.getByRole("checkbox", {
      name: /i have a copy of FINPANEL_MASTER_KEY/i,
    }),
  ).toBeInTheDocument();
  // Mandatory step: no skip affordances at all.
  expect(screen.queryByRole("button", { name: /skip/i })).toBeNull();
});

test("copying without revealing also unlocks the confirmation", async () => {
  server.use(
    http.get("/api/v1/setup/encryption-key", () =>
      HttpResponse.json({
        source: "generated",
        acknowledged: false,
        key: KEY,
        expired: false,
      }),
    ),
  );
  render(
    <TestProviders>
      <EncryptionKeyStep onDone={vi.fn()} />
    </TestProviders>,
  );
  const user = userEvent.setup();
  const box = await screen.findByRole("checkbox", {
    name: /i have saved this key/i,
  });
  expect(box).toBeDisabled();
  await user.click(screen.getByRole("button", { name: /copy key/i }));
  expect(box).toBeEnabled();
  expect(shown()).not.toContain(KEY); // still masked
});

test("a key whose reveal window closed points at the server and can still be confirmed", async () => {
  server.use(
    http.get("/api/v1/setup/encryption-key", () =>
      HttpResponse.json({
        source: "generated",
        acknowledged: false,
        key: null,
        expired: true,
      }),
    ),
  );
  render(
    <TestProviders>
      <EncryptionKeyStep onDone={vi.fn()} />
    </TestProviders>,
  );
  expect(
    await screen.findByText(/can no longer be shown here/i),
  ).toBeInTheDocument();
  expect(screen.queryByTestId("encryption-key")).toBeNull();
  expect(
    screen.getByRole("checkbox", { name: /i have saved this key/i }),
  ).toBeEnabled();
});
