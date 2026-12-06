import { createRef, type ComponentProps } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Compass } from "lucide-react";
import i18n from "@/shared/i18n";
import { TestProviders } from "@/test/providers";
import { IconTile } from "../IconTile";
import { TourCard } from "./TourCard";

type Props = ComponentProps<typeof TourCard>;

const floating = { top: 152, left: 384, docked: null } as const;

function renderCard(props: Partial<Props> = {}) {
  const handlers = {
    onNext: vi.fn(),
    onBack: vi.fn(),
    onEnd: vi.fn(),
    onStopAll: vi.fn(),
  };
  const all: Props = {
    mode: "step",
    tourName: "Expenses tour",
    title: "One month at a time",
    body: "Expenses shows one month. Move between months here.",
    count: { current: 2, total: 9 },
    nextLabel: "next",
    nextVariant: "primary",
    placement: floating,
    ...handlers,
    ...props,
  };
  render(
    <TestProviders>
      <TourCard {...all} />
    </TestProviders>,
  );
  return { ...handlers, dialog: screen.getByRole("dialog") };
}

function buttonNames(dialog: HTMLElement) {
  return within(dialog)
    .getAllByRole("button")
    .map((b) => b.getAttribute("aria-label") ?? b.textContent);
}

test("the opening card: title, body, step count, Not now then Start, and Stop showing tours below", async () => {
  const { dialog, onEnd, onNext, onStopAll } = renderCard({
    mode: "opening",
    title: "Expenses",
    body: "Where your entries are categorised, month by month.",
    icon: <IconTile icon={Compass} />,
    count: undefined,
    onBack: undefined,
    stepsLabel: i18n.t("tours.common.steps", { count: 5 }),
  });
  expect(
    within(dialog).getByRole("heading", { name: "Expenses" }),
  ).toBeVisible();
  expect(dialog).toHaveTextContent(
    "Where your entries are categorised, month by month.",
  );
  expect(dialog).toHaveTextContent("5 steps");
  // No counter and no × on an opening card.
  expect(dialog).not.toHaveTextContent(/of 9/);
  expect(
    within(dialog).queryByRole("button", { name: "End tour" }),
  ).not.toBeInTheDocument();
  // The dismissal before the primary; Stop showing tours on its own row below.
  expect(buttonNames(dialog)).toEqual([
    "Not now",
    "Start",
    "Stop showing tours",
  ]);
  const start = within(dialog).getByRole("button", { name: "Start" });
  expect(start.className).toContain("bg-primary");
  expect(
    within(dialog).getByRole("button", { name: "Not now" }).className,
  ).not.toContain("bg-primary");
  // Start is what the engine focuses on an opening card.
  expect(start).toHaveAttribute("data-tour-focus");

  const user = userEvent.setup();
  await user.click(within(dialog).getByRole("button", { name: "Not now" }));
  await user.click(start);
  await user.click(
    within(dialog).getByRole("button", { name: "Stop showing tours" }),
  );
  expect(onEnd).toHaveBeenCalledTimes(1);
  expect(onNext).toHaveBeenCalledTimes(1);
  expect(onStopAll).toHaveBeenCalledTimes(1);
});

test("an opening card names its body for screen readers", () => {
  const { dialog } = renderCard({
    mode: "opening",
    title: "Expenses",
    body: "Where your entries are categorised, month by month.",
    count: undefined,
    stepsLabel: "5 steps",
  });
  expect(dialog).toHaveAccessibleDescription(
    "Where your entries are categorised, month by month. 5 steps",
  );
});

test("a step card: counter, × End tour, Back on the left and Next as the primary", async () => {
  const { dialog, onBack, onNext, onEnd } = renderCard();
  expect(dialog).toHaveTextContent("2 of 9");
  expect(
    within(dialog).getByRole("heading", { name: "One month at a time" }),
  ).toBeVisible();
  expect(buttonNames(dialog)).toEqual(["End tour", "Back", "Next"]);
  const next = within(dialog).getByRole("button", { name: "Next" });
  expect(next.className).toContain("bg-primary");
  expect(next).toHaveAttribute("data-tour-focus");
  expect(
    within(dialog).getByRole("button", { name: "Back" }).className,
  ).not.toContain("bg-primary");
  // Stop showing tours lives on opening cards only.
  expect(
    within(dialog).queryByRole("button", { name: "Stop showing tours" }),
  ).not.toBeInTheDocument();

  const user = userEvent.setup();
  await user.click(within(dialog).getByRole("button", { name: "Back" }));
  await user.click(next);
  await user.click(within(dialog).getByRole("button", { name: "End tour" }));
  expect(onBack).toHaveBeenCalledTimes(1);
  expect(onNext).toHaveBeenCalledTimes(1);
  expect(onEnd).toHaveBeenCalledTimes(1);
});

