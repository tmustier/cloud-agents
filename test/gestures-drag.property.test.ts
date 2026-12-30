import { createElement } from "react";
import type { MouseEvent, PointerEvent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { useDragNew } from "../web/drag-new.ts";
import { go } from "../web/hooks.ts";
import { gestureDocument } from "./gesture-events.ts";
import { fc } from "./property.ts";

vi.mock("../web/hooks.ts", () => ({ go: vi.fn() }));
vi.mock("../web/haptics.ts", () => ({ DRAG_SURFACE: ".drag-surface" }));

afterEach(() => vi.unstubAllGlobals());

declare const SyntheticEvent: {
  new (
    type: "pointerdown",
    fields: Pick<
      PointerEvent<HTMLButtonElement>,
      "button" | "isPrimary" | "currentTarget" | "pointerId" | "pointerType" | "clientX" | "clientY"
    >,
  ): PointerEvent<HTMLButtonElement>;
  new (type: "click", fields: { detail: number }): MouseEvent<HTMLButtonElement>;
};

function newButton(onPress: () => void) {
  vi.stubGlobal(
    "SyntheticEvent",
    class extends Event {
      constructor(type: string, fields: Partial<PointerEvent<HTMLButtonElement>>) {
        super(type);
        Object.defineProperties(this, Object.getOwnPropertyDescriptors(fields));
      }
    },
  );
  let handlers: ReturnType<typeof useDragNew> | undefined;
  function Button() {
    handlers = useDragNew({ current: null }, onPress);
    return null;
  }
  renderToStaticMarkup(createElement(Button));
  if (!handlers) {
    throw new Error("Button did not render");
  }
  return handlers;
}

const at = (name: string | undefined) => ({
  clientX: name === "garden" ? 100 : name === "rain" ? 200 : 300,
  clientY: 100,
});

const project = fc.constantFrom("garden", "rain", undefined);
const drag = fc.record({
  pointerType: fc.constantFrom("mouse", "touch"),
  across: fc.array(project, { minLength: 1 }),
  end: fc.constantFrom("release", "release", "Escape", "resize", "cancel"),
  lift: project,
});

it("drops the + where it lifts, never on a stale project or after cancellation", async () => {
  await fc.assert(
    fc.property(fc.array(drag, { minLength: 1 }), (drags) => {
      const layout = new EventTarget();
      const page = Object.assign(new EventTarget(), { matchMedia: () => layout });
      const root = { dataset: {} };
      const marks = new Set<string>();
      const projects = ["garden", "rain"].map((name) => ({
        dataset: { new: name },
        closest() {
          return this;
        },
        setAttribute: () => marks.add(name),
        removeAttribute: () => marks.delete(name),
      }));
      vi.stubGlobal("window", page);
      const doc = Object.assign(gestureDocument(), {
        documentElement: root,
        elementsFromPoint: (x: number) =>
          projects.filter(({ dataset }) => at(dataset.new).clientX === x),
      });
      const button = Object.assign(doc.createElement("button"), {
        style: { translate: "" },
        dataset: {},
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 40, bottom: 40 }),
      });
      const frames = new Set<number>();
      vi.stubGlobal("requestAnimationFrame", () => {
        frames.add(1);
        return 1;
      });
      vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
      const press = vi.fn();
      const handlers = newButton(press);
      for (const [pointerId, { pointerType, across, end, lift }] of drags.entries()) {
        vi.mocked(go).mockClear();
        const down = {
          pointerId,
          pointerType,
          isPrimary: true,
          button: 0,
          clientX: 20,
          clientY: 20,
          currentTarget: button,
        };
        page.dispatchEvent(new Event("pointerdown"));
        handlers.onPointerDown(new SyntheticEvent("pointerdown", down));
        const pointer = (type: string, name?: string, id = pointerId) =>
          page.dispatchEvent(Object.assign(new Event(type), { pointerId: id, ...at(name) }));
        for (const name of across) {
          pointer("pointermove", name);
          pointer("pointercancel", undefined, pointerId + 1);
          expect([...marks]).toEqual(name === undefined ? [] : [name]);
        }
        if (end === "Escape") {
          page.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
        }
        if (end === "resize") {
          layout.dispatchEvent(new Event("change"));
        }
        if (end === "cancel") {
          pointer("pointercancel");
        }
        pointer("pointerup", lift);
        expect(vi.mocked(go).mock.calls).toEqual(
          end === "release" && lift !== undefined ? [[lift]] : [],
        );
        if (end === "Escape") {
          handlers.onClick(new SyntheticEvent("click", { detail: 1 }));
        }
        expect(press).not.toHaveBeenCalled();
        expect([
          marks.size,
          frames.size,
          button.dataset,
          root.dataset,
          button.style.translate,
        ]).toEqual([0, 0, {}, {}, ""]);
      }
    }),
  );
});
