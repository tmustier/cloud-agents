import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";
import type { AskOption, ShownFile } from "../clients/pi-roam/shared/agent-row.ts";
import { isLivePage } from "../src/live-page.ts";
import type { PictureSize } from "../src/picture-size.ts";
import { fileUrl, livePageUrl } from "./api.ts";
import { ticks } from "./haptics.ts";
import { prefersReducedMotion } from "./held.tsx";
import { BackIcon, ChevronIcon, GrowIcon, ShrinkIcon } from "./icons.tsx";
import { LiveAnswersContext, LivePage } from "./live-page.tsx";
import { heightFor, rememberHeight, useUnmeasured } from "./view-cover.tsx";
import { mediaNow } from "./media.ts";
import { Picture, VisibleImage } from "./pictures.tsx";
import { leavesOf } from "./shown.ts";
import { Stillness } from "./still.ts";

// agent-default (not a user rule): 2026-12-29 — a phone's screen, which a page is drawn at before it is made small.
const PAGE = { width: 390, least: 480, most: 844 };
// agent-default (not a user rule): 2026-12-29 — how high the pictures of a question are, between these as there is room.
const HIGH = { least: 150, most: 420 };
// agent-default (not a user rule): 2026-12-29 — in Focus nothing else shows what a question is about, so its picture stays large enough to make out and the last of the options may be under the edge.
const LEAST_IN_FOCUS = 230;
// agent-default (not a user rule): 2026-12-29 — a longer picture shows its top, or nobody could make it out.
const NARROWEST = 0.45;
// agent-default (not a user rule): 2026-12-29 — a picture that would take less than this share of the width when shown whole is scrolled instead.
const LEAST_WIDTH = 0.55;
// agent-default (not a user rule): 2026-12-29 — a row that hasn't scrolled for this long has come to rest; not every Safari says so itself.
const REST_MS = 150;
const GROW = { duration: 300, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" };

const ratioOf = ({ width, height }: PictureSize): number => width / Math.max(height, 1);

/** The shape of a picture before it is drawn, so that nothing moves when it is. */
function knownRatio(
  file: ShownFile | undefined,
  agent: string | undefined,
  label: string,
): number | undefined {
  if (file !== undefined && isLivePage(file.contentType)) {
    const height = heightFor(`${file.id}/${label}`, PAGE.width);
    return PAGE.width / (height ?? PAGE.least);
  }
  const size =
    file?.width !== undefined && file.height !== undefined
      ? { width: file.width, height: file.height }
      : file && mediaNow(fileUrl(file.id, agent))?.size;
  return size && ratioOf(size);
}

type Looked = Pick<AskOption, "label" | "shows">;

/** A picture or a page, as large as it is given room for, and not to be pressed itself. */
export function Small({
  file,
  label,
  agent,
  isLooked = false,
  onRatio,
}: {
  file: ShownFile;
  label: string;
  agent: string | undefined;
  /** Whether it is the one in the middle, which is seen first. */
  isLooked?: boolean;
  onRatio?: (ratio: number) => void;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const [scale, setScale] = useState(0);
  const isPage = isLivePage(file.contentType);
  const [sized, setSized] = useState(
    () => isPage || onRatio === undefined || knownRatio(file, agent, label) !== undefined,
  );
  useUnmeasured(!sized && isLooked === true);
  const [height, setHeight] = useState(() =>
    isPage ? (heightFor(`${file.id}/${label}`, PAGE.width) ?? PAGE.least) : PAGE.least,
  );
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null || !isPage) {
      return undefined;
    }
    const resized = new ResizeObserver(() => setScale(element.clientWidth / PAGE.width));
    resized.observe(element);
    return () => resized.disconnect();
  }, [isPage]);
  if (!isPage) {
    return (
      <Picture
        key={file.id}
        src={fileUrl(file.id, agent)}
        alt=""
        draggable={false}
        fetchPriority={isLooked ? "high" : "auto"}
        onMissing={() => setSized(true)}
        onSize={(size) => {
          setSized(true);
          onRatio?.(ratioOf(size));
        }}
      />
    );
  }
  return (
    <span ref={box} className="small-page" inert>
      <span style={{ inlineSize: PAGE.width, blockSize: height, scale }}>
        <LiveAnswersContext value={undefined}>
          <LivePage
            id={file.id}
            src={livePageUrl(file.id, agent)}
            name={label}
            option={label}
            onHeight={(tall) => {
              const shown = Math.min(Math.max(tall, PAGE.least), PAGE.most);
              setHeight(shown);
              rememberHeight(`${file.id}/${label}`, PAGE.width, shown);
            }}
          />
        </LiveAnswersContext>
      </span>
    </span>
  );
}

