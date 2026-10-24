import { render, screen } from "@testing-library/react";
import { Button } from "./Button";

// Dark theme's --primary and --danger are light colours: white on them is 3.3:1 and 2.8:1.
// The filled variants must use the --on-* foreground token, never a literal white.
test("filled variants take their foreground from the on-* tokens", () => {
  render(
    <>
      <Button variant="primary">Save</Button>
      <Button variant="danger">Delete</Button>
    </>,
  );
  const primary = screen.getByRole("button", { name: "Save" });
  const danger = screen.getByRole("button", { name: "Delete" });
  expect(primary).toHaveClass("bg-primary", "text-on-primary");
  expect(primary).not.toHaveClass("text-white");
  expect(danger).toHaveClass("bg-danger", "text-on-danger");
  expect(danger).not.toHaveClass("text-white");
});

// A `loading` button used to be visually identical to a disabled one: `aria-busy` and
// `disabled:opacity-50` fired, but nothing on screen actually said "working". Every async
// action in the app (Save, Revoke, Reconnect, Continue, Run now, Sync all) depends on this.
test("a loading button renders a spinner ahead of its label and keeps aria-busy", () => {
  render(<Button loading>Save</Button>);
  const button = screen.getByRole("button", { name: "Save" });
  expect(button).toHaveAttribute("aria-busy", "true");
  const spinner = button.querySelector("svg[aria-hidden='true']");
  expect(spinner).toBeInTheDocument();
  expect(spinner).toHaveClass("animate-spin");
  // The spinner must precede the label so it reads as "working" rather than trailing decoration.
  expect(button.firstElementChild).toBe(spinner);
  expect(button.textContent).toBe("Save");
});

test("a normal button renders no spinner and no aria-busy attribute", () => {
  render(<Button>Save</Button>);
  const button = screen.getByRole("button", { name: "Save" });
  expect(button).not.toHaveAttribute("aria-busy");
  expect(button.querySelector("svg")).not.toBeInTheDocument();
});

// Secondary once shared the card colour exactly - no border, no shadow - and vanished on a
// card. Cards are bg-surface now, which secondary shares, so its strong border is what makes
// it a button; it must never lose it.
test("the secondary variant carries a strong border on its surface ground", () => {
  render(<Button variant="secondary">Test connection</Button>);
  const button = screen.getByRole("button", { name: "Test connection" });
  expect(button).toHaveClass("border", "border-border-strong", "bg-surface");
});

test("the danger-outline variant is an outlined button with danger text and no fill", () => {
  render(<Button variant="danger-outline">Regenerate</Button>);
  const button = screen.getByRole("button", { name: "Regenerate" });
  expect(button).toHaveClass("border", "bg-surface", "text-danger");
  expect(button).not.toHaveClass("bg-danger");
  expect(button).not.toHaveClass("text-text");
});

// Investments' Buy and Sell only (owner decision, Ruling 44): a light green and red outline
// on the secondary shape, an exception to "green is never a button". The text stays the body
// colour, and neither is filled.
test("the buy and sell variants are outlined in success and danger, with body text", () => {
  render(
    <>
      <Button variant="buy">Buy</Button>
      <Button variant="sell">Sell</Button>
    </>,
  );
  const buy = screen.getByRole("button", { name: "Buy" });
  const sell = screen.getByRole("button", { name: "Sell" });
  expect(buy).toHaveClass(
    "border",
    "border-success/60",
    "bg-surface",
    "text-text",
  );
  expect(sell).toHaveClass(
    "border",
    "border-danger/50",
    "bg-surface",
    "text-text",
  );
  for (const b of [buy, sell]) {
    expect(b).not.toHaveClass(
      "bg-success",
      "bg-danger",
      "text-success",
      "text-danger",
    );
  }
});

// "Green is never a button" (Brand Kit v2) holds everywhere but the one recorded owner
// decision: the success colour appears in the `buy` variant alone, and only Investments'
// holding rows use `buy` and `sell`.
const sources = import.meta.glob<string>("../../**/*.tsx", {
  query: "?raw",
  import: "default",
  eager: true,
});

test("green is never a button, except Investments' Buy (Ruling 44)", () => {
  // Vite keys a file beside this one as "./Button.tsx".
  const button = sources["./Button.tsx"]!;
  const variants = button.slice(
    button.indexOf("const variants"),
    button.indexOf("const sizes"),
  );
  const green = variants
    .split("\n")
    .filter((l) => /\bsuccess\b/.test(l))
    .map((l) => l.trim().split(":")[0]);
  expect(green).toEqual(["buy"]);
  const users = Object.entries(sources)
    .filter(([file]) => !/\.test\.tsx$/.test(file))
    .filter(([, text]) => /variant=["{]+\s*["']?(?:buy|sell)["']/.test(text))
    .map(([file]) => file.replace(/^(\.\.\/)+/, ""));
  expect(users).toEqual(["features/investments/HoldingGroup.tsx"]);
});
