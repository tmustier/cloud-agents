import { useState } from "react";
import type { Change } from "../clients/pi-roam/chat-model.ts";
import type { PictureSize } from "../src/picture-size.ts";
import type { TimelineFile } from "../src/timeline.ts";
import { mediaNow } from "./media.ts";
import { open, Picture } from "./pictures.tsx";
import { Recording } from "./recording.tsx";

// agent-default (not a user rule): 2026-12-26 — from this width for each of height, two are in view at once, one above the other.
const STRIP = 3;

const shapeOf = ({ width, height }: PictureSize) =>
  width >= STRIP * height ? "strip" : width > height ? "wide" : "tall";

/** What the Worker says of its size. */
export const sizeIn = ({
  width,
  height,
}: Pick<TimelineFile, "width" | "height">): PictureSize | undefined =>
  width === undefined || height === undefined ? undefined : { width, height };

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
  const known = sizeIn(change.after) ?? mediaNow(urlOf(change.after))?.size;
  const [shape, setShape] = useState(known === undefined ? "tall" : shapeOf(known));
  const sized = (size: PictureSize) => setShape(shapeOf(size));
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
                weight={file.size}
                size={sizeIn(file)}
                onSize={sized}
              />
            ) : (
              <button type="button" aria-haspopup="dialog" onClick={open}>
                <Picture
                  src={urlOf(file)}
                  size={sizeIn(file)}
                  alt={`${label}: ${change.what}`}
                  data-place={label}
                  loading="lazy"
                  onSize={sized}
                />
              </button>
            )}
          </div>
        ))}
      </div>
    </figure>
  );
}
