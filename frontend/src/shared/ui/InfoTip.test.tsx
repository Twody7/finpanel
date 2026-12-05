import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InfoTip } from "./InfoTip";
import { registerModalSlot } from "./modalLayer";

/** The visible bubble: the one copy of the words that is not the sr-only description. */
const bubble = () =>
  document.querySelector<HTMLElement>("[data-infotip-bubble]");

afterEach(() => {
  vi.useRealTimers();
});

test("the trigger is described by the tip, which screen readers hear without opening it", () => {
  render(
    <InfoTip
      label="2 prices are out of date"
      tone="warning"
      tip="Out of date: BTC, NVD."
    />,
  );
  const trigger = screen.getByRole("button", {
    name: "2 prices are out of date",
  });
  expect(trigger).toHaveAttribute("type", "button");
  expect(trigger).toHaveAccessibleDescription("Out of date: BTC, NVD.");
  // Nothing on screen until asked.
  expect(bubble()).toBe(null);
});

test("with children, the children name the trigger", () => {
  render(
    <InfoTip tip="All from the market: nothing added or taken out.">
      <span className="sr-only">Market up</span> 2.1%
    </InfoTip>,
  );
  expect(
    screen.getByRole("button", { name: "Market up 2.1%" }),
  ).toHaveAccessibleDescription(
    "All from the market: nothing added or taken out.",
  );
});

test("hover shows the bubble after a short delay, and the bubble is hidden from screen readers", async () => {
  vi.useFakeTimers();
  render(<InfoTip label="More" tip="The words" />);
  const trigger = screen.getByRole("button", { name: "More" });
  fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
  expect(bubble()).toBe(null);
  act(() => vi.advanceTimersByTime(300));
  expect(bubble()).toHaveTextContent("The words");
  expect(bubble()).toHaveAttribute("aria-hidden", "true");
  // Moving onto the bubble keeps it: it can be hovered (WCAG 1.4.13).
  fireEvent.pointerLeave(trigger, { pointerType: "mouse" });
  fireEvent.pointerEnter(bubble()!, { pointerType: "mouse" });
  act(() => vi.advanceTimersByTime(500));
  expect(bubble()).not.toBe(null);
  // Leaving both closes it, after a grace period.
  fireEvent.pointerLeave(bubble()!, { pointerType: "mouse" });
  act(() => vi.advanceTimersByTime(100));
  expect(bubble()).not.toBe(null);
  act(() => vi.advanceTimersByTime(100));
  expect(bubble()).toBe(null);
});

test("keyboard focus shows it at once and Esc hides it, focus staying put", async () => {
  render(<InfoTip label="More" tip="The words" />);
  const user = userEvent.setup();
  await user.tab();
  const trigger = screen.getByRole("button", { name: "More" });
  expect(trigger).toHaveFocus();
  expect(bubble()).toHaveTextContent("The words");
  await user.keyboard("{Escape}");
  expect(bubble()).toBe(null);
  expect(trigger).toHaveFocus();
});

test("a click pins it open; a second click or a click outside closes it", async () => {
  render(
    <>
      <InfoTip label="More" tip="The words" />
      <button type="button">Elsewhere</button>
    </>,
  );
  const user = userEvent.setup();
  const trigger = screen.getByRole("button", { name: "More" });
  await user.click(trigger);
  expect(bubble()).toHaveTextContent("The words");
  // Pinned: the pointer leaving does not close it.
  await user.unhover(trigger);
  expect(bubble()).not.toBe(null);
  await user.click(trigger);
  expect(bubble()).toBe(null);

  await user.click(trigger);
  expect(bubble()).not.toBe(null);
  await user.click(screen.getByRole("button", { name: "Elsewhere" }));
  expect(bubble()).toBe(null);
});

test("a tap pins it as a click does (touch has no hover)", () => {
  render(<InfoTip label="More" tip="The words" />);
  const trigger = screen.getByRole("button", { name: "More" });
  fireEvent.pointerEnter(trigger, { pointerType: "touch" });
  fireEvent.click(trigger);
  expect(bubble()).toHaveTextContent("The words");
  // Outside: a tap elsewhere closes it.
  fireEvent.pointerDown(document.body);
  expect(bubble()).toBe(null);
});

test("the icon trigger takes its tone", () => {
  render(<InfoTip label="Left out" tone="warning" tip="No price yet: ABC." />);
  const svg = screen
    .getByRole("button", { name: "Left out" })
    .querySelector("svg")!;
  expect(svg).toHaveClass("text-warning");
  expect(svg).toHaveAttribute("aria-hidden", "true");
});

describe("inside an open modal", () => {
  // A modal <dialog> sits in the browser's top layer: a bubble left at the end of the page
  // would be under it, so it goes in the innermost open modal's slot.
  test("the bubble renders in the modal's slot, and at the end of the page with none", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<InfoTip label="More" tip="The words" />);
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(bubble()!.parentElement).toBe(document.body);
    unmount();

    const slot = document.createElement("div");
    document.body.append(slot);
    const release = registerModalSlot(slot);
    try {
      render(<InfoTip label="More" tip="The words" />);
      await user.click(screen.getByRole("button", { name: "More" }));
      expect(bubble()!.parentElement).toBe(slot);
    } finally {
      release();
      slot.remove();
    }
  });
});
