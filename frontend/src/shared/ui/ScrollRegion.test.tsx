import { render, screen } from "@testing-library/react";
import { ScrollRegion } from "./ScrollRegion";

test("its layers stay inside it, under a dialog's sticky footer", () => {
  // The grid inside raises its sticky header and first column (z-10 to z-30) and the edge
  // fade (z-40). Without a stacking context of its own, those layers paint over whatever is
  // positioned outside the region, such as a dialog's sticky footer as the dialog scrolls.
  render(
    <ScrollRegion label="Sheet">
      <table />
    </ScrollRegion>,
  );
  const region = screen.getByRole("region", { name: "Sheet" });
  expect(region.parentElement).toHaveClass("isolate");
});
