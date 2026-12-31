import { useEffect, useRef, useState } from "react";
import { glideRow } from "./row-glide.ts";
import { PanelHead } from "./panel.tsx";
import { DESKTOP_KEYS, DesktopSession } from "../clients/pi-roam/shared/desktop-session.ts";
import type {
  DesktopState,
  TouchMode,
  TrackpadPointer,
} from "../clients/pi-roam/shared/desktop-session.ts";
import { desktopSocket } from "./api.ts";
import { whileReading } from "./reading.ts";
import { KeyboardIcon, ProfilesIcon, TrackpadIcon } from "./icons.tsx";

const TOUCH_MODE_KEY = "cloud-agents.desktop-touch-mode";

function loadTouchMode(): TouchMode {
  try {
    return localStorage.getItem(TOUCH_MODE_KEY) === "trackpad" ? "trackpad" : "direct";
  } catch {
    return "direct";
  }
}

function said(state: DesktopState): string | undefined {
  switch (state.kind) {
    case "asleep":
    case "live":
      return undefined;
    case "starting":
      return "Starting the desktop…";
    case "reconnecting":
      return "Connecting again…";
    case "unsupported":
      return "This browser can't show it. Use a current Chrome, Edge or Safari.";
    case "failed":
      return `Trying again: ${state.reason}`;
  }
}

/** The agent's own desktop, to watch or to use. */
export function Desktop({ id, onProfile }: { id: string; onProfile: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const session = useRef<DesktopSession>(undefined);
  const [state, setState] = useState<DesktopState>({ kind: "starting" });
  const [touchMode, setTouchMode] = useState<TouchMode>(loadTouchMode);
  const [pointer, setPointer] = useState<TrackpadPointer>();
  const [modifiers, setModifiers] = useState<ReadonlyArray<number>>([]);
  const [dragHold, setDragHold] = useState(false);

  useEffect(() => {
    if (canvas.current === null) {
      return undefined;
    }
    const started = new DesktopSession(
      canvas.current,
      (channel, wake, signal) => desktopSocket(id, channel, wake, signal),
      setState,
      {
        whileReading,
        onPointer: (next) => {
          setPointer(next);
          if (!next.dragging) {
            setDragHold(false);
          }
        },
        onModifiers: setModifiers,
      },
    );
    session.current = started;
    return () => {
      started.stop();
      session.current = undefined;
    };
  }, [id]);

  useEffect(() => {
    session.current?.setTouchMode(touchMode);
  }, [id, touchMode]);

  const toggleTouchMode = () => {
    const next: TouchMode = touchMode === "trackpad" ? "direct" : "trackpad";
    setTouchMode(next);
    if (next === "direct") {
      setDragHold(false);
    }
    session.current?.setTouchMode(next);
    try {
      localStorage.setItem(TOUCH_MODE_KEY, next);
    } catch {
      // Ignore storage errors.
    }
  };

  const toggleDragHold = () => {
    const next = !dragHold;
    setDragHold(next);
    session.current?.setDragHold(next);
  };

  const note = said(state);
  const disabled = state.kind !== "live";
  const hasMod = (code: number) => modifiers.includes(code);

  return (
    <section className="desktop" aria-label="Desktop">
      <PanelHead title="Desktop">
        <button
          type="button"
          className="icon"
          aria-label="Chrome profile"
          title="Chrome profile"
          onClick={onProfile}
        >
          <ProfilesIcon />
        </button>
        <button
          type="button"
          className="icon only-touch"
          aria-label="Keyboard"
          disabled={disabled}
          onClick={() => session.current?.type()}
        >
          <KeyboardIcon />
        </button>
      </PanelHead>
      <div className="screen" data-dim={note === undefined ? undefined : ""}>
        <canvas ref={canvas} tabIndex={0} aria-label="The agent's desktop" />
        {pointer?.visible && (
          <span
            className="desktop-cursor"
            data-dragging={pointer.dragging ? "" : undefined}
            style={{
              left: `${pointer.x.toFixed(1)}px`,
              top: `${pointer.y.toFixed(1)}px`,
            }}
            aria-hidden="true"
          />
        )}
      </div>
      {state.kind === "asleep" && (
        <div className="note">
          <button type="button" onClick={() => session.current?.wake()}>
            Wake desktop
          </button>
        </div>
      )}
      {note !== undefined && (
        <p className="quiet note" role="status">
          {note}
        </p>
      )}
      <div
        ref={glideRow}
        className="desktop-keys only-touch"
        role="toolbar"
        aria-label="Desktop keys"
        onMouseDown={(event) => event.preventDefault()}
      >
        <button type="button" disabled={disabled} onClick={() => session.current?.paste()}>
          Paste
        </button>
        <button
          type="button"
          aria-label={touchMode === "trackpad" ? "Switch to direct tap" : "Switch to trackpad mode"}
          aria-pressed={touchMode === "trackpad"}
          title={touchMode === "trackpad" ? "Trackpad on" : "Direct tap on"}
          onClick={toggleTouchMode}
        >
          <TrackpadIcon />
        </button>
        {touchMode === "trackpad" && (
          <button
            type="button"
            disabled={disabled}
            aria-pressed={dragHold}
            onClick={toggleDragHold}
          >
            Hold
          </button>
        )}
        <button
          type="button"
          disabled={disabled}
          onClick={() => session.current?.tapKey(DESKTOP_KEYS.esc)}
        >
          Esc
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => session.current?.tapKey(DESKTOP_KEYS.tab)}
        >
          Tab
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-pressed={hasMod(DESKTOP_KEYS.ctrl)}
          onClick={() => session.current?.toggleModifier(DESKTOP_KEYS.ctrl)}
        >
          Ctrl
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-pressed={hasMod(DESKTOP_KEYS.alt)}
          onClick={() => session.current?.toggleModifier(DESKTOP_KEYS.alt)}
        >
          Alt
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-pressed={hasMod(DESKTOP_KEYS.shift)}
          onClick={() => session.current?.toggleModifier(DESKTOP_KEYS.shift)}
        >
          Shift
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-label="Left arrow"
          onClick={() => session.current?.tapKey(DESKTOP_KEYS.left)}
        >
          ←
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-label="Up arrow"
          onClick={() => session.current?.tapKey(DESKTOP_KEYS.up)}
        >
          ↑
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-label="Down arrow"
          onClick={() => session.current?.tapKey(DESKTOP_KEYS.down)}
        >
          ↓
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-label="Right arrow"
          onClick={() => session.current?.tapKey(DESKTOP_KEYS.right)}
        >
          →
        </button>
      </div>
    </section>
  );
}
