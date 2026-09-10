import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EncryptionKeyStep } from "./EncryptionKeyStep";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

const KEY = "9xK2vQ8pR4mL7nT1sW5yB0cF3dH6jZ+aE9gU2iO4kM=";

test("shows a generated key once, and continues only after the owner confirms saving it", async () => {
  let acknowledged = false;
  server.use(
    http.get("/api/v1/setup/encryption-key", () =>
      HttpResponse.json({
        source: "generated",
        acknowledged,
        key: acknowledged ? null : KEY,
      }),
    ),
    http.post("/api/v1/setup/encryption-key/ack", () => {
      acknowledged = true;
      return HttpResponse.json({
        source: "generated",
        acknowledged: true,
        key: null,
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
  expect(await screen.findByTestId("encryption-key")).toHaveTextContent(KEY);
  const next = screen.getByRole("button", { name: /^continue$/i });
  expect(next).toBeDisabled();

  await user.click(screen.getByRole("button", { name: /copy key/i }));
  expect(await navigator.clipboard.readText()).toBe(KEY);

  await user.click(
    screen.getByRole("checkbox", { name: /i have saved this key/i }),
  );
  expect(next).toBeEnabled();
  await user.click(next);
  await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(acknowledged).toBe(true);
});

test("an operator-provided key is not shown, only confirmed", async () => {
  server.use(
    http.get("/api/v1/setup/encryption-key", () =>
      HttpResponse.json({ source: "env", acknowledged: false, key: null }),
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
