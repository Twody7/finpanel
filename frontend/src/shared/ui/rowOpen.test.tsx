import { createPortal } from "react-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { useRowOpen } from "./rowOpen";

function Row({
  onOpen,
  outside,
}: {
  onOpen: () => void;
  outside?: React.ReactNode;
}) {
  const handlers = useRowOpen(onOpen);
  return (
    <>
      <div data-testid="row" {...handlers}>
        <span>Corner Grocer</span>
        <button type="button">Act</button>
        <a href="#x">Link</a>
        <input aria-label="Field" />
        <select aria-label="Pick">
          <option>One</option>
        </select>
        <textarea aria-label="Notes" />
        <label>
          <span>Label text</span>
        </label>
        <details>
          <summary>More</summary>
        </details>
        <div role="menu">
          <span>Menu item</span>
        </div>
        <div role="switch" aria-checked="false">
          <span>Switch</span>
        </div>
        <div data-row-control>
          <span>Control cell</span>
        </div>
        {createPortal(<span>In a portal</span>, document.body)}
      </div>
      {outside}
    </>
  );
}

function click(el: Element, init: MouseEventInit = {}) {
  fireEvent.mouseDown(el, { button: 0, clientX: 10, clientY: 10, ...init });
  fireEvent.click(el, { button: 0, clientX: 10, clientY: 10, ...init });
}

afterEach(() => document.getSelection()?.removeAllRanges());

test("a plain click on the row opens it", () => {
  const onOpen = vi.fn();
  render(<Row onOpen={onOpen} />);
  click(screen.getByText("Corner Grocer"));
  click(screen.getByTestId("row"));
  expect(onOpen).toHaveBeenCalledTimes(2);
});

test.each(["metaKey", "ctrlKey", "shiftKey", "altKey"])(
  "a click with %s does not open it",
  (key) => {
    const onOpen = vi.fn();
    render(<Row onOpen={onOpen} />);
    click(screen.getByText("Corner Grocer"), { [key]: true });
    expect(onOpen).not.toHaveBeenCalled();
  },
);

test("a secondary-button click does not open it", () => {
  const onOpen = vi.fn();
  render(<Row onOpen={onOpen} />);
  click(screen.getByText("Corner Grocer"), { button: 1 });
  expect(onOpen).not.toHaveBeenCalled();
});

test.each([
  ["a button", "Act"],
  ["a link", "Link"],
  ["a label", "Label text"],
  ["a summary", "More"],
  ["a menu", "Menu item"],
  ["a switch", "Switch"],
  ["a control cell", "Control cell"],
])("a click inside %s does not open it", (_, text) => {
  const onOpen = vi.fn();
  render(<Row onOpen={onOpen} />);
  click(screen.getByText(text));
  expect(onOpen).not.toHaveBeenCalled();
});

test.each(["Field", "Pick", "Notes"])(
  "a click on the %s form control does not open it",
  (name) => {
    const onOpen = vi.fn();
    render(<Row onOpen={onOpen} />);
    click(screen.getByLabelText(name));
    expect(onOpen).not.toHaveBeenCalled();
  },
);

test("a click inside a portal rendered from the row does not open it", () => {
  const onOpen = vi.fn();
  render(<Row onOpen={onOpen} />);
  click(screen.getByText("In a portal"));
  expect(onOpen).not.toHaveBeenCalled();
});

test("a drag of 5px or more does not open it; less does", () => {
  const onOpen = vi.fn();
  render(<Row onOpen={onOpen} />);
  const text = screen.getByText("Corner Grocer");
  fireEvent.mouseDown(text, { button: 0, clientX: 10, clientY: 10 });
  fireEvent.click(text, { button: 0, clientX: 15, clientY: 10 });
  expect(onOpen).not.toHaveBeenCalled();
  fireEvent.mouseDown(text, { button: 0, clientX: 10, clientY: 10 });
  fireEvent.click(text, { button: 0, clientX: 13, clientY: 13 });
  expect(onOpen).toHaveBeenCalledTimes(1);
});

test("a click that leaves text selected in the row does not open it", () => {
  const onOpen = vi.fn();
  render(<Row onOpen={onOpen} />);
  const text = screen.getByText("Corner Grocer");
  fireEvent.mouseDown(text, { button: 0, clientX: 10, clientY: 10 });
  document.getSelection()!.selectAllChildren(text);
  fireEvent.click(text, { button: 0, clientX: 10, clientY: 10 });
  expect(onOpen).not.toHaveBeenCalled();
});

test("text selected outside the row does not stop it opening", () => {
  const onOpen = vi.fn();
  render(<Row onOpen={onOpen} outside={<p>Elsewhere</p>} />);
  document.getSelection()!.selectAllChildren(screen.getByText("Elsewhere"));
  click(screen.getByText("Corner Grocer"));
  expect(onOpen).toHaveBeenCalledTimes(1);
});

test("a click that closes an open menu or picker only closes it", () => {
  const onOpen = vi.fn();
  render(
    <Row
      onOpen={onOpen}
      outside={
        <button type="button" aria-haspopup="menu" aria-expanded="true">
          More actions
        </button>
      }
    />,
  );
  click(screen.getByText("Corner Grocer"));
  expect(onOpen).not.toHaveBeenCalled();
});
