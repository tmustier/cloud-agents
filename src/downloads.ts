import { isHeaderValue } from "./content-type.ts";

// Files are served from the page's origin, and an SVG opened by itself can run scripts.
const DRAWN = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export const isDrawn = (type: string): boolean => DRAWN.has(type);

const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; sandbox",
  "x-content-type-options": "nosniff",
};

export function pictureAnswer(body: BodyInit, type: string): Response {
  const drawn = isDrawn(type);
  return new Response(body, {
    headers: {
      ...HEADERS,
      "content-type": drawn ? type : "application/octet-stream",
      "content-disposition": drawn ? "inline" : "attachment",
    },
  });
}

export type Part = { offset: number; length: number };

// Browsers need Range requests to play and seek a recording.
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

export function noSuchPart(size: number): Response {
  return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
}
