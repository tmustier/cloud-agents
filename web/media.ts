import { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";
import type { RefObject } from "react";
import type { PictureSize } from "../src/picture-size.ts";
import type { TimelineFile } from "../src/timeline.ts";
import { fetchForOwner } from "./owner.ts";
import type { Item } from "./focus.ts";
import { onForget } from "./kept.ts";
import type { Place } from "./places.ts";
import { readSinceAsked } from "./since-asked.ts";

/** A picture or a recording that this page has read. Only the page's memory has it: the Worker lets no browser keep one. */
export type Media = { url: string; size: PictureSize | undefined };

// agent-default (not a user rule): 2026-12-30 — how much of what agents sent stays in the page's memory.
const MOST_KEPT = 60_000_000;
// agent-default (not a user rule): 2026-12-30 — how many cards in Focus have their summaries read before they are looked at.
const CARDS_AHEAD = 3;

type Kept = {
  media: Media;
  bytes: number;
  users: number;
  /** What it was read as, to save it without reading it again: the page's policy lets nothing fetch a blob's address. */
  blob?: Blob;
  file?: { name: string; contentType: string };
};
type Pending = { result: Promise<Media | undefined>; stop: AbortController; users: number };
const held = new Map<string, Kept>();
const coming = new Map<string, Pending>();
let signedIn = 0;

export function keptPicture(src: string) {
  const one = held.get(src);
  return one?.file?.contentType.startsWith("image/") ? { ...one.file, size: one.bytes } : undefined;
}

export const blobNow = (src: string): Blob | undefined => held.get(src)?.blob;

export const mediaNow = (src: string): Media | undefined => held.get(src)?.media;

/** The address of a recording's still; undefined for a recording that was only just picked on this device. */
export const stillUrl = (src: string): string | undefined =>
  src.startsWith("blob:") ? undefined : `${src}${src.includes("?") ? "&" : "?"}as=still`;

function makeRoom(newest?: string): void {
  let bytes = [...held.values()].reduce((sum, one) => sum + one.bytes, 0);
  for (const [src, one] of held) {
    if (bytes <= MOST_KEPT) {
      return;
    }
    if (one.users === 0 && src !== newest) {
      bytes -= one.bytes;
      held.delete(src);
      URL.revokeObjectURL(one.media.url);
    }
  }
}

/** Takes ownership of an uploaded picture's preview until it is evicted or the owner signs out. */
export function keepUpload(
  src: string,
  url: string,
  bytes: number,
  { width, height, name, contentType }: TimelineFile,
  blob?: Blob,
): void {
  if (held.has(src) || coming.has(src)) {
    URL.revokeObjectURL(url);
    return;
  }
  const size = width === undefined || height === undefined ? undefined : { width, height };
  held.set(src, {
    media: { url, size },
    bytes,
    users: 0,
    file: { name, contentType },
    ...(blob && { blob }),
  });
  makeRoom(src);
}

async function read(src: string, signal: AbortSignal): Promise<Media | undefined> {
  const during = signedIn;
  const response = await fetchForOwner(src, { signal });
  if (!response.ok) {
    return undefined;
  }
  const blob = await response.blob();
  signal.throwIfAborted();
  const url = URL.createObjectURL(blob);
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } catch {
    URL.revokeObjectURL(url);
    return undefined;
  }
  if (during !== signedIn || signal.aborted) {
    URL.revokeObjectURL(url);
    return undefined;
  }
  const size = { width: image.naturalWidth, height: image.naturalHeight };
  const media = { url, size };
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(
    response.headers.get("content-disposition") ?? "",
  )?.[1];
  held.set(src, {
    media,
    blob,
    bytes: blob.size,
    users: 0,
    ...(encoded !== undefined && {
      file: { name: decodeURIComponent(encoded), contentType: blob.type },
    }),
  });
  makeRoom(src);
  return media;
}

/** Shares a read until its last reader leaves, even when several places show the same picture. */
export function readMedia(src: string, signal?: AbortSignal): Promise<Media | undefined> {
  if (signal?.aborted) {
    return Promise.resolve(undefined);
  }
  const kept = held.get(src);
  if (kept !== undefined) {
    held.delete(src);
    held.set(src, kept);
    return Promise.resolve(kept.media);
  }
  let work = coming.get(src);
  if (work === undefined) {
    const stop = new AbortController();
    const result = read(src, stop.signal)
      .catch(() => undefined)
      .finally(() => {
        if (coming.get(src)?.stop === stop) {
          coming.delete(src);
        }
      });
    work = { stop, result, users: 0 };
    coming.set(src, work);
  }
  const pending = work;
  pending.users++;
  const leave = () => {
    pending.users--;
    queueMicrotask(() => {
      if (pending.users === 0 && coming.get(src) === pending) {
        coming.delete(src);
        pending.stop.abort();
      }
    });
  };
  signal?.addEventListener("abort", leave, { once: true });
  return pending.result.finally(() => signal?.removeEventListener("abort", leave));
}

