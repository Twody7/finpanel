import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { ScheduleFields } from "./ScheduleFields";
import type { ScheduleDraft } from "./schedule";

function Harness({
  initial = { frequency: "monthly", due_month: null, months: [] },
  onChange,
  error,
}: {
  initial?: ScheduleDraft;
  onChange?: (d: ScheduleDraft) => void;
  error?: string;
}) {
  const [v, setV] = useState<ScheduleDraft>(initial);
  return (
    <TestProviders>
      <ScheduleFields
        value={v}
        error={error}
        onChange={(d) => {
          setV(d);
          onChange?.(d);
        }}
      />
    </TestProviders>
  );
}

const chips = () =>
  within(screen.getByRole("radiogroup", { name: "Due in" })).getAllByRole(
    "radio",
  );

describe("ScheduleFields", () => {
  it("shows no month chips for monthly", () => {
    render(<Harness />);
    expect(screen.queryByRole("radiogroup", { name: "Due in" })).toBeNull();
    expect(screen.getByRole("radio", { name: "Every month" })).toBeChecked();
  });

  it("picking Every year shows the chips with none picked", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.click(screen.getByRole("radio", { name: "Every year" }));
    expect(onChange).toHaveBeenCalledWith({
      frequency: "yearly",
      due_month: null,
      months: [],
    });
    expect(chips()).toHaveLength(12);
    expect(chips().some((c) => c.getAttribute("aria-checked") === "true")).toBe(
      false,
    );
  });

  it("picking a chip sets due_month; chips have full month names", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.click(screen.getByRole("radio", { name: "Every year" }));
    await userEvent.click(screen.getByRole("radio", { name: "March" }));
    expect(onChange).toHaveBeenLastCalledWith({
      frequency: "yearly",
      due_month: 3,
      months: [],
    });
    expect(screen.getByRole("radio", { name: "March" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "March" })).toHaveTextContent(
      "Mar",
    );
  });

  it("quarterly names the other three months once one is picked", async () => {
    render(<Harness />);
    await userEvent.click(
      screen.getByRole("radio", { name: "Every 3 months" }),
    );
    expect(screen.queryByText(/Also due in/)).toBeNull();
    await userEvent.click(screen.getByRole("radio", { name: "November" }));
    expect(
      screen.getByText("Also due in February, May and August."),
    ).toBeInTheDocument();
  });

  it("yearly has no hint", async () => {
    render(
      <Harness initial={{ frequency: "yearly", due_month: 3, months: [] }} />,
    );
    expect(screen.queryByText(/Also due in/)).toBeNull();
  });

  it("monthly hides the chips but keeps the pick for switching back", async () => {
    render(
      <Harness initial={{ frequency: "yearly", due_month: 3, months: [] }} />,
    );
    await userEvent.click(screen.getByRole("radio", { name: "Every month" }));
    expect(screen.queryByRole("radiogroup", { name: "Due in" })).toBeNull();
    await userEvent.click(screen.getByRole("radio", { name: "Every year" }));
    expect(screen.getByRole("radio", { name: "March" })).toBeChecked();
  });

  it("arrow keys move and select, Home and End jump", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    screen.getByRole("radio", { name: "Every month" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Every 3 months" })).toBeChecked();
    await userEvent.keyboard("{End}");
    expect(screen.getByRole("radio", { name: "Custom" })).toBeChecked();
    await userEvent.keyboard("{Home}");
    expect(screen.getByRole("radio", { name: "Every month" })).toBeChecked();
    await userEvent.keyboard("{ArrowLeft}");
    expect(screen.getByRole("radio", { name: "Custom" })).toBeChecked();
  });

  it("chips use a roving tab stop and arrow keys select", async () => {
    render(
      <Harness initial={{ frequency: "yearly", due_month: 3, months: [] }} />,
    );
    expect(screen.getByRole("radio", { name: "March" })).toHaveAttribute(
      "tabindex",
      "0",
    );
    expect(screen.getByRole("radio", { name: "April" })).toHaveAttribute(
      "tabindex",
      "-1",
    );
    screen.getByRole("radio", { name: "March" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "April" })).toBeChecked();
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("radio", { name: "May" })).toBeChecked();
  });

  it("with no pick, the first chip is the tab stop", () => {
    render(
      <Harness
        initial={{ frequency: "yearly", due_month: null, months: [] }}
      />,
    );
    expect(screen.getByRole("radio", { name: "January" })).toHaveAttribute(
      "tabindex",
      "0",
    );
  });

  it("offers four choices, Custom last", () => {
    render(<Harness />);
    expect(
      within(screen.getByRole("radiogroup", { name: "How often" }))
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["Every month", "Every 3 months", "Every year", "Custom"]);
  });

  it("custom months toggle on and off, each its own tab stop", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.click(screen.getByRole("radio", { name: "Custom" }));
    const group = screen.getByRole("group", { name: "Due in" });
    const toggles = within(group).getAllByRole("button");
    expect(toggles).toHaveLength(12);
    expect(toggles.some((b) => b.getAttribute("tabindex") === "-1")).toBe(
      false,
    );
    await userEvent.click(screen.getByRole("button", { name: "September" }));
    await userEvent.click(screen.getByRole("button", { name: "January" }));
    await userEvent.click(screen.getByRole("button", { name: "April" }));
    await userEvent.click(screen.getByRole("button", { name: "September" }));
    expect(onChange).toHaveBeenLastCalledWith({
      frequency: "custom",
      due_month: null,
      months: [1, 4],
    });
    expect(screen.getByRole("button", { name: "January" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "September" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("custom starts from the quarterly cycle already picked", async () => {
    render(
      <Harness
        initial={{ frequency: "quarterly", due_month: 2, months: [] }}
      />,
    );
    await userEvent.click(screen.getByRole("radio", { name: "Custom" }));
    const pressed = within(screen.getByRole("group", { name: "Due in" }))
      .getAllByRole("button")
      .filter((b) => b.getAttribute("aria-pressed") === "true")
      .map((b) => b.getAttribute("aria-label"));
    expect(pressed).toEqual(["February", "May", "August", "November"]);
  });

  it("says when all twelve are ticked", () => {
    const all = Array.from({ length: 12 }, (_, i) => i + 1);
    render(
      <Harness
        initial={{ frequency: "custom", due_month: null, months: all }}
      />,
    );
    expect(screen.getByText("That's every month.")).toBeInTheDocument();
  });

  it("shows the parent's error under the chips", () => {
    render(
      <Harness
        initial={{ frequency: "yearly", due_month: null, months: [] }}
        error="Pick the month it's due"
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Pick the month it's due",
    );
  });
});
