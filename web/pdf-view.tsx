import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode, RefObject } from "react";
import { fileUrl } from "./api.ts";
import { Loading } from "./cloud.tsx";
import { CommentDock, FileAbout, useComments, useKeptInSight } from "./file-comments.tsx";
import type { FileComments, FilePlace, Made, Surface } from "./file-comments.tsx";
import type { FileParts } from "./file-parts.ts";
import type { OpenedFile } from "./open-file.ts";
import { layText, linksOf, openPdf, whyNot } from "./pdf-code.ts";
import type { OpenPdf, PageSize, Pdf, PdfLink } from "./pdf-code.ts";
import { distanceTo, joined, paragraphAt } from "./pdf-text.ts";
import "./pdf.css";
import { usePinch } from "./pinch.ts";
import { elementOf } from "./swipe.ts";
import { placeIn, rangesOf } from "./text-place.ts";
import { reachWhileSelecting, runsIn, wordsBox } from "./text-reach.ts";

// agent-default (not a user rule): 2026-12-30 — how wide a page gets beside a chat, in pixels, before anyone makes it larger.
const WIDEST = 900;
const MARGIN = 8;
// agent-default (not a user rule): 2026-12-30 — the dots of one drawn page at most; an iPhone runs out of memory for a few of more.
const MOST_DOTS = 12_000_000;
// agent-default (not a user rule): 2026-12-30 — how long a page's size rests before it is drawn anew in it.
const REST_MS = 200;
// agent-default (not a user rule): 2026-12-30 — how far beside a line a finger still means it, in pixels: a page's lines are small on a phone.
const NEAR_PX = 14;

// agent-default (not a user rule): 2026-12-30 — how far beyond the screen pages are drawn, in screens; larger ones take more memory.
const AHEAD = "200% 0px";
const LARGE_AHEAD = "50% 0px";

/** A PDF, page under page, with its text to select. `otherwise` shows when it can't be read. */
export function PdfView({
  id,
  file,
  shared,
  comments,
  otherwise,
}: {
  id: string;
  file: Extract<OpenedFile, { kind: "pdf" }>;
  shared: string | undefined;
  comments: FileComments | undefined;
  otherwise: (why: string) => ReactNode;
}) {
  const [opened, setOpened] = useState<OpenPdf | { why: string }>();
  useEffect(() => {
    let isOver = false;
    openPdf(fileUrl(id, shared), file.parts).then(
      (read) => !isOver && setOpened(read),
      (error: unknown) => {
        if (!isOver) {
          reportError(error);
          setOpened({ why: whyNot(error) });
        }
      },
    );
    return () => {
      isOver = true;
    };
  }, [id, shared, file.parts]);
  if (opened === undefined) {
    return (
      <div className="pad">
        <Loading what="file" />
        <Arrived parts={file.parts} />
      </div>
    );
  }
  return "why" in opened ? (
    otherwise(opened.why)
  ) : (
    <Pages id={id} file={file} {...opened} comments={comments} />
  );
}

/** How much of a file is there, once it takes long enough to wonder. */
function Arrived({ parts }: { parts: FileParts }) {
  const [arrived, setArrived] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setArrived(parts.arrived()), REST_MS);
    return () => clearInterval(timer);
  }, [parts]);
  return arrived === 0 ? null : <progress aria-label="Loaded" max={parts.size} value={arrived} />;
}

function Pages({
  id,
  file,
  pdf,
  first,
  comments,
}: {
  id: string;
  file: OpenedFile;
  pdf: Pdf;
  first: PageSize;
  comments: FileComments | undefined;
}) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [pages, setPages] = useState<HTMLDivElement | null>(null);
  const fit = useFit(scroller);
  const zoom = usePinch(scroller, pages);
  const width = fit * zoom;
  const drawnWidth = useRested(width);
  const [texts, setTexts] = useState(0);
  const onText = useCallback(() => setTexts((count) => count + 1), []);
  // A new one with each page's text, so that comments on that page find their words.
  const surface = useMemo(() => surfaceOf(file.name, pages, texts), [file.name, pages, texts]);
  const state = useComments(id, surface, comments);
  useKeptInSight(scroller, surface, state.writing?.place);
  useEffect(() => (pages === null ? undefined : reachWhileSelecting(pages)), [pages]);
  const { made, marked, open } = state;
  const pins = useMemo(() => {
    const byPage = new Map<number | undefined, Array<ReactNode>>();
    const add = (page: number | undefined, pin: ReactNode) =>
      byPage.set(page, [...(byPage.get(page) ?? []), pin]);
    for (const one of made) {
      if (one.place.spot !== undefined) {
        add(one.place.page, <Pin key={one.id} place={one.place} comment={one} onOpen={open} />);
      }
    }
    if (marked?.spot !== undefined) {
      add(marked.page, <Pin key="marked" place={marked} />);
    }
    return byPage;
  }, [made, marked, open]);
  return (
    <>
      <div
        ref={setScroller}
        className="scroll file-pdf"
        // Moving about in an enlarged page is not a swipe back to the chat.
        data-base-ui-swipe-ignore={zoom > 1 ? "" : undefined}
      >
        <FileAbout
          file={file}
          pages={pdf.numPages}
          pressed={comments === undefined ? undefined : "anywhere"}
        />
        <div
          ref={setPages}
          className="pdf-pages"
          data-asks={comments === undefined ? undefined : ""}
          onClick={state.press}
        >
          {fit > 0 &&
            Array.from({ length: pdf.numPages }, (_, index) => (
              <Page
                key={index}
                pdf={pdf}
                number={index + 1}
                usual={first}
                width={width}
                drawnWidth={drawnWidth}
                isLarge={zoom > 1}
                onText={onText}
                pins={pins.get(index + 1)}
              />
            ))}
        </div>
      </div>
      <CommentDock {...state} />
    </>
  );
}

