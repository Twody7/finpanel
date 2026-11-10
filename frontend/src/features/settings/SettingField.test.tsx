import { useState } from "react";
import { render, screen, within } from "@testing-library/react";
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

test("a setting with choices is a select of them, each named by its group's label", async () => {
  const onDraft = vi.fn();
  render(
    <TestProviders>
      <SettingField
        item={{
          key: "expenses.search_engine",
          type: "string",
          is_secret: false,
          group: "search",
          label_key: "settings.search.engine",
          is_set: false,
          hint: null,
          value: "google",
          choices: ["google", "duckduckgo", "bing"],
        }}
        draft={undefined}
        replacing={false}
        onDraft={onDraft}
        onReplace={() => {}}
        onCancelReplace={() => {}}
        onClear={() => {}}
      />
    </TestProviders>,
  );
  const select = screen.getByLabelText("Search engine");
  expect(select.tagName).toBe("SELECT");
  expect(select).toHaveValue("google");
  expect(
    within(select)
      .getAllByRole("option")
      .map((o) => o.textContent),
  ).toEqual(["Google", "DuckDuckGo", "Bing"]);
  await userEvent.setup().selectOptions(select, "bing");
  expect(onDraft).toHaveBeenCalledWith("bing");
});

test("a choice setting shows its draft over the saved value", () => {
  render(
    <TestProviders>
      <SettingField
        item={{
          key: "expenses.search_engine",
          type: "string",
          is_secret: false,
          group: "search",
          label_key: "settings.search.engine",
          is_set: true,
          hint: null,
          value: "google",
          choices: ["google", "duckduckgo", "bing"],
        }}
        draft="duckduckgo"
        replacing={false}
        onDraft={() => {}}
        onReplace={() => {}}
        onCancelReplace={() => {}}
        onClear={() => {}}
      />
    </TestProviders>,
  );
  expect(screen.getByLabelText("Search engine")).toHaveValue("duckduckgo");
});

test("a secret input's wrapper stretches, so the input matches its text sibling", () => {
  render(
    <TestProviders>
      <SettingField
        item={{
          key: "gdrive.client_secret",
          type: "string",
          is_secret: true,
          group: "gdrive",
          label_key: "settings.gdrive.client_secret",
          is_set: false,
          hint: null,
          value: null,
        }}
        draft=""
        replacing={false}
        onDraft={() => {}}
        onReplace={() => {}}
        onCancelReplace={() => {}}
        onClear={() => {}}
      />
    </TestProviders>,
  );
  const wrapper = document.querySelector("input[type=password]")!.parentElement!
    .parentElement!;
  expect(wrapper).toHaveClass("flex-col");
  expect(wrapper).not.toHaveClass("items-start");
});

test("a switch says what it does when its copy has a hint, and announces it", () => {
  render(
    <TestProviders>
      <SettingField
        item={{
          key: "investments.fetch_logos",
          type: "boolean",
          is_secret: false,
          group: "pricing",
          label_key: "settings.pricing.fetch_logos",
          is_set: false,
          hint: null,
          value: true,
        }}
        draft={undefined}
        replacing={false}
        onDraft={() => {}}
        onReplace={() => {}}
        onCancelReplace={() => {}}
        onClear={() => {}}
      />
    </TestProviders>,
  );
  const control = screen.getByRole("switch", {
    name: "Fetch logos for your holdings",
  });
  expect(control).toBeChecked();
  expect(control).toHaveAccessibleDescription(
    "finpanel downloads each listing's logo once, by its ticker, and keeps it.",
  );
});

test("the sector lookups' switch says what it asks Yahoo Finance, and by what", () => {
  render(
    <TestProviders>
      <SettingField
        item={{
          key: "investments.fetch_sectors",
          type: "boolean",
          is_secret: false,
          group: "pricing",
          label_key: "settings.pricing.fetch_sectors",
          is_set: false,
          hint: null,
          value: true,
        }}
        draft={undefined}
        replacing={false}
        onDraft={() => {}}
        onReplace={() => {}}
        onCancelReplace={() => {}}
        onClear={() => {}}
      />
    </TestProviders>,
  );
  const control = screen.getByRole("switch", {
    name: "Look up sectors for your holdings",
  });
  expect(control).toBeChecked();
  expect(control).toHaveAccessibleDescription(
    "About once a month, finpanel asks Yahoo Finance which sector each stock is in and how each fund spreads across sectors, by the listing's symbol only.",
  );
});
