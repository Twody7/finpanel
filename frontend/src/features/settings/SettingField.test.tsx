import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SettingField } from "./SettingField";
import { TestProviders } from "@/test/providers";
import type { SettingView } from "./useSettings";

const pemItem: SettingView = {
  key: "enable_banking.private_key",
  type: "pem",
  is_secret: true,
  group: "enable_banking",
  label_key: "settings.eb.private_key",
  is_set: false,
  hint: null,
  value: null,
};

function Wrapper() {
  const [draft, setDraft] = useState<string | undefined>(undefined);
  return (
    <SettingField
      item={pemItem}
      draft={draft}
      replacing={false}
      onDraft={setDraft}
      onReplace={() => {}}
      onCancelReplace={() => {}}
      onClear={() => {}}
    />
  );
}

test("choosing a PEM file fills the textarea and shows the filename", async () => {
  render(
    <TestProviders>
      <Wrapper />
    </TestProviders>,
  );
  const user = userEvent.setup();
  // The manual-entry inputs live under a collapsed <details>; open it first.
  await user.click(screen.getByText(/i already have a private key/i));
  expect(screen.getByText(/no file selected/i)).toBeInTheDocument();

  const pem =
    "-----BEGIN PRIVATE KEY-----\nMIIBVwIBADANBgkqhkiG9w0B\n-----END PRIVATE KEY-----";
  const file = new File([pem], "my-key.pem", { type: "text/plain" });
  const input = screen.getByLabelText(/upload pem file/i);
  await user.upload(input, file);

  expect(await screen.findByText("my-key.pem")).toBeInTheDocument();
  await vi.waitFor(() =>
    expect(screen.getByLabelText(/private key \(pem\)/i)).toHaveValue(pem),
  );
});
