import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import "./terminal.css";
import { shellSocket } from "../api.ts";
import { Loading } from "../cloud.tsx";
import { KeyboardIcon } from "../icons.tsx";
import { PanelHead } from "../panel.tsx";
import { formatError } from "../../src/parse.ts";
import type { TerminalSize } from "../../src/terminal.ts";
import { glideRow } from "../row-glide.ts";
import { GhosttyTerminal, MODE } from "./ghostty.ts";
import { arrowOf, pasted, typed, wheel, withControl } from "./keys.ts";
import type { Arrow } from "./keys.ts";
import { Screen } from "./screen.ts";
import { ShellLink } from "./shell-link.ts";
import type { LinkState } from "./shell-link.ts";

// agent-default (not a user rule): 2026-12-30 — how long a size holds before the shell is told, as while a keyboard slides in.
const SETTLE_MS = 160;
/** Of a letter, until it has been drawn. */
const CELL = { width: 7.5, height: 17 };

type Parts = Record<"box" | "content" | "rows" | "cursor" | "letters", HTMLElement> & {
  input: HTMLTextAreaElement;
};

/** What the keys below the terminal do, besides typing. */
type Hands = {
  type: (text: string) => void;
  arrow: (final: Arrow) => void;
  paste: (text: string) => void;
  focus: () => void;
};

