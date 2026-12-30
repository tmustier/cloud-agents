import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, PointerEvent, SyntheticEvent } from "react";
import { flushSync } from "react-dom";
import type { PictureSize } from "../src/picture-size.ts";
import { GrowIcon, PlayIcon, ShrinkIcon } from "./icons.tsx";
import { MOST_AHEAD, mediaNow, readMedia, stillUrl, useHeld, useMedia } from "./media.ts";

// agent-default (not a user rule): 2026-12-30 — the room for a recording whose size nobody knows yet: a phone's screen, as most are.
const USUAL: PictureSize = { width: 402, height: 874 };
const STEP_S = 0.1;
// agent-default (not a user rule): 2026-12-30 — one drawn narrower than this, as beside a message in Focus, plays over the whole screen.
const LEAST_PX = 100;

/** Safari on an iPhone has only this, and shows its own player there. */
type InSafari = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

const others = (one: HTMLVideoElement): Array<HTMLVideoElement> =>
  [...(one.closest("[data-pictures]")?.querySelectorAll("video") ?? [])].filter(
    (other) => other !== one,
  );

/** Starts those beside it from the same moment, so that they can be watched as one. */
function playTogether({ currentTarget: played }: SyntheticEvent<HTMLVideoElement>): void {
  for (const other of others(played)) {
    if (other.paused && !(other.duration <= played.currentTime)) {
      other.currentTime = played.currentTime;
      // It stays as it is, with its own button, where the browser wants a press for each.
      other.play().catch(() => {});
    }
  }
}

function pauseTogether({ currentTarget: paused }: SyntheticEvent<HTMLVideoElement>): void {
  if (!paused.ended) {
    for (const other of others(paused)) {
      other.pause();
    }
  }
}

function showWhole(video: InSafari, expand: () => void): void {
  if (typeof video.requestFullscreen === "function") {
    void video.requestFullscreen().then(() => {
      const update = () => {
        video.controls = document.fullscreenElement === video;
        if (!video.controls) {
          video.removeEventListener("fullscreenchange", update);
        }
      };
      video.addEventListener("fullscreenchange", update);
      update();
    }, expand);
    return;
  }
  if (video.webkitEnterFullscreen !== undefined) {
    try {
      video.webkitEnterFullscreen();
      return;
    } catch {
      // Safari refuses before it knows the recording.
    }
  }
  expand();
}

/** Draws where `video` is on its `line`, at each frame while it plays. */
function follow(video: HTMLVideoElement, line: HTMLInputElement): () => void {
  let frame = 0;
  const draw = () => {
    const share = video.duration > 0 ? video.currentTime / video.duration : 0;
    line.value = String(video.currentTime);
    line.style.setProperty("--at", `${share * 100}%`);
    line.ariaValueText = `${Math.round(video.currentTime)} of ${Math.round(video.duration || 0)} seconds`;
    if (!video.paused) {
      frame = requestAnimationFrame(draw);
    }
  };
  const start = () => {
    cancelAnimationFrame(frame);
    draw();
  };
  const kinds = ["play", "pause", "seeked", "durationchange"];
  for (const kind of kinds) {
    video.addEventListener(kind, start);
  }
  start();
  return () => {
    cancelAnimationFrame(frame);
    for (const kind of kinds) {
      video.removeEventListener(kind, start);
    }
  };
}

type Given = {
  src: string;
  label: string;
  /** In bytes. */
  weight: number;
  size: PictureSize | undefined;
  onSize?: ((size: PictureSize) => void) | undefined;
};

/**
 * A recording: a still of it until it plays, then nothing over it but a line that says how far it is. The player that a
 * browser brings would darken it under its own buttons for as long as they show, which on an iPhone is seconds.
 */
export function Recording(given: Given) {
  return <Player key={given.src} {...given} />;
}

