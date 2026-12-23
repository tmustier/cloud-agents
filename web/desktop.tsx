import { useEffect, useRef, useState } from "react";
import { DesktopSession } from "../clients/pi-roam/desktop-session.ts";
import type { DesktopState } from "../clients/pi-roam/desktop-session.ts";
import { api } from "./api.ts";
import { back } from "./hooks.ts";
import { BackIcon, KeyboardIcon } from "./icons.tsx";

function said(state: DesktopState): string | undefined {
  switch (state.kind) {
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
export function Desktop({ id }: { id: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const session = useRef<DesktopSession>(undefined);
  const [state, setState] = useState<DesktopState>({ kind: "starting" });
  useEffect(() => {
    if (canvas.current === null) {
      return undefined;
    }
    const started = new DesktopSession(
      canvas.current,
      async (channel) => {
        await api.startDesktop(id);
        const url = new URL(`/api/agents/${id}/desktop/${channel}`, location.href);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        return new WebSocket(url);
      },
      setState,
    );
    session.current = started;
    return () => started.stop();
  }, [id]);
  const note = said(state);
  return (
    <section className="desktop" aria-label="Desktop">
      <header className="bar">
        <button
          type="button"
          className="icon"
          aria-label="Back to the chat"
          onClick={() => back(`/a/${id}`)}
        >
          <BackIcon />
        </button>
        <h1>Desktop</h1>
        <button
          type="button"
          className="icon only-touch"
          aria-label="Keyboard"
          disabled={state.kind !== "live"}
          onClick={() => session.current?.type()}
        >
          <KeyboardIcon />
        </button>
      </header>
      <div className="screen" data-dim={note === undefined ? undefined : ""}>
        <canvas ref={canvas} tabIndex={0} aria-label="The agent's desktop" />
      </div>
      {note !== undefined && (
        <p className="quiet note" role="status">
          {note}
        </p>
      )}
    </section>
  );
}
