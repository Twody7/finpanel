import { useRef, useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Dialog } from "./Dialog";
import { DetailList } from "./DetailList";
import { RowViewDialog } from "./RowViewDialog";
import { TestProviders } from "@/test/providers";

function Editor({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      title="Edit transaction"
      initialFocus={ref}
    >
      <input aria-label="Description" ref={ref} defaultValue="Corner Grocer" />
      <button type="button" onClick={onClose}>
        Cancel
      </button>
    </Dialog>
  );
}

function setup({ editable = true } = {}) {
  const onClose = vi.fn();
  render(
    <TestProviders>
      <RowViewDialog
        title="Corner Grocer"
        subtitle="Added by hand · Cash wallet"
        lead="−42.80 €"
        note={editable ? undefined : "From the bank."}
        onClose={onClose}
        editLabel="Edit transaction"
        renderEditor={
          editable ? (back: () => void) => <Editor onClose={back} /> : undefined
        }
      >
        <DetailList items={[{ label: "Date", value: "12 Nov 2026" }]} />
      </RowViewDialog>
    </TestProviders>,
  );
  return onClose;
}

test("the view shows its title, subtitle, lead figure and facts, in a md dialog", () => {
  setup();
  const dialog = screen.getByRole("dialog", { name: "Corner Grocer" });
  expect(dialog).toHaveClass("w-[min(40rem,92vw)]");
  expect(screen.getByText("Added by hand · Cash wallet")).toBeInTheDocument();
  expect(screen.getByText("−42.80 €")).toBeInTheDocument();
  expect(screen.getByText("12 Nov 2026")).toBeInTheDocument();
  // No footer buttons: the close button and the pencil are the only ones.
  expect(screen.getAllByRole("button")).toHaveLength(2);
});

test("the pencil is named by editLabel, sits before the close button and has focus on open", () => {
  setup();
  const pencil = screen.getByRole("button", { name: "Edit transaction" });
  expect(pencil).toHaveFocus();
  expect(
    pencil.compareDocumentPosition(
      screen.getByRole("button", { name: "Close" }),
    ),
  ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

test("without an editor there is no pencil, the note shows and the heading has focus", () => {
  setup({ editable: false });
  expect(
    screen.queryByRole("button", { name: "Edit transaction" }),
  ).not.toBeInTheDocument();
  expect(screen.getByText("From the bank.")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Corner Grocer" })).toHaveFocus();
});

test("the pencil turns the same dialog into the editor, titled as the editor", async () => {
  setup();
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Edit transaction" }));
  expect(document.querySelectorAll("dialog")).toHaveLength(1);
  expect(
    screen.getByRole("dialog", { name: "Edit transaction" }),
  ).toBeInTheDocument();
  expect(screen.queryByText("12 Nov 2026")).not.toBeInTheDocument();
  // The pencil is hidden while editing; the close button stays.
  expect(
    screen.queryByRole("button", { name: "Edit transaction" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Description" })).toHaveFocus();
});

test("the editor's Cancel goes back to the view, with focus on the pencil", async () => {
  const onClose = setup();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Edit transaction" }));
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(
    screen.getByRole("dialog", { name: "Corner Grocer" }),
  ).toBeInTheDocument();
  expect(screen.getByText("12 Nov 2026")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Edit transaction" }),
  ).toHaveFocus();
  expect(onClose).not.toHaveBeenCalled();
});

test("Escape in the editor goes back to the view; Escape in the view closes", async () => {
  const onClose = setup();
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Edit transaction" }));
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(
    screen.getByRole("button", { name: "Edit transaction" }),
  ).toHaveFocus();
  expect(onClose).not.toHaveBeenCalled();
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("the close button closes everything, from the view or the editor", async () => {
  const onClose = setup();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Edit transaction" }));
  await user.click(screen.getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledTimes(2);
});

test("closing gives focus back through returnFocus once the view is gone", async () => {
  function Page() {
    const [open, setOpen] = useState(true);
    const row = useRef<HTMLButtonElement>(null);
    return (
      <>
        <button type="button" ref={row}>
          Corner Grocer row
        </button>
        {open && (
          <RowViewDialog
            title="Corner Grocer"
            onClose={() => setOpen(false)}
            returnFocus={() => row.current?.focus()}
          >
            <p>facts</p>
          </RowViewDialog>
        )}
      </>
    );
  }
  render(
    <TestProviders>
      <Page />
    </TestProviders>,
  );
  await userEvent.setup().click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Corner Grocer row" }),
  ).toHaveFocus();
});

test("a Dialog in the view's own content is an ordinary dialog, not hosted", () => {
  render(
    <TestProviders>
      <RowViewDialog title="Corner Grocer" onClose={() => {}}>
        <Dialog open onClose={() => {}} title="Value history">
          <p>history</p>
        </Dialog>
      </RowViewDialog>
    </TestProviders>,
  );
  expect(document.querySelectorAll("dialog")).toHaveLength(2);
  expect(
    screen.getByRole("dialog", { name: "Corner Grocer" }),
  ).toBeInTheDocument();
});

test("an editor whose row stops being editable while it is open leaves edit mode: the view, its heading focused", async () => {
  function Host() {
    const [editable, setEditable] = useState(true);
    const edit = editable
      ? {
          editLabel: "Edit transaction",
          renderEditor: () => (
            <Dialog open size="md" onClose={() => {}} title="Edit it">
              <button type="button" onClick={() => setEditable(false)}>
                Save
              </button>
            </Dialog>
          ),
        }
      : {};
    return (
      <RowViewDialog title="Corner Grocer" onClose={() => {}} {...edit}>
        <DetailList items={[{ label: "Date", value: "12 Nov 2026" }]} />
      </RowViewDialog>
    );
  }
  render(
    <TestProviders>
      <Host />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Edit transaction" }));
  const dialog = screen.getByRole("dialog", { name: "Edit it" });
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(dialog).toHaveAccessibleName("Corner Grocer");
  expect(screen.getByText("12 Nov 2026")).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Edit transaction" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Corner Grocer" })).toHaveFocus();
});
