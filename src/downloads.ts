/** How the Worker sends what agents and people made. It is served beside the page, so none of it may run there. */

import { isHeaderValue } from "./content-type.ts";

/** Pictures a browser only draws. SVG is not one: opened by itself, it can run scripts. */
const DRAWN = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** No browser keeps it: what agents and people made should not stay on a device beyond the sign-in. */
const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; sandbox",
  "x-content-type-options": "nosniff",
};

/** A picture from a transcript. A connector may call anything a picture; what is not one here is only a download. */
export function pictureAnswer(body: BodyInit, type: string): Response {
  const isDrawn = DRAWN.has(type);
  return new Response(body, {
    headers: {
      ...HEADERS,
      "content-type": isDrawn ? type : "application/octet-stream",
      "content-disposition": isDrawn ? "inline" : "attachment",
    },
  });
}

export type Part = { offset: number; length: number };

/**
 * The part of `size` bytes that a `Range` header asks for, which a browser needs to play and seek a recording: "none"
 * when it lies outside them, undefined when the header asks for everything or for several parts.
 */
export function partOf(range: string | null, size: number): Part | "none" | undefined {
  const [, first = "", last = ""] = /^bytes=(\d*)-(\d*)$/i.exec(range?.trim() ?? "") ?? [];
  if (first === "" && last === "") {
    return undefined;
  }
  if (first === "") {
    const length = Math.min(Number(last), size);
    return length === 0 ? "none" : { offset: size - length, length };
  }
  const offset = Number(first);
  if (offset >= size) {
    return "none";
  }
  const end = last === "" ? size - 1 : Math.min(Number(last), size - 1);
  return end < offset ? undefined : { offset, length: end - offset + 1 };
}

/** The file, or the `part` of its `size` bytes that `body` is. */
export function fileAnswer(
  body: BodyInit,
  file: { id: string; name: string; contentType: string; size: number },
  part?: Part,
): Response {
  const name = encodeURIComponent(file.name.toWellFormed()).replaceAll(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const end = part === undefined ? 0 : part.offset + part.length - 1;
  return new Response(body, {
    status: part === undefined ? 200 : 206,
    headers: {
      ...HEADERS,
      "accept-ranges": "bytes",
      "content-type":
        file.contentType.trim() !== "" && isHeaderValue(file.contentType)
          ? file.contentType
          : "application/octet-stream",
      "content-disposition": `attachment; filename*=UTF-8''${name}`,
      ...(part !== undefined && { "content-range": `bytes ${part.offset}-${end}/${file.size}` }),
    },
  });
}

/** For a `Range` outside the file's `size` bytes. */
export function noSuchPart(size: number): Response {
  return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
}
