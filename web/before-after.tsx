import { useState } from "react";
import type { SyntheticEvent } from "react";
import type { Change } from "../clients/pi-roam/chat-model.ts";
import type { TimelineFile } from "../src/timeline.ts";
import { open, Recording } from "./pictures.tsx";

const others = (one: HTMLVideoElement): Array<HTMLVideoElement> =>
  [...(one.closest("[data-pictures]")?.querySelectorAll("video") ?? [])].filter(
    (other) => other !== one,
  );

/** Starts the other recording from the same moment, so that the two can be watched as one. */
function playTogether({ currentTarget: played }: SyntheticEvent<HTMLVideoElement>): void {
  for (const other of others(played)) {
    if (other.paused && !other.ended) {
      other.currentTime = played.currentTime;
      void other.play();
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

// agent-default (not a user rule): 2026-12-26 — from this width for each of height, two are in view at once, one above the other.
const STRIP = 3;

const shapeOf = (width: number, height: number) =>
  width >= STRIP * height ? "strip" : width > height ? "wide" : "tall";

/**
 * The same thing before and after the agent's work, next to each other. One is above the other when they are strips,
 * and on a narrow screen when they are wider than tall. A picture opens with the other one to step to.
 */
export function BeforeAfter({
  change,
  urlOf,
}: {
  change: Change;
  urlOf: (file: TimelineFile) => string;
}) {
  const [shape, setShape] = useState<ReturnType<typeof shapeOf>>("tall");
  const sides = [
    { label: "Before", file: change.before },
    { label: "After", file: change.after },
  ];
  return (
    <figure className="change" data-shape={shape}>
      <figcaption>{change.what}</figcaption>
      <div className="sides" data-pictures="">
        {sides.map(({ label, file }) => (
          <div key={label} className="side">
            <span className="quiet">{label}</span>
            {file.contentType.startsWith("video/") ? (
              <Recording
                src={urlOf(file)}
                label={`${label}: ${change.what}`}
                onPlay={playTogether}
                onPause={pauseTogether}
                onLoadedMetadata={({ currentTarget: shown }) =>
                  setShape(shapeOf(shown.videoWidth, shown.videoHeight))
                }
              />
            ) : (
              <button type="button" aria-haspopup="dialog" onClick={open}>
                <img
                  src={urlOf(file)}
                  alt={`${label}: ${change.what}`}
                  data-place={label}
                  loading="lazy"
                  onLoad={({ currentTarget: shown }) =>
                    setShape(shapeOf(shown.naturalWidth, shown.naturalHeight))
                  }
                />
              </button>
            )}
          </div>
        ))}
      </div>
    </figure>
  );
}