test("the last step's Next reads Done", () => {
  const { dialog } = renderCard({
    count: { current: 9, total: 9 },
    nextLabel: "done",
  });
  expect(within(dialog).getByRole("button", { name: "Done" })).toBeVisible();
  expect(
    within(dialog).queryByRole("button", { name: "Next" }),
  ).not.toBeInTheDocument();
});

test("no Back on the first step", () => {
  const { dialog } = renderCard({
    count: { current: 1, total: 9 },
    onBack: undefined,
  });
  expect(buttonNames(dialog)).toEqual(["End tour", "Next"]);
});

test("a click step shows the instruction line, and Next steps back to secondary", () => {
  const { dialog } = renderCard({
    title: "Overview",
    body: "How this month compares with the months before and your usual spend.",
    action: "Open Overview",
    nextVariant: "secondary",
  });
  expect(dialog).toHaveTextContent("Open Overview");
  const next = within(dialog).getByRole("button", { name: "Next" });
  expect(next.className).not.toContain("bg-primary");
  // The engine focuses the highlighted control on a click step, not Next.
  expect(next).not.toHaveAttribute("data-tour-focus");
});

test("the welcome's last card carries its extra action after Done", () => {
  const { dialog } = renderCard({
    nextLabel: "done",
    nextVariant: "secondary",
    extra: <a href="/admin/accounts">Go to Accounts</a>,
  });
  const footer = within(dialog).getByRole("button", { name: "Done" })
    .parentElement as HTMLElement;
  expect(footer).toHaveTextContent(/Back.*Done.*Go to Accounts/);
});

test("a non-modal dialog named after the tour", () => {
  const { dialog } = renderCard();
  expect(dialog).toHaveAttribute("aria-modal", "false");
  expect(dialog).toHaveAccessibleName("Expenses tour");
  // Above the overlay (z-[70]) and the tooltips.
  expect(dialog.className).toContain("z-[71]");
});

test("each step is announced through a polite live region", () => {
  const { dialog } = renderCard();
  const live = dialog.querySelector('[aria-live="polite"]');
  expect(live).toHaveTextContent(
    i18n.t("tours.common.announce", {
      current: 2,
      total: 9,
      title: "One month at a time",
      body: "Expenses shows one month. Move between months here.",
    }),
  );
  expect(live).toHaveTextContent(
    "Step 2 of 9. One month at a time. Expenses shows one month. Move between months here.",
  );
  expect(live).toHaveClass("sr-only");
});

test("a click step's announcement ends with its instruction", () => {
  const { dialog } = renderCard({ action: "Open Overview" });
  expect(dialog.querySelector('[aria-live="polite"]')?.textContent).toMatch(
    /here\. Open Overview$/,
  );
});

test("a floating card is placed by its numbers; a docked one by its edge", () => {
  const { dialog } = renderCard();
  expect(dialog.style.top).toBe("152px");
  expect(dialog.style.left).toBe("384px");
  expect(dialog.className).toContain("w-[min(22rem,calc(100vw-32px))]");
});

test("docked at the bottom on a phone, across the window", () => {
  const { dialog } = renderCard({
    placement: { top: 424, left: 16, docked: "bottom" },
  });
  expect(dialog.style.top).toBe("");
  expect(dialog.className).toContain("inset-x-4");
  expect(dialog.className).toContain(
    "bottom-[max(16px,env(safe-area-inset-bottom))]",
  );
});

test("docked at the top when the bottom would cover the cut-out", () => {
  const { dialog } = renderCard({
    placement: { top: 16, left: 16, docked: "top" },
  });
  expect(dialog.className).toContain("top-4");
  expect(dialog.className).toContain("inset-x-4");
});

test("an opening card is wider", () => {
  const { dialog } = renderCard({ mode: "opening", count: undefined });
  expect(dialog.className).toContain("w-[min(25rem,calc(100vw-32px))]");
});

test("the card's element reaches the engine through its ref", () => {
  const ref = createRef<HTMLDivElement>();
  render(
    <TestProviders>
      <TourCard
        ref={ref}
        mode="step"
        tourName="Expenses tour"
        title="t"
        body="b"
        nextLabel="next"
        nextVariant="primary"
        onNext={() => {}}
        onEnd={() => {}}
        placement={floating}
      />
    </TestProviders>,
  );
  expect(ref.current).toBe(screen.getByRole("dialog"));
});
