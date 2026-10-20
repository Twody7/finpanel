import { createRef } from "react";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { CopyValue } from "./CopyValue";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function renderValue(kind?: "short" | "code" | "text") {
  render(
    <TestProviders>
      <CopyValue
        kind={kind}
        label="Redirect URL"
        value="https://finpanel.example/api/v1/banking/callback"
        copyLabel="Copy redirect URL"
      />
    </TestProviders>,
  );
  return userEvent.setup();
}

test("copies the value, reads Copied for two seconds and says so politely", async () => {
  const user = renderValue();
  const writeText = vi.spyOn(navigator.clipboard, "writeText");
  const button = screen.getByRole("button", { name: "Copy redirect URL" });
  await user.click(button);
  expect(writeText).toHaveBeenCalledWith(
    "https://finpanel.example/api/v1/banking/callback",
  );
  expect(button).toHaveTextContent("Copied");
  expect(
    screen.getByText("Copied", { selector: '[aria-live="polite"]' }),
  ).toBeInTheDocument();

  await act(() => new Promise((r) => setTimeout(r, 2100)));
  expect(button).toHaveTextContent("Copy");
  expect(button).not.toHaveTextContent("Copied");
});

test("a refused clipboard says so and leaves the value to copy by hand", async () => {
  const user = renderValue();
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
    new Error("denied"),
  );
  await user.click(screen.getByRole("button", { name: "Copy redirect URL" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn't copy. Select the text and copy it by hand.",
  );
  expect(
    screen.getByText(/finpanel\.example/, { selector: "code" }),
  ).toBeInTheDocument();
});

test("a short value can wrap after each slash", () => {
  renderValue();
  const code = screen.getByText(/finpanel\.example/, { selector: "code" });
  expect(code.querySelectorAll("wbr").length).toBeGreaterThan(3);
  expect(code.textContent).toBe(
    "https://finpanel.example/api/v1/banking/callback",
  );
});

test("a code block scrolls inside its own box and can be reached by keyboard", () => {
  renderValue("code");
  const block = screen.getByLabelText("Redirect URL");
  expect(block.tagName).toBe("PRE");
  expect(block).toHaveAttribute("tabindex", "0");
  expect(block.className).toContain("overflow-auto");
});

function renderDisplay() {
  render(
    <TestProviders>
      <CopyValue kind="display" value="ABCD-EFGH" copyLabel="Copy the code" />
    </TestProviders>,
  );
  return userEvent.setup();
}

test("a display value is large, selectable as a whole, and describes its Copy button", () => {
  renderDisplay();
  const value = screen.getByText("ABCD-EFGH");
  expect(value.tagName).toBe("CODE");
  expect(value.className).toContain("select-all");
  const button = screen.getByRole("button", { name: "Copy the code" });
  expect(button).toHaveAccessibleDescription("ABCD-EFGH");
  expect(button).toHaveTextContent("Copy");
});

test("a display value copies and says so politely", async () => {
  const user = renderDisplay();
  const writeText = vi.spyOn(navigator.clipboard, "writeText");
  const button = screen.getByRole("button", { name: "Copy the code" });
  await user.click(button);
  expect(writeText).toHaveBeenCalledWith("ABCD-EFGH");
  expect(button).toHaveTextContent("Copied");
  expect(
    screen.getByText("Copied", { selector: '[aria-live="polite"]' }),
  ).toBeInTheDocument();
});

test("a display value's refused clipboard says so and leaves the value on screen", async () => {
  const user = renderDisplay();
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
    new Error("denied"),
  );
  await user.click(screen.getByRole("button", { name: "Copy the code" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn't copy. Select the text and copy it by hand.",
  );
  expect(screen.getByText("ABCD-EFGH")).toBeInTheDocument();
});

test("buttonRef reaches the Copy button, so a dialog can put focus on it", () => {
  const ref = createRef<HTMLButtonElement>();
  render(
    <TestProviders>
      <CopyValue
        buttonRef={ref}
        kind="display"
        value="ABCD-EFGH"
        copyLabel="Copy the code"
      />
    </TestProviders>,
  );
  expect(ref.current).toBe(
    screen.getByRole("button", { name: "Copy the code" }),
  );
});
