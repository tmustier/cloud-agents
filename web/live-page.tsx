import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { heightFor, rememberHeight, useUnmeasured } from "./view-cover.tsx";
import { CHANNEL } from "../src/live-page.ts";
import { useColorScheme } from "./color-scheme.ts";
import type { ColorScheme } from "./color-scheme.ts";
import { said } from "./live-answers.ts";
import type { LiveAnswers, Told } from "./live-answers.ts";

/** Undefined where nobody can answer: a chat that is only read. */
export const LiveAnswersContext = createContext<LiveAnswers | undefined>(undefined);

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
  const [height, setHeight] = useState<number>();
  const ready = useRef(false);
  const [failed, setFailed] = useState(false);
  useUnmeasured(option === undefined && !failed && height === undefined && held === undefined);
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
  // Not once painted: a frame that loads fast would speak before anyone listens.
  useLayoutEffect(() => {
    const hear = (event: MessageEvent<unknown>) => {
      if (event.source === null || event.source !== frame.current?.contentWindow) {
        return;
      }
      const message = said(event.data);
      if (message?.kind === "height" && ready.current) {
        // DOMContentLoaded can still measure a frame at zero width. Its ResizeObserver speaks after ready.
        setHeight(message.height);
        if (latest.current.option === undefined && frame.current?.clientWidth) {
          rememberHeight(src, window.innerWidth, message.height);
        }
        latest.current.onHeight?.(message.height);
      } else if (message?.kind === "answer") {
        answers?.offer(id, message.answer);
      } else if (message?.kind === "ready") {
        ready.current = true;
        if (latest.current.option !== undefined) {
          tell({ kind: "show", option: latest.current.option });
        }
        answers?.loaded(id);
      }
    };
    window.addEventListener("message", hear);
    const leave = answers?.join(id, tell);
    return () => {
      window.removeEventListener("message", hear);
      leave?.();
    };
  }, [answers, id, src, tell]);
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
      onLoad={() =>
        requestAnimationFrame(() => {
          if (!ready.current) {
            setFailed(true);
          }
        })
      }
      style={{ blockSize: height ?? held }}
    />
  );
}