/** Keeps a row that snaps at `index`, whoever moved it: the reader's finger, a press, or its own new size. */
function useSnapped(
  row: RefObject<HTMLElement | null>,
  index: number,
  onIndex: (index: number) => void,
) {
  /** Where a press sends it, until it rests there: a picture that loads on the way has the browser snap back. */
  const aim = useRef<number>(undefined);
  const rest = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [arrive] = useState(() => () => {
    clearTimeout(rest.current);
    rest.current = setTimeout(() => {
      const element = row.current;
      if (aim.current !== undefined && element !== null) {
        centre(element, aim.current, "instant");
      }
      aim.current = undefined;
    }, REST_MS);
  });
  const latest = useRef({ index, onIndex });
  const isFirst = useRef(true);
  useLayoutEffect(() => {
    latest.current = { index, onIndex };
    if (isFirst.current) {
      isFirst.current = false;
      centre(row.current, index, "instant");
    } else if (row.current !== null && nearest(row.current) !== index) {
      aim.current = index;
      centre(row.current, index, "smooth");
      arrive();
    }
  });
  useEffect(() => {
    const element = row.current;
    if (element === null) {
      return undefined;
    }
    let isTouched = false;
    const resized = new ResizeObserver(() => {
      if (!isTouched) {
        centre(element, latest.current.index, "instant");
      }
    });
    resized.observe(element);
    for (const child of element.children) {
      resized.observe(child);
    }
    const scrolled = () => {
      if (aim.current !== undefined) {
        arrive();
        return;
      }
      const at = nearest(element);
      if (at !== latest.current.index) {
        latest.current.onIndex(at);
      }
    };
    const taken = () => {
      isTouched = true;
      aim.current = undefined;
    };
    const left = () => {
      isTouched = false;
    };
    element.addEventListener("scroll", scrolled, { passive: true });
    element.addEventListener("touchstart", taken, { passive: true });
    element.addEventListener("touchend", left, { passive: true });
    element.addEventListener("touchcancel", left, { passive: true });
    element.addEventListener("wheel", taken, { passive: true });
    return () => {
      clearTimeout(rest.current);
      resized.disconnect();
      element.removeEventListener("scroll", scrolled);
      element.removeEventListener("touchstart", taken);
      element.removeEventListener("touchend", left);
      element.removeEventListener("touchcancel", left);
      element.removeEventListener("wheel", taken);
    };
  }, [row, arrive]);
}

const middleOf = (element: Element): number => {
  const { left, width } = element.getBoundingClientRect();
  return left + width / 2;
};

function centre(row: Element | null, index: number, behavior: ScrollBehavior): void {
  const one = row?.children[index];
  if (row !== null && one !== undefined) {
    row.scrollTo({
      left: row.scrollLeft + middleOf(one) - middleOf(row),
      behavior: prefersReducedMotion() ? "auto" : behavior,
    });
  }
}

function nearest(row: Element): number {
  const middle = middleOf(row);
  const far = [...row.children].map((one) => Math.abs(middleOf(one) - middle));
  return far.indexOf(Math.min(...far));
}