/** Shows the shell of `agent` in `parts` until the returned function is called. */
function showShell(
  agent: string,
  parts: Parts,
  on: {
    state: (state: LinkState) => void;
    hands: (hands: Hands | undefined) => void;
    /** Whether the next letter is typed with Control, which holds for one. */
    takeControl: () => boolean;
  },
): () => void {
  const { box, content, rows, cursor, letters, input } = parts;
  const left = new AbortController();
  const { signal } = left;
  const screen = new Screen(rows, cursor);
  let terminal: GhosttyTerminal | undefined;
  let link: ShellLink | undefined;
  let isReplaying = true;
  let isAtEnd = true;
  let frameAsked = 0;

  const cell = () => {
    const { width, height } = letters.getBoundingClientRect();
    return { width: width / 10 || CELL.width, height: height || CELL.height };
  };
  const size = (): TerminalSize => {
    const { width, height } = cell();
    return {
      cols: Math.max(20, Math.floor(content.clientWidth / width)),
      rows: Math.max(4, Math.floor(box.clientHeight / height)),
    };
  };

  const draw = () => {
    frameAsked = 0;
    if (terminal === undefined) {
      return;
    }
    const { height } = cell();
    const above = terminal.history;
    terminal.look(isAtEnd ? 0 : Math.max(0, above - Math.round(box.scrollTop / height)));
    const frame = terminal.frame();
    if (frame === undefined) {
      return;
    }
    content.style.blockSize = `${(above + frame.rows) * height}px`;
    screen.draw(frame);
    if (isAtEnd) {
      box.scrollTop = box.scrollHeight;
    }
  };
  const ask = () => {
    frameAsked ||= requestAnimationFrame(draw);
  };

  const type = (text: string) => {
    isAtEnd = true;
    link?.type(text);
    ask();
  };
  const isOn = (mode: (typeof MODE)[keyof typeof MODE]) => terminal?.is(mode) === true;
  const paste = (text: string) => type(pasted(text, isOn(MODE.bracketedPaste)));

  box.addEventListener(
    "scroll",
    () => {
      isAtEnd = box.scrollHeight - box.clientHeight - box.scrollTop < cell().height;
      ask();
    },
    { passive: true, signal },
  );

  // A full-screen program scrolls itself: it has no rows above for the page to show.
  /** Returns how many of the pixels it took. */
  const turn = (pixels: number): number => {
    if (!isOn(MODE.alternateScreen)) {
      return 0;
    }
    const { height } = cell();
    const turned = Math.trunc(pixels / height);
    if (turned !== 0) {
      const hasMouse = [MODE.mouseClicks, MODE.mouseDrags, MODE.mouseMotion].some(isOn);
      const arrow = arrowOf(isOn(MODE.applicationCursor), turned > 0 ? "B" : "A");
      type(hasMouse ? wheel(turned, size(), isOn(MODE.mouseSgr)) : arrow.repeat(Math.abs(turned)));
    }
    return turned * height;
  };
  box.addEventListener(
    "touchstart",
    ({ target, touches }) => {
      let dragged = touches[0]?.clientY ?? 0;
      const lifted = new AbortController();
      const during = { passive: true, signal: AbortSignal.any([signal, lifted.signal]) };
      // What was touched goes on getting its events once it is redrawn, but they no longer reach what it was in.
      target?.addEventListener(
        "touchmove",
        (event) => {
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `target` is any EventTarget to TypeScript.
          const [finger, second] = (event as TouchEvent).touches;
          if (finger !== undefined && second === undefined) {
            dragged -= turn(dragged - finger.clientY);
          }
        },
        during,
      );
      for (const end of ["touchend", "touchcancel"]) {
        target?.addEventListener(end, () => lifted.abort(), during);
      }
    },
    { passive: true, signal },
  );
  box.addEventListener("wheel", ({ deltaY }) => void turn(deltaY), { passive: true, signal });

  const focus = () => input.focus({ preventScroll: true });
  box.addEventListener(
    "click",
    () => {
      if (getSelection()?.isCollapsed !== false) {
        focus();
      }
    },
    { signal },
  );
  input.addEventListener(
    "keydown",
    (event) => {
      if (event.isComposing) {
        return;
      }
      const isLetter = event.key.length === 1 && !event.ctrlKey && !event.metaKey;
      const text =
        isLetter && on.takeControl()
          ? withControl(event.key)
          : typed(event, isOn(MODE.applicationCursor));
      if (text !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        type(text);
      }
    },
    { signal },
  );
  // Android's keyboards say what was written, not which key.
  input.addEventListener(
    "beforeinput",
    (event) => {
      if (event.inputType === "deleteContentBackward" && input.value === "") {
        event.preventDefault();
        type("\u007F");
      }
    },
    { signal },
  );
  let isComposing = false;
  const takeWritten = () => {
    const text = input.value;
    input.value = "";
    if (text !== "") {
      type(on.takeControl() ? withControl(text) : text.replaceAll("\n", "\r"));
    }
  };
  input.addEventListener(
    "input",
    () => {
      if (!isComposing) {
        takeWritten();
      }
    },
    { signal },
  );
  input.addEventListener(
    "compositionstart",
    () => {
      isComposing = true;
    },
    { signal },
  );
  input.addEventListener(
    "compositionend",
    () => {
      isComposing = false;
      takeWritten();
    },
    { signal },
  );
  input.addEventListener(
    "paste",
    (event) => {
      event.preventDefault();
      paste(event.clipboardData?.getData("text/plain") ?? "");
    },
    { signal },
  );

  let settling: ReturnType<typeof setTimeout> | undefined;
  let told: TerminalSize | undefined;
  const resize = () => {
    const now = size();
    if (terminal !== undefined && (now.cols !== told?.cols || now.rows !== told.rows)) {
      told = now;
      const { width, height } = cell();
      terminal.resize(now.cols, now.rows, width, height);
      link?.resize(now);
      ask();
    }
  };
  const watched = new ResizeObserver(() => {
    if (isAtEnd) {
      box.scrollTop = box.scrollHeight;
    }
    clearTimeout(settling);
    settling = setTimeout(resize, SETTLE_MS);
  });
  watched.observe(box);
  // Its font may come after it.
  watched.observe(letters);
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "visible") {
        link?.check();
      }
    },
    { signal },
  );

  on.state({ kind: "connecting", tries: 0 });
  void GhosttyTerminal.load().then(
    (loaded) => {
      if (signal.aborted) {
        loaded.free();
        return;
      }
      terminal = loaded;
      link = new ShellLink((asked) => shellSocket(agent, asked), size, {
        attached: () => {
          isReplaying = true;
          told = size();
          loaded.blank(told.cols, told.rows);
          ask();
        },
        bytes: (bytes) => {
          loaded.write(bytes);
          const replies = loaded.replies();
          // What asked for them in the past has long had its answer.
          if (!isReplaying) {
            link?.send(replies);
          }
          ask();
        },
        state: (state) => {
          if (state.kind === "live") {
            isReplaying = false;
          }
          on.state(state);
        },
      });
      on.hands({
        type,
        arrow: (final) => type(arrowOf(isOn(MODE.applicationCursor), final)),
        paste,
        focus,
      });
    },
    (error: unknown) => {
      if (!signal.aborted) {
        on.state({ kind: "failed", reason: formatError(error) });
      }
    },
  );

  return () => {
    left.abort();
    clearTimeout(settling);
    cancelAnimationFrame(frameAsked);
    watched.disconnect();
    on.hands(undefined);
    link?.close();
    terminal?.free();
    terminal = undefined;
  };
}

