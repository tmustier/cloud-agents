import { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";
import type { RefObject } from "react";
import type { PictureSize } from "../src/picture-size.ts";
import type { TimelineFile } from "../src/timeline.ts";
import { checkOwner, fetchForOwner } from "./owner.ts";
import { onForget } from "./kept.ts";

/** A picture or a recording that this page has read. Only the page's memory has it: the Worker lets no browser keep one. */
export type Media = { url: string; size: PictureSize | undefined };

// agent-default (not a user rule): 2026-12-30 — how much of what agents sent stays in the page's memory.
const MOST_KEPT = 60_000_000;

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
const claimedListeners = new Set<(src: string) => void>();

/** Calls `tell` when another reader joins an in-flight read of `src`. */
export function hearMediaClaim(tell: (src: string) => void): () => void {
  claimedListeners.add(tell);
  return () => {
    claimedListeners.delete(tell);
  };
}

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

function pictureName(response: Response): string | undefined {
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(
    response.headers.get("content-disposition") ?? "",
  )?.[1];
  try {
    return encoded === undefined ? undefined : decodeURIComponent(encoded);
  } catch {
    return undefined;
  }
}

async function read(src: string, signal: AbortSignal): Promise<Media | undefined> {
  const response = await fetchForOwner(src, { signal });
  if (!response.ok) {
    return undefined;
  }
  const blob = await response.blob();
  signal.throwIfAborted();
  const name = pictureName(response);
  const image = new Image();
  const url = URL.createObjectURL(blob);
  const release = () => URL.revokeObjectURL(url);
  signal.addEventListener("abort", release);
  try {
    image.src = url;
    await image.decode();
    checkOwner();
    signal.throwIfAborted();
  } catch {
    if (!signal.aborted) {
      release();
    }
    return undefined;
  } finally {
    signal.removeEventListener("abort", release);
  }
  const size = { width: image.naturalWidth, height: image.naturalHeight };
  const media = { url, size };
  held.set(src, {
    media,
    blob,
    bytes: blob.size,
    users: 0,
    ...(name !== undefined && { file: { name, contentType: blob.type } }),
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
  if (pending.users > 1) {
    for (const tell of claimedListeners) {
      tell(src);
    }
  }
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

let seen = 0;
const heard = new Set<() => void>();

/** How many pictures in view are on their way. */
export const seenComing = (): number => seen;

/** Calls `tell` whenever that number changes. */
export function hearSeen(tell: () => void): () => void {
  heard.add(tell);
  return () => heard.delete(tell);
}

function countSeen(by: 1 | -1): void {
  seen += by;
  for (const tell of heard) {
    tell();
  }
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
    let isComing = true;
    const end = () => {
      if (isComing) {
        isComing = false;
        countSeen(-1);
      }
    };
    const read = readMedia(src, request.signal);
    countSeen(1);
    void read.then((found) => {
      end();
      if (!request.signal.aborted) {
        setResult({ src, failed: found === undefined });
      }
    });
    return () => {
      request.abort();
      end();
    };
  }, [src, needsRead]);
  useHeld(src, visible && media !== undefined);
  return media ?? (result?.src === src && result.failed ? null : undefined);
}

onForget(() => {
  for (const { stop } of coming.values()) {
    stop.abort();
  }
  coming.clear();

  for (const { media } of held.values()) {
    URL.revokeObjectURL(media.url);
  }
  held.clear();
});