/** Gives the pictures the height that the rest of their card leaves, so that the question and its buttons are on one screen. */
function useRoom(row: RefObject<HTMLElement | null>): void {
  // After each change of the page too: the result over a question can arrive after it.
  useLayoutEffect(() => fit(row.current));
  useLayoutEffect(() => {
    const element = row.current;
    const card = element?.closest(".questions");
    const frame = card?.closest(".deck, .scroll");
    if (card === null || card === undefined || frame === null || frame === undefined) {
      return undefined;
    }
    const resized = new ResizeObserver(() => fit(element));
    resized.observe(frame);
    const context = card.closest(".what")?.querySelector(".context");
    if (context !== null && context !== undefined) {
      resized.observe(context);
    }
    return () => resized.disconnect();
  }, [row]);
}

/** The pictures of a question in Focus that are settled: under its words, or small beside them, which no later change of the screen undoes. */
const placed = new WeakSet<HTMLElement>();

function fit(element: HTMLElement | null): void {
  const card = element?.closest<HTMLElement>(".questions") ?? null;
  const frame = card?.closest<HTMLElement>(".deck, .scroll") ?? null;
  if (element === null || card === null || frame === null) {
    return;
  }
  const { paddingBlockStart, paddingBlockEnd } = getComputedStyle(frame);
  const free =
    frame.clientHeight - Number.parseFloat(paddingBlockStart) - Number.parseFloat(paddingBlockEnd);
  const inFocus = element.closest<HTMLElement>(".focus-card");
  const what = inFocus?.querySelector(".what");
  const others =
    inFocus === null || what === null || what === undefined
      ? card.offsetHeight + aboveOf(card)
      : inFocus.offsetHeight - what.clientHeight + endOf(card, what) + CLOUD;
  const high = free - others + element.offsetHeight;
  const least = inFocus === null ? HIGH.least : LEAST_IN_FOCUS;
  const isLone = element.hasAttribute("data-one") && element.closest(".weighed") === null;
  const isSized = element.querySelector(".view[data-unsized]") === null;
  if (inFocus !== null && isLone && isSized && !placed.has(element) && inFocus.offsetHeight > 0) {
    placed.add(element);
    const isLong = element.querySelector(".view[data-wide]") === null;
    element.toggleAttribute("data-beside", isLong && high < least);
  }
  if (element.hasAttribute("data-beside")) {
    element.style.removeProperty("--high");
    return;
  }
  const px = `${Math.round(Math.min(Math.max(high, least), HIGH.most))}px`;
  if (element.style.getPropertyValue("--high") !== px) {
    element.style.setProperty("--high", px);
  }
}

/** How far down `what` the last button of the `card` ends: why it is asked and the rest of the answer are under that. */
function endOf(card: Element, what: Element): number {
  const last = [...card.querySelectorAll("button")].at(-1) ?? card;
  const why = card.querySelector(".question > p:not(.view-note)");
  const isAfterWhy = last.closest(".question") === null;
  return (
    last.getBoundingClientRect().bottom -
    (isAfterWhy ? (why?.getBoundingClientRect().height ?? 0) : 0) -
    what.getBoundingClientRect().top +
    what.scrollTop
  );
}

/** What a card in Focus leaves for the cloud that sits on it. */
const CLOUD = 84;
/** The spaces above and below a card in a chat. */
const SPACES = 44;

/** The height of the result that a question stands under. */
function aboveOf(card: HTMLElement): number {
  const lead = card.closest(".card-morph")?.previousElementSibling;
  return SPACES + (lead?.matches(".lead") === true ? lead.getBoundingClientRect().height : 0);
}

/**
 * What the options show, side by side, the one that is looked at in the middle. A press on that one opens it over the
 * whole screen; a press on another brings it to the middle.
 */