function Note({ state, again }: { state: LinkState; again: () => void }) {
  const [words, button] =
    state.kind === "failed"
      ? [state.reason, "Try again"]
      : state.kind === "exited"
        ? ["This shell has ended.", "Start another"]
        : ["It was opened somewhere else.", "Use it here"];
  return (
    <div className="terminal-note" role="status">
      {state.kind === "connecting" ? (
        <Loading
          says={state.tries < 2 ? "Starting the shell…" : "Couldn’t get through. Trying again…"}
        />
      ) : (
        <>
          <p>{words}</p>
          <button type="button" onClick={again}>
            {button}
          </button>
        </>
      )}
    </div>
  );
}

const ARROWS: ReadonlyArray<[label: string, name: string, final: Arrow]> = [
  ["←", "Left arrow", "D"],
  ["↑", "Up arrow", "A"],
  ["↓", "Down arrow", "B"],
  ["→", "Right arrow", "C"],
];

/** A shell in the agent's own sandbox. */
export function ShellView({ id }: { id: string }) {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLElement>(null);
  const letters = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const hasControl = useRef(false);
  const [holdsControl, setHoldsControl] = useState(false);
  const [hands, setHands] = useState<Hands>();
  const [state, setState] = useState<LinkState>({ kind: "connecting", tries: 0 });
  const [visit, setVisit] = useState(0);
  const holdControl = (next: boolean) => {
    hasControl.current = next;
    setHoldsControl(next);
  };

  useEffect(() => {
    if (
      box.current === null ||
      content.current === null ||
      rows.current === null ||
      cursor.current === null ||
      letters.current === null ||
      input.current === null
    ) {
      return undefined;
    }
    const parts = {
      box: box.current,
      content: content.current,
      rows: rows.current,
      cursor: cursor.current,
      letters: letters.current,
      input: input.current,
    };
    // On glass this would bring the keyboard up over what there is to read.
    if (matchMedia("(pointer: fine)").matches) {
      parts.input.focus({ preventScroll: true });
    }
    return showShell(id, parts, {
      state: setState,
      hands: setHands,
      takeControl: () => {
        const has = hasControl.current;
        if (has) {
          hasControl.current = false;
          setHoldsControl(false);
        }
        return has;
      },
    });
  }, [id, visit]);

  const isLive = state.kind === "live";
  const key = (label: ReactNode, name: string, press: (of: Hands) => void) => (
    <button
      type="button"
      aria-label={name}
      disabled={!isLive || hands === undefined}
      onClick={() => hands !== undefined && press(hands)}
    >
      {label}
    </button>
  );
  return (
    <section className="shell-page" aria-label="Terminal">
      <PanelHead title="Terminal">
        <button
          type="button"
          className="icon only-touch"
          aria-label="Keyboard"
          disabled={!isLive}
          onClick={() => hands?.focus()}
        >
          <KeyboardIcon />
        </button>
      </PanelHead>
      <div className="terminal-place">
        <div ref={box} className="terminal" data-live={isLive ? "" : undefined}>
          <div ref={content} className="terminal-inside">
            <div className="terminal-screen">
              <div ref={rows} className="terminal-rows" />
              <i ref={cursor} className="terminal-cursor" hidden />
              <textarea
                ref={input}
                className="terminal-input"
                aria-label="Terminal"
                rows={1}
                autoCapitalize="off"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
              />
            </div>
          </div>
          <span ref={letters} className="cell-size" aria-hidden="true">
            MMMMMMMMMM
          </span>
        </div>
        {!isLive && <Note state={state} again={() => setVisit((times) => times + 1)} />}
      </div>
      <div
        ref={glideRow}
        className="desktop-keys only-touch"
        role="toolbar"
        aria-label="Terminal keys"
        // Keeps the keyboard as it is, open or not.
        onMouseDown={(event) => event.preventDefault()}
      >
        {key("Esc", "Escape", ({ type }) => type("\u001B"))}
        {key("Tab", "Tab", ({ type }) => type("\t"))}
        <button
          type="button"
          aria-pressed={holdsControl}
          disabled={!isLive}
          onClick={() => holdControl(!hasControl.current)}
        >
          Ctrl
        </button>
        {ARROWS.map(([label, name, final]) => (
          <span key={final}>{key(label, name, ({ arrow }) => arrow(final))}</span>
        ))}
        {key("^C", "Control C", ({ type }) => type("\u0003"))}
        {key("Paste", "Paste", ({ paste }) => {
          void navigator.clipboard.readText().then(paste, () => {});
        })}
        {key("⏎", "Enter", ({ type }) => type("\r"))}
      </div>
    </section>
  );
}
