import { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";
import type { RefObject } from "react";
import type { PictureSize } from "../src/picture-size.ts";
import type { TimelineFile } from "../src/timeline.ts";
import {
  canPersist,
  checkOwner,
  clearKeptMedia,
  fetchForOwner,
  MEDIA_CACHE,
  onDeparture,
  ownerSession,
  ownerSignal,
  stillSignedInHere,
} from "./owner.ts";
export { clearKeptMedia } from "./owner.ts";

/** A picture or a recording that this page has read, backed by memory and an owner-scoped Cache Storage bucket cleared on sign-out. */
export type Media = { url: string; size: PictureSize | undefined };

// agent-default (not a user rule): 2026-12-30 — how much of what agents sent stays in the page's memory.
const MOST_KEPT = 60_000_000;
// agent-default (not a user rule): 2027-01-01 — largest single media blob persisted in owner-scoped Cache Storage.
const MOST_CACHED_BYTES = 5_000_000;
// agent-default (not a user rule): 2027-01-01 — maximum media entries kept in owner-scoped Cache Storage (LRU).
const MOST_CACHED_ENTRIES = 40;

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
const originalAliases = new Map<string, string>();
const coming = new Map<string, Pending>();
const claimedListeners = new Set<(src: string) => void>();

function keptOf(src: string): Kept | undefined {
  const direct = held.get(src);
  if (direct !== undefined) {
    return direct;
  }
  const alias = originalAliases.get(src);
  return alias === undefined ? undefined : held.get(alias);
}

/** Calls `tell` when another reader joins an in-flight read of `src`. */
export function hearMediaClaim(tell: (src: string) => void): () => void {
  claimedListeners.add(tell);
  return () => {
    claimedListeners.delete(tell);
  };
}

export function keptPicture(src: string) {
  const one = keptOf(src);
  return one?.file?.contentType.startsWith("image/") ? { ...one.file, size: one.bytes } : undefined;
}

export const blobNow = (src: string): Blob | undefined => keptOf(src)?.blob;

export const mediaNow = (src: string): Media | undefined => keptOf(src)?.media;

/** The address of a recording's still; undefined for a recording that was only just picked on this device. */
export const stillUrl = (src: string): string | undefined =>
  src.startsWith("blob:") ? undefined : `${src}${src.includes("?") ? "&" : "?"}as=still`;

export type ThumbVariant = "thumb" | "strip";

const WORKER_IMAGE_PATH =
  /^\/api\/(?:files\/[^/?#]+|agents\/[^/?#]+(?:\/[^/?#]+)*\/images\/[^/?#]+)$/;

/** Whether `src` points at an auth-gated file or agent entry image served by the Worker. */
export function isWorkerImageUrl(src: string): boolean {
  if (src.startsWith("data:") || src.startsWith("blob:")) {
    return false;
  }
  const end = src.search(/[?#]/);
  const path = end === -1 ? src : src.slice(0, end);
  return WORKER_IMAGE_PATH.test(path);
}

/** The address of a downscaled WebP thumbnail for `/api/files/...` and `/api/agents/.../images/...` URLs. */
export function thumbUrl(src: string, variant: ThumbVariant = "thumb"): string {
  if (!isWorkerImageUrl(src)) {
    return src;
  }
  const hashIndex = src.indexOf("#");
  const withoutHash = hashIndex === -1 ? src : src.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : src.slice(hashIndex);
  const queryIndex = withoutHash.indexOf("?");
  const query = queryIndex === -1 ? "" : withoutHash.slice(queryIndex + 1);
  if (query !== "" && new URLSearchParams(query).has("as")) {
    return src;
  }
  const separator = query === "" ? "?" : "&";
  return `${withoutHash}${separator}as=${variant}${hash}`;
}

function originalUrlOf(src: string): string | undefined {
  const hashIndex = src.indexOf("#");
  const withoutHash = hashIndex === -1 ? src : src.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : src.slice(hashIndex);
  const queryIndex = withoutHash.indexOf("?");
  if (queryIndex === -1) {
    return undefined;
  }
  const path = withoutHash.slice(0, queryIndex);
  const params = new URLSearchParams(withoutHash.slice(queryIndex + 1));
  const variant = params.get("as");
  if (variant !== "thumb" && variant !== "strip") {
    return undefined;
  }
  params.delete("as");
  const nextQuery = params.toString();
  return `${path}${nextQuery === "" ? "" : `?${nextQuery}`}${hash}`;
}

function makeRoom(newest?: string): void {
  let bytes = [...held.values()].reduce((sum, one) => sum + one.bytes, 0);
  for (const [src, one] of held) {
    if (bytes <= MOST_KEPT) {
      return;
    }
    if (one.users === 0 && src !== newest) {
      bytes -= one.bytes;
      held.delete(src);
      for (const [original, alias] of originalAliases) {
        if (alias === src) {
          originalAliases.delete(original);
        }
      }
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

function currentOwner(): string | undefined {
  const current = ownerSession();
  if (current.phase === "certified") {
    return current.owner;
  }
  if (current.phase === "unverified") {
    return current.session?.owner;
  }
  return undefined;
}

const cacheKey = (owner: string, src: string): string =>
  `https://media.internal/${encodeURIComponent(owner)}/${encodeURIComponent(src)}`;

async function openMediaCache(): Promise<Cache | undefined> {
  if (typeof caches === "undefined") {
    return undefined;
  }
  try {
    return await caches.open(MEDIA_CACHE);
  } catch {
    return undefined;
  }
}

async function readCached(owner: string, src: string): Promise<Response | undefined> {
  const cache = await openMediaCache();
  if (cache === undefined) {
    return undefined;
  }
  try {
    const hit = await cache.match(cacheKey(owner, src));
    return hit !== undefined && hit.ok ? hit : undefined;
  } catch {
    return undefined;
  }
}

async function deleteCached(owner: string, src: string): Promise<void> {
  const cache = await openMediaCache();
  if (cache === undefined) {
    return;
  }
  try {
    await cache.delete(cacheKey(owner, src));
  } catch {
    // Ignore storage failures when removing a corrupt cache entry.
  }
}

async function putCached(
  owner: string,
  src: string,
  blob: Blob,
  contentType: string,
  disposition: string | null,
  isOriginal = false,
): Promise<void> {
  if (
    typeof caches === "undefined" ||
    blob.size > MOST_CACHED_BYTES ||
    !canPersist() ||
    currentOwner() !== owner
  ) {
    return;
  }
  const cache = await openMediaCache();
  if (cache === undefined || !canPersist() || currentOwner() !== owner) {
    return;
  }
  const key = cacheKey(owner, src);
  const headers = new Headers();
  if (contentType !== "") {
    headers.set("content-type", contentType);
  }
  if (disposition !== null) {
    headers.set("content-disposition", disposition);
  }
  if (isOriginal) {
    headers.set("x-image-original", "1");
  }
  const response = new Response(blob, { status: 200, headers });
  try {
    await cache.delete(key);
    if (!canPersist() || currentOwner() !== owner) {
      return;
    }
    await cache.put(key, response);
    if (ownerSignal.aborted || currentOwner() !== owner) {
      clearKeptMedia();
      return;
    }
    const keys = await cache.keys();
    const excess = keys.length - MOST_CACHED_ENTRIES;
    if (excess > 0) {
      await Promise.all(keys.slice(0, excess).map((old) => cache.delete(old)));
    }
  } catch {
    // QuotaExceededError or restricted storage only costs the reload head start.
  }
}

async function decodeBlob(
  blob: Blob,
  signal: AbortSignal,
): Promise<{ url: string; size: PictureSize } | undefined> {
  const image = new Image();
  const url = URL.createObjectURL(blob);
  const release = () => URL.revokeObjectURL(url);
  signal.addEventListener("abort", release);
  try {
    image.src = url;
    await image.decode();
    checkOwner();
    signal.throwIfAborted();
    return { url, size: { width: image.naturalWidth, height: image.naturalHeight } };
  } catch {
    if (!signal.aborted) {
      release();
    }
    return undefined;
  } finally {
    signal.removeEventListener("abort", release);
  }
}

async function read(src: string, signal: AbortSignal): Promise<Media | undefined> {
  const owner = typeof caches === "undefined" ? undefined : currentOwner();
  if (owner !== undefined && stillSignedInHere(owner)) {
    const cached = await readCached(owner, src);
    signal.throwIfAborted();
    checkOwner(owner);
    if (cached !== undefined) {
      const blob = await cached.blob();
      signal.throwIfAborted();
      const decoded = await decodeBlob(blob, signal);
      if (decoded !== undefined) {
        const name = pictureName(cached);
        const isOriginal = cached.headers.get("x-image-original") === "1";
        const media: Media = { url: decoded.url, size: decoded.size };
        held.set(src, {
          media,
          blob,
          bytes: blob.size,
          users: 0,
          ...(name !== undefined && { file: { name, contentType: blob.type } }),
        });
        if (isOriginal) {
          const original = originalUrlOf(src);
          if (original !== undefined) {
            originalAliases.set(original, src);
          }
        }
        makeRoom(src);
        void putCached(
          owner,
          src,
          blob,
          cached.headers.get("content-type") ?? blob.type,
          cached.headers.get("content-disposition"),
          isOriginal,
        );
        return media;
      }
      if (signal.aborted) {
        return undefined;
      }
      void deleteCached(owner, src);
    }
  }
  const response = await fetchForOwner(src, { signal });
  if (!response.ok) {
    return undefined;
  }
  const blob = await response.blob();
  signal.throwIfAborted();
  const decoded = await decodeBlob(blob, signal);
  if (decoded === undefined) {
    return undefined;
  }
  const name = pictureName(response);
  const isOriginal = response.headers.get("x-image-original") === "1";
  const media: Media = { url: decoded.url, size: decoded.size };
  held.set(src, {
    media,
    blob,
    bytes: blob.size,
    users: 0,
    ...(name !== undefined && { file: { name, contentType: blob.type } }),
  });
  if (isOriginal) {
    const original = originalUrlOf(src);
    if (original !== undefined) {
      originalAliases.set(original, src);
    }
  }
  makeRoom(src);
  const ownerAfter = currentOwner();
  if (response.status === 200 && ownerAfter !== undefined) {
    void putCached(
      ownerAfter,
      src,
      blob,
      response.headers.get("content-type") ?? blob.type,
      response.headers.get("content-disposition"),
      isOriginal,
    );
  }
  return media;
}

/** Shares a read until its last reader leaves, even when several places show the same picture. */
export function readMedia(src: string, signal?: AbortSignal): Promise<Media | undefined> {
  if (signal?.aborted) {
    return Promise.resolve(undefined);
  }
  const keptKey = held.has(src) ? src : originalAliases.get(src);
  const kept = keptKey === undefined ? undefined : held.get(keptKey);
  if (kept !== undefined && keptKey !== undefined) {
    held.delete(keptKey);
    held.set(keptKey, kept);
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
    const kept = isDrawn ? keptOf(src) : undefined;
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

onDeparture(() => {
  clearKeptMedia();
  for (const { stop } of coming.values()) {
    stop.abort();
  }
  coming.clear();

  for (const { media } of held.values()) {
    URL.revokeObjectURL(media.url);
  }
  held.clear();
  originalAliases.clear();
});
