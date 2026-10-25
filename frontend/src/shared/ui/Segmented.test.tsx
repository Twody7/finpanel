import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { Segmented } from "./Segmented";

type Pick = "a" | "b" | "c";
const OPTIONS: { value: Pick; label: string }[] = [
  { value: "a", label: "First" },
  { value: "b", label: "Second" },
  { value: "c", label: "Third" },
];

function Harness({ onChange }: { onChange?: (v: Pick) => void }) {
  const [value, setValue] = useState<Pick>("a");
  return (
    <Segmented
      label="Range"
      options={OPTIONS}
      value={value}
      onChange={(v) => {
        setValue(v);
        onChange?.(v);
      }}
    />
  );
}

test("a labelled toggle group: one pressed button per option, each in the tab order", async () => {
  const user = userEvent.setup();
  const changes: Pick[] = [];
  render(<Harness onChange={(v) => changes.push(v)} />);
  const group = screen.getByRole("group", { name: "Range" });
  const buttons = screen.getAllByRole("button");
  expect(buttons.map((b) => b.textContent)).toEqual([
    "First",
    "Second",
    "Third",
  ]);
  expect(buttons.map((b) => b.getAttribute("aria-pressed"))).toEqual([
    "true",
    "false",
    "false",
  ]);
  expect(group).toHaveClass("bg-surface-subtle");

  // Keyboard: Tab reaches every button, Enter and Space choose; focus stays put.
  await user.tab();
  expect(screen.getByRole("button", { name: "First" })).toHaveFocus();
  await user.tab();
  await user.tab();
  expect(screen.getByRole("button", { name: "Third" })).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("button", { name: "Third" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await user.tab({ shift: true });
  await user.keyboard(" ");
  expect(screen.getByRole("button", { name: "Second" })).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "First" }));
  await user.click(screen.getByRole("button", { name: "Second" }));
  expect(changes).toEqual(["c", "b", "a", "b"]);
  // The selected button carries the raised look; the others the hover tint.
  expect(screen.getByRole("button", { name: "Second" })).toHaveClass(
    "bg-surface",
    "font-medium",
  );
  expect(screen.getByRole("button", { name: "First" })).toHaveClass(
    "hover:bg-surface/60",
  );
});
