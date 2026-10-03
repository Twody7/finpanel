import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider, useToast } from "./Toast";

function Pusher({ keys }: { keys: (string | undefined)[] }) {
  const toast = useToast();
  return (
    <button
      onClick={() =>
        keys.forEach((key) =>
          toast.push({ kind: "success", message: "Saved", dedupeKey: key }),
        )
      }
    >
      go
    </button>
  );
}

const show = async (keys: (string | undefined)[]) => {
  render(
    <ToastProvider>
      <Pusher keys={keys} />
    </ToastProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: "go" }));
};

test("identical toasts collapse into one", async () => {
  await show([undefined, undefined]);
  expect(screen.getAllByText("Saved")).toHaveLength(1);
});

test("toasts with different keys are both kept", async () => {
  await show(["a", "b"]);
  expect(screen.getAllByText("Saved")).toHaveLength(2);
});
