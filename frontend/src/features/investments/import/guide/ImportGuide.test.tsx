import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { Dialog } from "@/shared/ui/Dialog";
import type { Broker } from "../api";
import { ImportGuide } from "./ImportGuide";

function show(broker: Broker) {
  const view = render(<ImportGuide broker={broker} />, {
    wrapper: TestProviders,
  });
  return { user: userEvent.setup(), ...view };
}

const toggle = () => screen.getByRole("button", { name: "How to export" });

test("closed by default; the button opens and closes the steps", async () => {
  const { user } = show("xtb");
  expect(toggle()).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("list")).not.toBeInTheDocument();
  await user.click(toggle());
  expect(toggle()).toHaveAttribute("aria-expanded", "true");
  expect(screen.getAllByRole("listitem")).toHaveLength(4);
  expect(screen.getByText("Names vary by language")).toBeInTheDocument();
  await user.click(toggle());
  expect(screen.queryByRole("list")).not.toBeInTheDocument();
});

test("the steps follow the broker and the open state stays across a switch", async () => {
  const { user, rerender } = show("xtb");
  await user.click(toggle());
  expect(screen.getByText("New report")).toBeInTheDocument();
  expect(screen.getByText("Generate")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Full guide" })).toHaveAttribute(
    "href",
    "https://github.com/Twody7/finpanel/blob/main/docs/guides/investments.md#from-xtb",
  );
  rerender(<ImportGuide broker="degiro" />);
  expect(toggle()).toHaveAttribute("aria-expanded", "true");
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  expect(screen.queryByText("New report")).not.toBeInTheDocument();
  expect(screen.getByText("Portfolio.csv")).toBeInTheDocument();
  expect(screen.getByText("Transactions.csv")).toBeInTheDocument();
  expect(screen.getByText(/Both on the same day/)).toBeInTheDocument();
  expect(screen.getAllByRole("img", { name: "download icon" })).toHaveLength(2);
  expect(screen.getByRole("link", { name: "Full guide" })).toHaveAttribute(
    "href",
    expect.stringMatching(/investments\.md#from-degiro$/),
  );
});

test("a thumbnail opens the full image in a dialog, which closes on its own", async () => {
  const { user } = show("degiro");
  await user.click(toggle());
  // Two screenshots on step 1, one each on the others.
  expect(screen.getAllByRole("button", { name: /^Enlarge: / })).toHaveLength(4);
  const thumb = screen.getByRole("button", {
    name: "Enlarge: DEGIRO: Inbox, Transactions",
  });
  await user.click(thumb);
  const dialog = screen.getByRole("dialog", {
    name: "DEGIRO: Inbox, Transactions",
  });
  expect(
    within(dialog).getByRole("presentation", { hidden: true }),
  ).toHaveAttribute("src", "/guide/brokers/degiro-03-inbox-transactions.webp");
  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  // Focus goes back to the thumbnail it came from.
  await waitFor(() => expect(thumb).toHaveFocus());
});

test("Escape on the image closes only it, not the guarded dialog around it", async () => {
  const onClose = vi.fn();
  const user = userEvent.setup();
  render(
    <Dialog open guardClose title="Outer" onClose={onClose}>
      <ImportGuide broker="xtb" />
    </Dialog>,
    { wrapper: TestProviders },
  );
  await user.click(toggle());
  await user.click(
    screen.getByRole("button", {
      name: "Enlarge: XTB: History reports, New report",
    }),
  );
  const image = screen.getByRole("dialog", {
    name: "XTB: History reports, New report",
  });
  // What the browser fires on the topmost dialog when Escape is pressed.
  fireEvent(image, new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog", { name: /History reports/ })).toBeNull();
  expect(screen.getByRole("dialog", { name: "Outer" })).toBeInTheDocument();
  expect(onClose).not.toHaveBeenCalled();
});

test("a screenshot that fails to load shows a placeholder of the same box", async () => {
  const { user } = show("xtb");
  await user.click(toggle());
  const thumb = screen.getByRole("button", {
    name: "Enlarge: XTB: New report, From, To, Generate",
  });
  fireEvent.error(within(thumb).getByRole("presentation", { hidden: true }));
  expect(
    screen.queryByRole("button", {
      name: "Enlarge: XTB: New report, From, To, Generate",
    }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("img", { name: /XTB: New report, From, To, Generate/ }),
  ).toBeInTheDocument();
});
