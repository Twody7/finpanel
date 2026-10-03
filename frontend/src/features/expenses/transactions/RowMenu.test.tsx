import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { RowMenu } from "./RowMenu";

const items = [
  { label: "Edit", onSelect: vi.fn() },
  { label: "Delete", onSelect: vi.fn() },
];

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <RowMenu
      label="More"
      items={items}
      tabbable
      open={open}
      onOpenChange={setOpen}
    />
  );
}

function rect(top: number, bottom: number, right: number): DOMRect {
  return {
    top,
    bottom,
    right,
    left: right - 30,
    width: 30,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON: () => ({}),
  };
}

function openAt(r: DOMRect) {
  render(<Harness />);
  const trigger = screen.getByRole("button", { name: "More" });
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(r);
  fireEvent.click(trigger);
  return trigger;
}

describe("RowMenu popup positioning", () => {
  it("is fixed to the viewport, right-aligned under the trigger", () => {
    vi.stubGlobal("innerHeight", 800);
    vi.stubGlobal("innerWidth", 1000);
    openAt(rect(100, 130, 900));
    const menu = screen.getByRole("menu");
    expect(menu.className).toContain("fixed");
    expect(menu.style.top).toBe("134px");
    expect(menu.style.right).toBe("100px");
  });

  it("opens upward when there is no room below", () => {
    vi.stubGlobal("innerHeight", 800);
    vi.stubGlobal("innerWidth", 1000);
    openAt(rect(750, 780, 900));
    const menu = screen.getByRole("menu");
    expect(menu.style.bottom).toBe("54px");
    expect(menu.style.top).toBe("");
  });

  it("closes on scroll without stealing focus", () => {
    vi.stubGlobal("innerHeight", 800);
    vi.stubGlobal("innerWidth", 1000);
    const trigger = openAt(rect(100, 130, 900));
    fireEvent.scroll(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).not.toBe(trigger);
  });

  it("closes on resize", () => {
    vi.stubGlobal("innerHeight", 800);
    vi.stubGlobal("innerWidth", 1000);
    openAt(rect(100, 130, 900));
    fireEvent(window, new Event("resize"));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