function Pin({
  place: { spot },
  comment,
  onOpen,
}: {
  place: FilePlace;
  comment?: Made;
  onOpen?: (comment: Made) => void;
}) {
  const style = { left: `${(spot?.x ?? 0) * 100}%`, top: `${(spot?.y ?? 0) * 100}%` };
  return comment === undefined ? (
    <span className="pdf-pin" data-picked="" style={style} />
  ) : (
    <button
      type="button"
      className="pdf-pin"
      style={style}
      aria-label={`Your comment: ${comment.label}`}
      onClick={() => onOpen?.(comment)}
    />
  );
}

/** One page: its room at once, and its picture and text while it is near the screen. */
const Page = memo(function Page({
  pdf,
  number,
  usual,
  width,
  drawnWidth,
  isLarge,
  onText,
  pins,
}: {
  pdf: Pdf;
  number: number;
  /** The size of the first page, until this one's is known. */
  usual: PageSize;
  width: number;
  drawnWidth: number;
  isLarge: boolean;
  onText: () => void;
  pins: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const isNear = useNear(root, isLarge ? LARGE_AHEAD : AHEAD);
  const [size, setSize] = useState(usual);
  const [links, setLinks] = useState<ReadonlyArray<PdfLink>>([]);
  const [hasFailed, setFailed] = useState(false);
  const [isDrawn, setDrawn] = useState(false);
  const hasText = useRef(false);

  useEffect(() => {
    const host = picture.current;
    if (!isNear || host === null) {
      return undefined;
    }
    let stop = () => {};
    let isOver = false;
    const draw = async () => {
      const page = await pdf.getPage(number);
      if (isOver) {
        return;
      }
      const whole = page.getViewport({ scale: 1 });
      setSize((before) =>
        before.width === whole.width && before.height === whole.height
          ? before
          : { width: whole.width, height: whole.height },
      );
      const scale = drawnWidth / whole.width;
      const dots = whole.width * whole.height * scale ** 2;
      const viewport = page.getViewport({
        scale: scale * Math.min(devicePixelRatio, Math.sqrt(MOST_DOTS / dots)),
      });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const drawing = page.render({ canvas, viewport });
      stop = () => drawing.cancel();
      await drawing.promise;
      if (!isOver) {
        clear(host);
        host.append(canvas);
        setFailed(false);
        setDrawn(true);
      }
    };
    draw().catch((error: unknown) => {
      if (!isOver) {
        reportError(error);
        setFailed(true);
      }
    });
    return () => {
      isOver = true;
      stop();
    };
  }, [pdf, number, isNear, drawnWidth]);

  useEffect(() => {
    const host = picture.current;
    if (!isNear || host === null) {
      return undefined;
    }
    return () => {
      clear(host);
      // The pictures in it take memory too.
      pdf.getPage(number).then(
        (page) => page.cleanup(),
        () => {},
      );
    };
  }, [pdf, number, isNear]);

  useEffect(() => {
    const layer = text.current;
    // After its picture, so that pages rushed past are left out.
    if (!isNear || !isDrawn || layer === null || hasText.current) {
      return;
    }
    hasText.current = true;
    const read = async () => {
      const page = await pdf.getPage(number);
      const [links] = await Promise.all([linksOf(page), layText(page, layer)]);
      setLinks(links);
      onText();
    };
    // The page is still there to look at, and to comment on by its spots.
    read().catch(reportError);
  }, [pdf, number, isNear, isDrawn, onText]);

  const style: CSSProperties & { "--total-scale-factor": number } = {
    inlineSize: width,
    aspectRatio: `${size.width} / ${size.height}`,
    "--total-scale-factor": width / size.width,
  };
  return (
    <div ref={root} className="pdf-page" data-page={number} style={style}>
      <div ref={picture} className="pdf-picture" role="img" aria-label={`Page ${number}`} />
      <div ref={text} className="textLayer" />
      {links.map(({ url, left, top, width: across, height }, index) => (
        <a
          key={index}
          href={url}
          target="_blank"
          rel="noreferrer"
          aria-label={url}
          title={url}
          style={{
            left: `${left * 100}%`,
            top: `${top * 100}%`,
            width: `${across * 100}%`,
            height: `${height * 100}%`,
          }}
        />
      ))}
      {pins}
      {hasFailed && <p className="quiet">This page couldn’t be drawn.</p>}
    </div>
  );
});

/** Safari keeps a canvas's memory until it is made small. */
function clear(host: HTMLElement): void {
  for (const canvas of host.querySelectorAll("canvas")) {
    canvas.width = 0;
    canvas.height = 0;
    canvas.remove();
  }
}

/** How wide a page is that just fits. */
function useFit(element: HTMLElement | null): number {
  const [fit, setFit] = useState(0);
  useEffect(() => {
    if (element === null) {
      return undefined;
    }
    const resized = new ResizeObserver(() =>
      setFit(Math.max(Math.min(element.clientWidth - 2 * MARGIN, WIDEST), 0)),
    );
    resized.observe(element);
    return () => resized.disconnect();
  }, [element]);
  return fit;
}

function useRested(value: number): number {
  const [rested, setRested] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setRested(value), rested === 0 ? 0 : REST_MS);
    return () => clearTimeout(timer);
  }, [value, rested]);
  return rested === 0 ? value : rested;
}

