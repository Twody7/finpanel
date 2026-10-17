import { StrictMode } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { NotificationsPanel } from "./NotificationsPanel";
import type { Notification } from "./useNotifications";

const critical: Notification = {
  key: "consent:c1:expired",
  tone: "critical",
  title: "Access to Revolut has expired",
  body: "Balances stop updating.",
  to: "/admin/accounts",
  dismissable: false,
};
const warning: Notification = {
  key: "consent:c2:14d",
  tone: "warning",
  title: "Bank X access expires in 9 days",
  body: "Reconnect before then.",
  to: "/admin/accounts",
  dismissable: true,
};

function show(list: Notification[], onDismiss = vi.fn()) {
  render(
    <TestProviders>
      <NotificationsPanel
        open
        onClose={() => {}}
        notifications={list}
        onDismiss={onDismiss}
        onDismissAll={() => {}}
      />
    </TestProviders>,
  );
  return screen.getByRole("dialog", { name: /notifications/i });
}

test("an empty drawer says everything is caught up and offers no Dismiss all", () => {
  const drawer = show([]);
  expect(within(drawer).getByText(/all caught up/i)).toBeInTheDocument();
  expect(
    within(drawer).queryByRole("button", { name: /dismiss all/i }),
  ).toBeNull();
});

test("critical cards say they clear when fixed and have no dismiss button", async () => {
  const onDismiss = vi.fn();
  const drawer = show([critical, warning], onDismiss);
  expect(within(drawer).getByText(/fix this to clear it/i)).toBeInTheDocument();
  expect(
    within(drawer).queryByRole("button", {
      name: /dismiss: access to revolut/i,
    }),
  ).toBeNull();
  await userEvent
    .setup()
    .click(within(drawer).getByRole("button", { name: /dismiss: bank x/i }));
  expect(onDismiss).toHaveBeenCalledWith("consent:c2:14d");
});

test("the empty drawer names backups among what it reports", () => {
  const drawer = show([]);
  expect(
    within(drawer).getByText(
      "Bank, sync and backup problems will show up here.",
    ),
  ).toBeInTheDocument();
});

test("while the drawer is open the toasts sit inside it, where they can be reached", () => {
  // A modal drawer makes the rest of the page inert, like a Dialog.
  const drawer = show([warning]);
  expect(drawer).toContainElement(
    document.querySelector<HTMLElement>("[data-toasts]"),
  );
});

test("under StrictMode, as the app runs in development, the open drawer still holds the toasts", () => {
  render(
    <StrictMode>
      <TestProviders>
        <NotificationsPanel
          open
          onClose={() => {}}
          notifications={[warning]}
          onDismiss={() => {}}
          onDismissAll={() => {}}
        />
      </TestProviders>
    </StrictMode>,
  );
  expect(
    screen.getByRole("dialog", { name: /notifications/i }),
  ).toContainElement(document.querySelector<HTMLElement>("[data-toasts]"));
});

test("the backdrop closes the drawer, but a press that starts inside it never does", async () => {
  const onClose = vi.fn();
  render(
    <TestProviders>
      <NotificationsPanel
        open
        onClose={onClose}
        notifications={[warning]}
        onDismiss={() => {}}
        onDismissAll={() => {}}
      />
    </TestProviders>,
  );
  const drawer = screen.getByRole("dialog", { name: /notifications/i });
  // Pressed on a card's text, released over the page: the click lands on the <dialog>.
  fireEvent.pointerDown(within(drawer).getByText(warning.title));
  fireEvent.pointerUp(drawer);
  fireEvent.click(drawer);
  expect(onClose).not.toHaveBeenCalled();

  await userEvent.setup().click(drawer);
  expect(onClose).toHaveBeenCalledTimes(1);
});