export function Views({
  options,
  look,
  agent,
  onLook,
  onChoose,
  children,
}: {
  options: ReadonlyArray<Looked>;
  look: number;
  /** The agent through which another member's files are read. */
  agent?: string | undefined;
  onLook: (index: number) => void;
  /** Undefined when the picture is about the question and not one of its options. */
  onChoose?: (() => void) | undefined;
  /** What says something about the picture. */
  children?: ReactNode;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [ratios, setRatios] = useState<ReadonlyMap<number, number>>(new Map());
  const [isWhole, setWhole] = useState(false);
  useRoom(row);
  useSnapped(row, look, onLook);
  return (
    <>
      <div ref={row} className="views" data-one={options.length === 1 ? "" : undefined}>
        {options.map(({ label, shows }, index) => {
          const known = ratios.get(index) ?? knownRatio(shows, agent, label);
          const ratio = Math.max(known ?? (options.length === 1 ? 1.5 : 0.5), NARROWEST);
          const style: CSSProperties & { "--ratio": number } = { "--ratio": ratio };
          return (
            <button
              key={label}
              type="button"
              className="view"
              data-wide={ratio > 1 || undefined}
              data-unsized={shows !== undefined && known === undefined ? "" : undefined}
              style={style}
              aria-current={index === look}
              aria-disabled={index === look && shows === undefined}
              aria-haspopup={index === look && shows !== undefined ? "dialog" : undefined}
              aria-label={index === look && shows !== undefined ? `${label}, full size` : label}
              onClick={() => {
                if (index !== look) {
                  onLook(index);
                } else if (shows !== undefined) {
                  setWhole(true);
                }
              }}
            >
              {shows === undefined ? (
                <span className="no-view">No picture for this option</span>
              ) : (
                <>
                  <Small
                    file={shows}
                    label={label}
                    agent={agent}
                    isLooked={index === look}
                    onRatio={(next) =>
                      setRatios((before) =>
                        before.get(index) === next ? before : new Map([...before, [index, next]]),
                      )
                    }
                  />
                  <span className="grow">
                    <GrowIcon />
                    {isLivePage(shows.contentType) && "Try it"}
                  </span>
                </>
              )}
            </button>
          );
        })}
      </div>
      {children}
      {isWhole && (
        <Whole
          options={options}
          look={look}
          agent={agent}
          from={() => row.current?.children[look]}
          onLook={onLook}
          onChoose={onChoose}
          onClose={() => setWhole(false)}
        />
      )}
    </>
  );
}

// agent-default (not a user rule): 2026-12-29 — how far down its bar is pulled for the view to close.
const PULLED = 70;

/** Has `view` follow a finger that pulls its `bar` down, and closes it when that went far enough. */
export function followPull(
  bar: HTMLElement,
  view: HTMLElement | null,
  close: () => void,
): () => void {
  let from: number | undefined;
  let by = 0;
  const still = new Stillness();
  const putBack = () => {
    view?.style.removeProperty("translate");
    by = 0;
  };
  const begin = (event: TouchEvent) => {
    putBack();
    still.over();
    from = event.touches.length === 1 ? event.touches[0]?.clientY : undefined;
  };
  const move = (event: TouchEvent) => {
    const y = event.touches[0]?.clientY;
    if (from !== undefined && y !== undefined && view !== null) {
      by = Math.max(0, y - from);
      view.style.translate = `0 ${by}px`;
      still.moved(putBack);
    }
  };
  const end = () => {
    from = undefined;
    still.over();
    const isPulled = by > PULLED;
    putBack();
    if (isPulled) {
      close();
    }
  };
  bar.addEventListener("touchstart", begin, { passive: true });
  bar.addEventListener("touchmove", move, { passive: true });
  bar.addEventListener("touchend", end, { passive: true });
  bar.addEventListener("touchcancel", end, { passive: true });
  return () => {
    still.over();
    bar.removeEventListener("touchstart", begin);
    bar.removeEventListener("touchmove", move);
    bar.removeEventListener("touchend", end);
    bar.removeEventListener("touchcancel", end);
  };
}

/** Lets `element` grow out of where `from` is, or shrink back into it. */
function grown(
  element: Element | null | undefined,
  from: Element | null | undefined,
  direction: "normal" | "reverse",
): Animation | undefined {
  if (element === null || element === undefined || from === null || from === undefined) {
    return undefined;
  }
  const to = element.getBoundingClientRect();
  const small = from.getBoundingClientRect();
  if (prefersReducedMotion() || to.width === 0 || small.width === 0) {
    return undefined;
  }
  const scale = small.width / to.width;
  const corner = Number.parseFloat(getComputedStyle(from).borderTopLeftRadius);
  return element.animate(
    [
      {
        translate: `${small.left - to.left}px ${small.top - to.top}px`,
        scale,
        transformOrigin: "0 0",
        borderRadius: `${corner / scale}px`,
      },
      { translate: "0 0", scale: 1, transformOrigin: "0 0", borderRadius: "0" },
    ],
    { ...GROW, direction, fill: "backwards" },
  );
}

/** What the options show, one at a time over the whole screen, where a page can be tried and the choice made. */
export function Whole({
  options,
  look,
  agent,
  from,
  onLook,
  onChoose,
  onClose,
}: {
  options: ReadonlyArray<Looked>;
  look: number;
  agent?: string | undefined;
  /** The small one it grows out of. */
  from: () => Element | null | undefined;
  onLook: (index: number) => void;
  onChoose?: (() => void) | undefined;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const isLeaving = useRef(false);
  const leaves = leavesOf(options);
  const at = leaves.findIndex((leaf) => leaf.at.includes(look));
  const shownNow = () => row.current?.children[at]?.querySelector("img, .live-page");
  useSnapped(row, at, (index) => {
    const [first] = leaves[index]?.at ?? [];
    if (first !== undefined && !isLeaving.current) {
      onLook(first);
    }
  });
  useLayoutEffect(() => {
    const element = dialog.current;
    if (element?.open !== false) {
      return;
    }
    element.showModal();
    if (row.current !== null) {
      row.current.scrollLeft = at * row.current.clientWidth;
    }
    if (!prefersReducedMotion()) {
      element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
    }
    grown(shownNow(), from(), "normal");
  });
  const leave = (then: () => void) => {
    if (isLeaving.current) {
      return;
    }
    isLeaving.current = true;
    const shrinks = grown(shownNow(), from(), "reverse");
    const element = dialog.current;
    if (shrinks === undefined || element === null) {
      then();
      return;
    }
    element.inert = true;
    element.animate([{ opacity: 1 }, { opacity: 1, offset: 0.4 }, { opacity: 0 }], {
      ...GROW,
      fill: "forwards",
    });
    shrinks.addEventListener("finish", then);
    shrinks.addEventListener("cancel", then);
  };
  const option = options[look];
  const step = (by: number) => {
    if (!isLeaving.current && options[look + by] !== undefined) {
      onLook(look + by);
    }
  };
  return createPortal(
    <dialog
      ref={dialog}
      className="whole"
      data-pages={
        leaves.some(({ file }) => file !== undefined && isLivePage(file.contentType))
          ? ""
          : undefined
      }
      aria-label={option?.label}
      onCancel={(event) => {
        event.preventDefault();
        leave(onClose);
      }}
      onKeyDown={({ key }) => {
        if (key === "ArrowLeft" || key === "ArrowRight") {
          step(key === "ArrowLeft" ? -1 : 1);
        }
      }}
    >
      <div ref={row} className="leaves">
        {leaves.map(({ key, file, at: shown }) => (
          <div key={key} className="leaf">
            {file === undefined ? (
              <p className="quiet">No picture for this option</p>
            ) : isLivePage(file.contentType) ? (
              <LiveAnswersContext value={undefined}>
                <LivePage
                  id={file.id}
                  src={livePageUrl(file.id, agent)}
                  name={file.name}
                  option={options[shown.includes(look) ? look : (shown[0] ?? 0)]?.label}
                />
              </LiveAnswersContext>
            ) : (
              <Large
                src={fileUrl(file.id, agent)}
                alt={options[shown[0] ?? 0]?.label ?? file.name}
              />
            )}
          </div>
        ))}
      </div>
      <footer
        ref={(bar) =>
          bar === null ? undefined : followPull(bar, dialog.current, () => leave(onClose))
        }
      >
        <button
          type="button"
          className="less"
          aria-label={onChoose === undefined ? "Close" : "Back to the question"}
          onClick={() => leave(onClose)}
        >
          <ShrinkIcon />
        </button>
        {options.length > 1 && (
          <button
            type="button"
            className="turn"
            aria-label="Previous option"
            disabled={look === 0}
            onClick={() => step(-1)}
          >
            <BackIcon />
          </button>
        )}
        <b aria-live="polite">{option?.label}</b>
        {options.length > 1 && (
          <button
            type="button"
            className="turn"
            aria-label="Next option"
            disabled={look === options.length - 1}
            onClick={() => step(1)}
          >
            <ChevronIcon />
          </button>
        )}
        {onChoose !== undefined && (
          <button
            ref={ticks}
            type="button"
            className="choose"
            onClick={() =>
              leave(() => {
                onClose();
                onChoose();
              })
            }
          >
            Choose
          </button>
        )}
      </footer>
    </dialog>,
    document.body,
  );
}

/** The small picture beside a choice that was made, which opens all that could be chosen. */
export function Thumb({
  options,
  chosen,
  agent,
}: {
  options: ReadonlyArray<Looked>;
  chosen: string;
  agent?: string | undefined;
}) {
  const [look, setLook] = useState<number>();
  const button = useRef<HTMLButtonElement>(null);
  const at = Math.max(
    options.findIndex(({ label }) => label === chosen),
    0,
  );
  const option = options[at];
  if (option?.shows === undefined) {
    return null;
  }
  return (
    <>
      <button
        ref={button}
        type="button"
        className="thumb"
        aria-label={`What was shown: ${option.label}`}
        aria-haspopup="dialog"
        onClick={(event) => {
          event.stopPropagation();
          setLook(at);
        }}
      >
        <Small file={option.shows} label={option.label} agent={agent} />
      </button>
      {look !== undefined && (
        <Whole
          options={options}
          look={look}
          agent={agent}
          from={() => (look === at ? button.current : undefined)}
          onLook={setLook}
          onClose={() => setLook(undefined)}
        />
      )}
    </>
  );
}

type Fit = "whole" | "down" | "across";

/** A picture shown whole, or filling the screen and moved about when it is long; a press changes between the two. */
function Large({ src, alt }: { src: string; alt: string }) {
  const [{ fit, other }, setFit] = useState<{ fit: Fit; other?: Fit; isPressed?: boolean }>({
    fit: "whole",
  });
  return (
    <button
      type="button"
      className="large"
      data-fit={fit}
      aria-disabled={other === undefined}
      onClick={() =>
        // It may have loaded since this was drawn.
        setFit((now) =>
          now.other === undefined
            ? { fit: now.fit, isPressed: true }
            : { fit: now.other, other: now.fit },
        )
      }
    >
      <VisibleImage
        src={src}
        alt={alt}
        draggable={false}
        onLoad={({ currentTarget: image }) => {
          const { clientWidth, clientHeight } = image.closest(".leaf") ?? image;
          const ratio = image.naturalWidth / Math.max(image.naturalHeight, 1);
          const fills = ratio * clientHeight > clientWidth ? "across" : "down";
          const isLong = ratio * clientHeight < clientWidth * LEAST_WIDTH;
          // It is on screen a moment before this, and may have been pressed by then.
          setFit(({ isPressed }) =>
            isPressed === true || isLong
              ? { fit: fills, other: "whole" }
              : { fit: "whole", other: fills },
          );
        }}
      />
    </button>
  );
}