/** Whether `element` is on the screen or as near to it as `ahead` says. */
function useNear(element: RefObject<HTMLElement | null>, ahead: string): boolean {
  const [isNear, setNear] = useState(false);
  useEffect(() => {
    const page = element.current;
    if (page === null) {
      return undefined;
    }
    const seen = new IntersectionObserver(
      (entries) => setNear(entries.at(-1)?.isIntersecting === true),
      { root: page.closest(".scroll"), rootMargin: ahead },
    );
    seen.observe(page);
    return () => seen.disconnect();
  }, [element, ahead]);
  return isNear;
}

const textOn = (page: Element | null) => page?.querySelector(".textLayer") ?? null;
/** A sign that only the PDF's own font draws, as Word's bullets come. */
const DRAWN_BULLET = /^\s*\p{Co}+/u;
const percent = (share: number) => `${Math.round(share * 100)}%`;

const lettersIn = (page: Element | null, range: Range): FilePlace | undefined => {
  const layer = textOn(page);
  const place = layer === null ? undefined : placeIn(layer, range);
  return place && { ...place, page: Number(page?.getAttribute("data-page")) };
};

function surfaceOf(
  name: string,
  pages: HTMLElement | null,
  /** How many pages have their text by now. */
  _texts: number,
): Surface {
  const pageAt = (number: number | undefined) =>
    pages?.querySelector(`[data-page="${number}"]`) ?? null;
  const ranges = (place: FilePlace) => {
    const layer = place.spot === undefined ? textOn(pageAt(place.page)) : null;
    return layer === null ? [] : rangesOf(layer, place);
  };
  return {
    isProse: true,
    select: (range) =>
      pages?.contains(range.startContainer) === true
        ? lettersIn(elementOf(range.startContainer)?.closest("[data-page]") ?? null, range)
        : undefined,
    press: (target, { x, y }) => {
      const page = target.closest("[data-page]");
      if (page === null) {
        return undefined;
      }
      const layer = textOn(page);
      const runs = layer === null ? [] : runsIn(layer);
      const boxes = runs.map(wordsBox);
      const distances = boxes.map((box) => distanceTo(box, x, y));
      const nearest = distances.indexOf(Math.min(...distances));
      if ((distances[nearest] ?? Infinity) <= NEAR_PX) {
        const { first, last } = paragraphAt(boxes, nearest);
        const paragraph = runs.slice(first, last + 1);
        const [start] = paragraph;
        const end = paragraph.at(-1);
        if (start !== undefined && end !== undefined) {
          const range = document.createRange();
          range.setStart(start, 0);
          range.setEnd(end, end.childNodes.length);
          const place = lettersIn(page, range);
          const said = joined(
            paragraph.map((run) => ({
              box: wordsBox(run),
              text: run.textContent ?? "",
            })),
          );
          return place && { place, said };
        }
      }
      const { left, top, width, height } = page.getBoundingClientRect();
      const spot = { x: (x - left) / width, y: (y - top) / height };
      const number = Number(page.getAttribute("data-page"));
      return { place: { start: 0, end: 0, page: number, spot }, said: "" };
    },
    ranges,
    rect: (place) => {
      if (place.spot !== undefined) {
        const box = pageAt(place.page)?.getBoundingClientRect();
        const { x, y } = place.spot;
        return box && new DOMRect(box.left + x * box.width, box.top + y * box.height);
      }
      const boxes = ranges(place).map((range) => range.getBoundingClientRect());
      const top = Math.min(...boxes.map((box) => box.top));
      const bottom = Math.max(...boxes.map((box) => box.bottom));
      return boxes[0] && new DOMRect(boxes[0].left, top, boxes[0].width, bottom - top);
    },
    about: ({ page, spot }, said) => {
      const at =
        spot === undefined
          ? ""
          : `, ${percent(spot.x)} from the left and ${percent(spot.y)} from the top`;
      return {
        code: said.replaceAll(/\s+/g, " ").replace(DRAWN_BULLET, "").trim(),
        on: `\`${name}\` page ${page}${at}`,
      };
    },
  };
}
