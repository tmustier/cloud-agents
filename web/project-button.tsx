import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";
import { ticks, ticksWhileHeld } from "./haptics.ts";
import type { HeldTicks } from "./haptics.ts";
import { HOLD_MS, indexAt, SLIDE_PX, SLIDE_TOUCH_PX } from "./hold-new.tsx";
import { ChevronIcon, ProjectsIcon } from "./icons.tsx";
import { followPress, isNear } from "./press.ts";
import type { Press } from "./press.ts";
import type { InProject } from "./sections.ts";
import { spendClick } from "./swipe.ts";

type Choice = { readonly key: string; readonly name: string; readonly project?: InProject };

const ALL: Choice = { key: "all", name: "All projects" };

const choiceOf = (project: InProject): Choice => ({
  key: project.id ?? "none",
  name: project.name,
  project,
});

export function ProjectButton({
  projects,
  picked,
  onPick,
}: {
  projects: ReadonlyArray<InProject>;
  picked: InProject | undefined;
  onPick: (project: { id: string | undefined } | undefined) => void;
}) {
  const [choices, setChoices] = useState<ReadonlyArray<Choice>>();
  const [over, setOver] = useState<number>();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const pressing = useRef<Press>(undefined);
  const haptics = useRef<HeldTicks>(undefined);
  const isOpen = choices !== undefined;
  const pickedKey = picked === undefined ? ALL.key : (picked.id ?? "none");

  useEffect(() => {
    if (button.current !== null) {
      haptics.current = ticksWhileHeld(button.current);
    }
    return () => {
      haptics.current?.stop();
      pressing.current?.end();
    };
  }, []);

  const open = (): ReadonlyArray<Choice> => {
    const next = [ALL, ...projects.map(choiceOf)];
    haptics.current?.tick();
    // The finger may lift before React would render the update.
    flushSync(() => setChoices(next));
    return next;
  };
  const close = useCallback(() => {
    setChoices(undefined);
    setOver(undefined);
  }, []);
  const pick = ({ project }: Choice) => {
    close();
    onPick(project === undefined ? undefined : { id: project.id });
  };

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    const key = (pressed: KeyboardEvent) => {
      const items = [...(menu.current?.querySelectorAll("button") ?? [])];
      const at = items.findIndex((item) => item.matches(":focus"));
      if (pressed.key === "Escape") {
        close();
        button.current?.focus();
      } else if (pressed.key === "ArrowUp") {
        items[Math.min(at + 1, items.length - 1)]?.focus();
      } else if (pressed.key === "ArrowDown") {
        items[Math.max(at - 1, 0)]?.focus();
      } else {
        return;
      }
      pressed.preventDefault();
      pressed.stopPropagation();
    };
    window.addEventListener("keydown", key, { capture: true });
    return () => window.removeEventListener("keydown", key, { capture: true });
  }, [isOpen, close]);

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary) {
      return;
    }
    const { pointerType, clientX: fromX, clientY: fromY } = event;
    const box = event.currentTarget.getBoundingClientRect();
    const slidesFrom = pointerType === "mouse" ? SLIDE_PX : SLIDE_TOUCH_PX;
    const wasOpen = isOpen;
    let shown = choices;
    let reached: number | undefined;
    pressing.current?.end();
    pressing.current = followPress(event.nativeEvent, {
      holdMs: HOLD_MS,
      held: () => {
        shown ??= open();
      },
      moved: ({ x, y }) => {
        if (Math.hypot(x - fromX, y - fromY) >= slidesFrom) {
          shown ??= open();
        }
        const next = indexAt(menu.current, y);
        if (next !== undefined && next !== reached) {
          haptics.current?.tick();
        }
        reached = next;
        setOver(next);
      },
      lifted: ({ x, y }) => {
        spendClick();
        const choice = shown?.[indexAt(menu.current, y) ?? -1];
        if (choice !== undefined) {
          pick(choice);
        } else if (!isNear(box, x, y) || wasOpen) {
          close();
        } else {
          shown ??= open();
        }
      },
      dropped: (why) => {
        if (why === "taken") {
          close();
        }
      },
    });
  };
  const onClick = () => {
    if (pressing.current?.takeClick() === true || !isOpen) {
      if (isOpen) {
        return;
      }
      open();
    } else {
      close();
    }
  };

  return (
    <div className="project-button only-narrow" data-open={isOpen ? "" : undefined}>
      <div className="veil" aria-hidden="true" onClick={close} />
      {choices !== undefined && (
        <ul ref={menu} className="foot-menu" role="menu" aria-label="Show threads in">
          {choices.map((choice, index) => (
            <li key={choice.key} role="none">
              <button
                ref={ticks}
                type="button"
                role="menuitemradio"
                aria-checked={choice.key === pickedKey}
                data-over={over === index ? "" : undefined}
                onClick={() => pick(choice)}
              >
                <span>{choice.name}</span>
                {choice.project !== undefined && (
                  <span className="count">{choice.project.count}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      <button
        ref={button}
        type="button"
        className="shows"
        aria-label={`Project: ${picked?.name ?? ALL.name}`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        data-picked={picked === undefined ? undefined : ""}
        onPointerDown={onPointerDown}
        onClick={onClick}
      >
        <ProjectsIcon />
        <span>{picked?.name ?? "All"}</span>
        <ChevronIcon />
      </button>
    </div>
  );
}