/** Keeps `src` in memory for as long as an element draws it. */
export function useHeld(src: string, isDrawn: boolean): void {
  useEffect(() => {
    const kept = isDrawn ? held.get(src) : undefined;
    if (kept === undefined) {
      return undefined;
    }
    kept.users += 1;
    return () => {
      kept.users -= 1;
      makeRoom();
    };
  }, [src, isDrawn]);
}

export const MediaShown = createContext(true);
const watching = new Map<Element, (inView: boolean) => void>();
let observer: IntersectionObserver | undefined;

function watchPage() {
  if (document.hidden || !navigator.onLine) {
    observer?.disconnect();
    observer = undefined;
    for (const tell of watching.values()) {
      tell(false);
    }
  } else if (observer === undefined) {
    observer = new IntersectionObserver((entries, source) => {
      if (observer === source) {
        for (const entry of entries) {
          watching.get(entry.target)?.(entry.isIntersecting);
        }
      }
    });
    for (const element of watching.keys()) {
      observer.observe(element);
    }
  }
}

/** Visible through every enclosing scroller, on an uncovered screen of the active page. */
export function useVisible(box: RefObject<Element | null>): boolean {
  const shown = useContext(MediaShown);
  const [visible, setVisible] = useState(false);
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null || !shown) {
      return undefined;
    }
    watching.set(element, setVisible);
    if (watching.size === 1) {
      document.addEventListener("visibilitychange", watchPage);
      window.addEventListener("offline", watchPage);
      window.addEventListener("online", watchPage);
      watchPage();
    } else {
      observer?.observe(element);
    }
    return () => {
      observer?.unobserve(element);
      watching.delete(element);
      if (watching.size === 0) {
        document.removeEventListener("visibilitychange", watchPage);
        window.removeEventListener("offline", watchPage);
        window.removeEventListener("online", watchPage);
        observer?.disconnect();
        observer = undefined;
      }
    };
  }, [box, shown]);
  return shown && visible;
}

/** The original in this document's memory, undefined while waiting, null after a failed read. */
export function useMedia(src: string, visible: boolean): Media | undefined | null {
  const [result, setResult] = useState<{ src: string; failed: boolean }>();
  const local = src.startsWith("blob:") || src.startsWith("data:");
  const media = local ? { url: src, size: undefined } : mediaNow(src);
  const needsRead = visible && media === undefined;
  useEffect(() => {
    if (!needsRead) {
      return undefined;
    }
    const request = new AbortController();
    void readMedia(src, request.signal).then((found) => {
      if (!request.signal.aborted) {
        setResult({ src, failed: found === undefined });
      }
    });
    return () => request.abort();
  }, [src, needsRead]);
  useHeld(src, visible && media !== undefined);
  return media ?? (result?.src === src && result.failed ? null : undefined);
}

export function cardsAhead(
  items: ReadonlyArray<Item>,
  place: Place | undefined,
  at?: string,
): ReadonlyArray<Item> {
  if (place !== "focus") {
    return place === "threads" ? items.slice(0, 1) : [];
  }
  const from = Math.max(
    items.findIndex(({ key }) => key === at),
    0,
  );
  return items.slice(from, from + CARDS_AHEAD);
}

/** Warms just the summaries and the current chat. Pictures are requested by their visible elements. */
export async function readCards(
  cards: ReadonlyArray<Item>,
  inFocus: boolean,
  signal: AbortSignal,
): Promise<void> {
  for (const [index, card] of cards.entries()) {
    if (signal.aborted) {
      return;
    }
    if (card.kind !== "missed") {
      await readSinceAsked(card.agent, inFocus && index === 0);
    }
  }
}

/** Has what the card `at` in Focus and those after it show ready before they are looked at. */
export function useCardsAhead(
  items: ReadonlyArray<Item>,
  place: Place | undefined,
  at?: string,
): void {
  const cards = cardsAhead(items, place, at);
  const key = cards.map((item) => `${item.key} ${item.agent.updatedAt}`).join("\n");
  useEffect(() => {
    if (!key) {
      return undefined;
    }
    let looking: AbortController | undefined;
    const stop = () => looking?.abort();
    const look = () => {
      stop();
      if (document.visibilityState === "visible") {
        looking = new AbortController();
        void readCards(cards, place === "focus", looking.signal);
      }
    };
    look();
    const unsubscribe = onForget(stop);
    document.addEventListener("visibilitychange", look);
    return () => {
      stop();
      unsubscribe();
      document.removeEventListener("visibilitychange", look);
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `key` changes with what the cards show, and the list is new at each reading of it.
  }, [key, place]);
}

onForget(() => {
  signedIn += 1;
  for (const { stop } of coming.values()) {
    stop.abort();
  }
  coming.clear();

  for (const { media } of held.values()) {
    URL.revokeObjectURL(media.url);
  }
  held.clear();
});
