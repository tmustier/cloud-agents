import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { heightFor, rememberHeight, useUnmeasured } from "./view-cover.tsx";
import { CHANNEL } from "../src/live-page.ts";
import { useColorScheme } from "./color-scheme.ts";
import type { ColorScheme } from "./color-scheme.ts";
import { writeInFrame } from "./keyboard.ts";
import { said } from "./live-answers.ts";
import type { LiveAnswers, Told } from "./live-answers.ts";

/** Undefined where nobody can answer: a chat that is only read. */
export const LiveAnswersContext = createContext<LiveAnswers | undefined>(undefined);

export type LivePagePhase =
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly height: number | undefined }
  | { readonly phase: "failed" }
  | { readonly phase: "stopped" };

/** A web page the agent sent, running in the chat. With an `option`, it is told to draw that one. */
export function LivePage({
  id,
  src,
  name,
  option,
  onHeight,
}: {
  id: string;
  src: string;
  name: string;
  option?: string | undefined;
  onHeight?: ((height: number) => void) | undefined;
}) {
  const answers = useContext(LiveAnswersContext);
  const frame = useRef<HTMLIFrameElement>(null);
  const scheme = useColorScheme();
  const [held] = useState(() =>
    option === undefined ? heightFor(src, window.innerWidth) : undefined,
  );
  const [page, setPage] = useState<LivePagePhase>({ phase: "loading" });
  const phaseRef = useRef<LivePagePhase>({ phase: "loading" });
  const interacted = useRef(false);
  const loads = useRef(0);
  const loadFrame = useRef<number | undefined>(undefined);
  const height = page.phase === "ready" ? page.height : undefined;
  const stopped = page.phase === "stopped";
  useUnmeasured(
    option === undefined &&
      (page.phase === "loading" || (page.phase === "ready" && page.height === undefined)) &&
      held === undefined,
  );
  const latest = useRef({ option, onHeight });
  const [tell] = useState(
    () =>
      (
        message: Told | { kind: "show"; option: string } | { kind: "scheme"; scheme: ColorScheme },
      ) =>
        // The frame's origin is opaque, so there is none to name; `frame` is the only one to hear it.
        frame.current?.contentWindow?.postMessage({ channel: CHANNEL, ...message }, "*"),
  );
  useEffect(() => {
    latest.current = { option, onHeight };
    if (option !== undefined) {
      tell({ kind: "show", option });
    }
  }, [option, onHeight, tell]);
  useEffect(() => tell({ kind: "scheme", scheme }), [scheme, tell]);
  useEffect(
    () => () => {
      if (loadFrame.current !== undefined) {
        cancelAnimationFrame(loadFrame.current);
        loadFrame.current = undefined;
      }
    },
    [],
  );
  // Not once painted: a frame that loads fast would speak before anyone listens.
  useLayoutEffect(() => {
    const noteFocus = () => {
      if (document.activeElement === frame.current) {
        interacted.current = true;
      }
    };
    const hear = (event: MessageEvent<unknown>) => {
      if (stopped || event.source === null || event.source !== frame.current?.contentWindow) {
        return;
      }
      const message = said(event.data);
      if (message?.kind === "height" && phaseRef.current.phase === "ready") {
        // DOMContentLoaded can still measure a frame at zero width. Its ResizeObserver speaks after ready.
        const next: LivePagePhase = { phase: "ready", height: message.height };
        phaseRef.current = next;
        setPage(next);
        if (latest.current.option === undefined && frame.current?.clientWidth) {
          rememberHeight(src, window.innerWidth, message.height);
        }
        latest.current.onHeight?.(message.height);
      } else if (message?.kind === "answer") {
        noteFocus();
        if (
          message.answer !== undefined &&
          message.answer.text.trim() !== "" &&
          !interacted.current
        ) {
          return;
        }
        answers?.offer(id, message.answer);
      } else if (message?.kind === "written") {
        writeInFrame(frame.current, message.at);
      } else if (message?.kind === "ready") {
        if (phaseRef.current.phase === "loading" || phaseRef.current.phase === "failed") {
          const next: LivePagePhase = { phase: "ready", height: undefined };
          phaseRef.current = next;
          setPage(next);
        }
        if (latest.current.option !== undefined) {
          tell({ kind: "show", option: latest.current.option });
        }
        answers?.loaded(id);
      }
    };
    window.addEventListener("blur", noteFocus);
    window.addEventListener("message", hear);
    const leave = answers?.join(id, tell);
    return () => {
      window.removeEventListener("blur", noteFocus);
      window.removeEventListener("message", hear);
      leave?.();
    };
  }, [answers, id, src, stopped, tell]);
  if (stopped) {
    return (
      <div className="live-page" role="status">
        This page tried to navigate elsewhere and was stopped.
      </div>
    );
  }
  return (
    <iframe
      ref={frame}
      className="live-page"
      src={src}
      name={scheme}
      title={name}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      data-drawn={height !== undefined}
      onFocus={() => {
        interacted.current = true;
      }}
      onLoad={() => {
        loads.current += 1;
        if (loads.current > 1) {
          if (loadFrame.current !== undefined) {
            cancelAnimationFrame(loadFrame.current);
            loadFrame.current = undefined;
          }
          const next: LivePagePhase = { phase: "stopped" };
          phaseRef.current = next;
          setPage(next);
          return;
        }
        if (loadFrame.current !== undefined) {
          cancelAnimationFrame(loadFrame.current);
        }
        loadFrame.current = requestAnimationFrame(() => {
          loadFrame.current = undefined;
          if (phaseRef.current.phase === "loading") {
            const next: LivePagePhase = { phase: "failed" };
            phaseRef.current = next;
            setPage(next);
          }
        });
      }}
      style={{ blockSize: height ?? held }}
    />
  );
}