function Player({ src, label, weight, size: told, onSize }: Given) {
  const box = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const line = useRef<HTMLInputElement>(null);
  const still = stillUrl(src);
  const [hasStill, setHasStill] = useState(still !== undefined);
  const [source, setSource] = useState(() => mediaNow(src)?.url ?? src);
  const [found, setFound] = useState(told);
  const [length, setLength] = useState(0);
  const [state, setState] = useState<"new" | "starting" | "playing" | "paused">("new");
  const [isTiny, setTiny] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const expand = () => setExpanded(true);
  useLayoutEffect(() => {
    if (expanded) {
      box.current?.showPopover();
    }
  }, [expanded]);
  const hasBegun = useRef(false);
  useHeld(src, source !== src);
  // Safari on a phone draws nothing of a recording until it has played, unless it is asked for a time in it, and nothing at all in Low Power Mode.
  const preview = hasStill ? source : `${source}#t=0.001`;
  useLayoutEffect(() => {
    const element = video.current;
    // Changing even the fragment aborts play(). A paired player is unpaused before its play event fires.
    if (element?.paused && !hasBegun.current) {
      element.src = preview;
    }
  }, [preview]);
  useEffect(() => {
    const element = box.current;
    if (element === null || source !== src || src.startsWith("blob:") || weight > MOST_AHEAD) {
      return undefined;
    }
    let isLeft = false;
    const seen = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting === true) {
        seen.disconnect();
        void readMedia(src).then((media) => {
          if (!isLeft && !hasBegun.current && media !== undefined) {
            setSource(media.url);
          }
        });
      }
    });
    seen.observe(element);
    return () => {
      isLeft = true;
      seen.disconnect();
    };
  }, [src, source, weight]);
  useLayoutEffect(() => {
    setTiny((box.current?.clientWidth ?? LEAST_PX) < LEAST_PX);
  }, []);
  useLayoutEffect(
    () =>
      video.current === null || line.current === null
        ? undefined
        : follow(video.current, line.current),
    [],
  );
  const sized = (next: PictureSize) => {
    if (next.width > 0 && next.height > 0) {
      setFound((before) => before ?? next);
      onSize?.(next);
    }
  };
  const { width, height } = found ?? USUAL;
  const style: CSSProperties & { "--ratio": number; "--wide": string } = {
    "--ratio": width / height,
    "--wide": `${width}px`,
  };
  const isRunning = state === "playing" || state === "starting";
  const isNew = state === "new" || state === "starting";
  const press = () => {
    const element = video.current;
    if (element === null) {
      return;
    }
    if (isRunning) {
      element.pause();
      return;
    }
    hasBegun.current = true;
    flushSync(() => setState(state === "new" ? "starting" : "playing"));
    element.play().catch(() => setState((before) => (before === "starting" ? "new" : "paused")));
    if (isTiny && !expanded) {
      showWhole(element, expand);
    }
  };
  const seek = (to: number) => {
    const element = video.current;
    for (const one of element === null ? [] : [element, ...others(element)]) {
      one.currentTime = to;
    }
  };
  const seekUnder = ({ currentTarget, clientX }: PointerEvent<HTMLElement>) => {
    const { left, width: across } = currentTarget.getBoundingClientRect();
    seek(Math.min(Math.max((clientX - left) / across, 0), 1) * length);
  };
  return (
    <div
      ref={box}
      className="recording"
      data-state={state}
      style={style}
      popover={expanded ? "auto" : undefined}
      onToggle={(event) => {
        if (event.newState === "closed") {
          setExpanded(false);
        }
      }}
    >
      {hasStill && still !== undefined && (
        <StillOf
          src={still}
          onSize={sized}
          // Where there is no still, a browser may still draw the first frame by itself.
          onNone={() => setHasStill(false)}
        />
      )}
      <video
        ref={video}
        data-under={hasStill && isNew ? "" : undefined}
        aria-label={label}
        muted
        playsInline
        preload={source !== src ? "auto" : hasStill && !isTiny ? "none" : "metadata"}
        onLoadedMetadata={({ currentTarget: { videoWidth, videoHeight, duration } }) => {
          sized({ width: videoWidth, height: videoHeight });
          setLength(Number.isFinite(duration) ? duration : 0);
        }}
        onPlay={(event) => {
          hasBegun.current = true;
          setState((before) => (before === "new" ? "starting" : before));
          playTogether(event);
        }}
        onPlaying={() => setState("playing")}
        onPause={(event) => {
          setState("paused");
          pauseTogether(event);
        }}
        onEnded={() => setState("paused")}
      />
      <button
        type="button"
        className="plays"
        aria-label={`${isRunning ? "Pause" : "Play"} ${label}`}
        onClick={press}
      >
        <span>
          <PlayIcon />
        </span>
      </button>
      {(!isNew || expanded) && (
        <button
          type="button"
          className="whole-screen"
          aria-label={expanded ? "Exit full screen" : `${label}, full screen`}
          onClick={() => {
            if (expanded) {
              setExpanded(false);
            } else if (video.current !== null) {
              showWhole(video.current, expand);
            }
          }}
        >
          {expanded ? <ShrinkIcon /> : <GrowIcon />}
        </button>
      )}
      {/* Safari on a phone moves a slider only by its thumb, so the finger is followed here. */}
      <div
        className="line"
        data-base-ui-swipe-ignore=""
        hidden={isNew}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          seekUnder(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            seekUnder(event);
          }
        }}
      >
        <input
          ref={line}
          type="range"
          min={0}
          max={length}
          step={STEP_S}
          defaultValue={0}
          aria-label={`Place in ${label}`}
          onInput={({ currentTarget }) => seek(currentTarget.valueAsNumber)}
        />
      </div>
    </div>
  );
}

function StillOf({
  src,
  onSize,
  onNone,
}: {
  src: string;
  onSize: (size: PictureSize) => void;
  onNone: () => void;
}) {
  const media = useMedia(src);
  const [isDrawn, setDrawn] = useState(media?.size !== undefined);
  return (
    <img
      src={media?.url}
      alt=""
      draggable={false}
      decoding={media?.size === undefined ? "async" : "sync"}
      data-awaited={isDrawn ? undefined : ""}
      onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
        setDrawn(true);
        onSize({ width: naturalWidth, height: naturalHeight });
      }}
      onError={onNone}
    />
  );
}
