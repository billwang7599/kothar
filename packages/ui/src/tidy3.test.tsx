// @vitest-environment jsdom
import { Tooltip } from "radix-ui";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { sliderUnderBox } from "./chat.tsx";
import { PanelToggle } from "./controls.tsx";
import { reloadPanelWidths, ResizeHandle, type Panel } from "./panel-width.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let container: HTMLElement;

beforeEach(() => {
  localStorage.clear();
  reloadPanelWidths();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
});

const handle = (panel: Panel) => {
  act(() => root.render(<ResizeHandle panel={panel} />));
  return container
    .querySelector<HTMLElement>('[role="separator"]')!
    .className.split(" ");
};

test("the sidebar handles take 24 px, reaching 20 px into the side with no scrollbar", () => {
  expect(handle("sidebar")).toEqual(
    expect.arrayContaining(["w-24", "-right-20"]),
  );
  expect(handle("context")).toEqual(
    expect.arrayContaining(["w-24", "-left-4"]),
  );
});

test("the handle keeps a thin line and its focus ring", () => {
  const classes = handle("sidebar");
  expect(classes).toEqual(
    expect.arrayContaining([
      "before:w-5",
      "hover:before:bg-accent/40",
      "focus-visible:outline-2",
    ]),
  );
  expect(classes).not.toContain("hover:bg-accent/40");
});

test("a panel toggle sits above a resize handle beside it", () => {
  act(() =>
    root.render(
      <Tooltip.Provider>
        <PanelToggle
          side="left"
          label="Left sidebar"
          noun="left sidebar"
          open
          toggle={() => {}}
        />
      </Tooltip.Provider>,
    ),
  );
  expect(
    container.querySelector('button[aria-label="Left sidebar"]')!.className,
  ).toContain("z-20");
});

test("the message box makes room for the Chat width slider only when the slider would sit under it", () => {
  expect(sliderUnderBox(760, 1100)).toBe(false);
  expect(sliderUnderBox(760, 600)).toBe(true);
  expect(sliderUnderBox(760, 900)).toBe(true);
});
