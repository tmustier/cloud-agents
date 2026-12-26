/** How the Worker sends what agents and people made. It is served beside the page, so none of it may run there. */

/** Pictures a browser only draws. SVG is not one: opened by itself, it can run scripts. */
const DRAWN = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** The browser may keep it, but has to ask again before each use, which needs the sign-in. */
const HEADERS = {
  "cache-control": "private, no-cache",
  "content-security-policy": "default-src 'none'; sandbox",
  "x-content-type-options": "nosniff",
};

/** A picture from a transcript. A connector may call anything a picture; what is not one here is only a download. */
export function pictureAnswer(body: BodyInit, type: string, id: string): Response {
  const isDrawn = DRAWN.has(type);
  return new Response(body, {
    headers: {
      ...HEADERS,
      etag: `"${id}"`,
      "content-type": isDrawn ? type : "application/octet-stream",
      "content-disposition": isDrawn ? "inline" : "attachment",
    },
  });
}

export function fileAnswer(
  body: BodyInit,
  file: { id: string; name: string; contentType: string },
): Response {
  const name = encodeURIComponent(file.name).replaceAll("'", "%27");
  return new Response(body, {
    headers: {
      ...HEADERS,
      etag: `"${file.id}"`,
      "content-type": file.contentType,
      "content-disposition": `attachment; filename*=UTF-8''${name}`,
    },
  });
}

/** `answer`, or that the browser's copy still holds. Its owner was checked to get here. */
export async function ifChanged(request: Request, answer: Response): Promise<Response> {
  const etag = answer.headers.get("etag");
  // Cloudflare marks a tag as weak when it compresses the answer.
  if (etag === null || request.headers.get("if-none-match")?.replace(/^W\//, "") !== etag) {
    return answer;
  }
  await answer.body?.cancel();
  return new Response(null, { status: 304, headers: answer.headers });
}
