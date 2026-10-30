import { render } from "@testing-library/react";
import { logoTone } from "@/features/investments/InstrumentLogo";
import { ChildMark, childLetter } from "./ChildMark";

test("the mark is the name's first letter, upper-cased, in the name's tint", () => {
  expect(childLetter("mira")).toBe("M");
  expect(childLetter("éva")).toBe("É");
  expect(childLetter("  maria")).toBe("M");
  const { container } = render(<ChildMark name="Mira" />);
  const mark = container.firstElementChild!;
  expect(mark).toHaveAttribute("aria-hidden", "true");
  expect(mark).toHaveTextContent("M");
  expect(mark).toHaveAttribute("data-tone", String(logoTone("Mira")));
  expect(mark.className).toContain(`bg-chart-${logoTone("Mira")}/20`);
});
