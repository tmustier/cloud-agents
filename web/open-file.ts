import { checkOwner, ownerSignal, fetchForOwner } from "./owner.ts";
import { isLivePage } from "../src/live-page.ts";
import { FILE_VIEW_TYPE, parseFileView } from "../src/work-views.ts";
import { fileUrl } from "./api.ts";
import { loadColors } from "./code-lines.tsx";
import { extensionOf, lookOf, textIn, typeOf } from "./file-text.ts";
import type { FileLook } from "./file-text.ts";
import { layOut } from "./lay-out.ts";
import { keepUpload, keptPicture } from "./media.ts";
import { onForget } from "./kept.ts";
import { partsOf, STARTED } from "./file-parts.ts";
import type { FileParts } from "./file-parts.ts";
import type { PackedFormat } from "./office.ts";

// agent-default (not a user rule): 2026-12-30 — a larger packed file could fill a phone's memory.
const MOST_PACKED = 30_000_000;

const PACKED: ReadonlyMap<string, PackedFormat> = new Map([
  ["docx", "word"],
  ["docm", "word"],
  ["dotx", "word"],
  ["xlsx", "excel"],
  ["xlsm", "excel"],
  ["zip", "zip"],
]);

export type OpenedFile = { name: string; contentType: string; size: number } & (
  | {
      kind: "text";
      text: string | undefined;
      look: FileLook;
      first: number;
      isCut: boolean;
      isExcerpt: boolean;
    }
  | { kind: "picture" | "recording" | "sound" | "page" }
  | { kind: "pdf"; parts: FileParts }
  | { kind: "other"; why?: string }
);

const ENCODED_NAME = /filename\*=UTF-8''([^;]+)/i;

function headOf({ headers }: Response) {
  const encoded = ENCODED_NAME.exec(headers.get("content-disposition") ?? "")?.[1];
  const range = headers.get("content-range") ?? "";
  return {
    name: encoded === undefined ? "File" : decodeURIComponent(encoded),
    contentType: headers.get("content-type") ?? "",
    size: Number(range.split("/")[1] ?? headers.get("content-length") ?? 0),
  };
}

function drawnAs(
  name: string,
  contentType: string,
): Exclude<OpenedFile["kind"], "text" | "other"> | undefined {
  if (extensionOf(name) === "pdf" || typeOf(contentType) === "application/pdf") {
    return "pdf";
  }
  if (isLivePage(contentType)) {
    return "page";
  }
  const [kind] = contentType.split("/");
  if (kind === "image") {
    return "picture";
  }
  if (kind === "video") {
    return "recording";
  }
  return kind === "audio" ? "sound" : undefined;
}

async function read(
  id: string,
  shared: string | undefined,
  signal: AbortSignal,
): Promise<OpenedFile> {
  const url = fileUrl(id, shared);
  const kept = keptPicture(url);
  if (kept !== undefined) {
    return { ...kept, kind: "picture" };
  }
  const part = await fetchForOwner(url, { signal, headers: { range: `bytes=0-${STARTED - 1}` } });
  // An empty file answers a range request with 416.
  const response = part.status === 416 ? await fetchForOwner(url, { signal }) : part;
  if (!response.ok) {
    throw new Error(
      response.status === 404 ? "This file isn’t here anymore." : "This file couldn’t be loaded.",
    );
  }
  const head = headOf(response);
  const kind = drawnAs(head.name, head.contentType);
  if (kind === "picture") {
    let picture = await response.blob();
    if (picture.size < head.size) {
      const rest = await fetchForOwner(url, {
        signal,
        headers: { range: `bytes=${picture.size}-` },
      });
      if (!rest.ok) {
        throw new Error("This file couldn’t be loaded.");
      }
      const tail = await rest.blob();
      picture = rest.status === 206 ? new Blob([picture, tail], { type: head.contentType }) : tail;
    }
    signal.throwIfAborted();
    checkOwner();
    keepUpload(url, URL.createObjectURL(picture), picture.size, { ...head, id }, picture);
    return { ...head, kind };
  }
  if (kind === "pdf") {
    void import("./pdf-code.ts").then(({ startReader }) => startReader(), reportError);
    const start = response.arrayBuffer().then((bytes) => new Uint8Array(bytes));
    const parts = partsOf(url, head.size, start);
    // A zip's central directory is at its end, so that part is read first.
    parts.read(Math.max(head.size - 1, 0), head.size, ownerSignal).catch(() => {});
    parts.readAhead(ownerSignal).catch(() => {});
    return { ...head, kind, parts };
  }
  if (kind !== undefined) {
    await response.body?.cancel();
    return { ...head, kind };
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const size = Math.max(head.size, bytes.length);
  const isCut = size > bytes.length;
  const text = textIn(bytes, isCut);
  if (text === undefined) {
    return packed({ ...head, size }, async () =>
      isCut ? new Uint8Array(await (await fetch(url)).arrayBuffer()) : bytes,
    );
  }
  const { name, contentType } = head;
  if (contentType.startsWith(FILE_VIEW_TYPE)) {
    const view = parseFileView(JSON.parse(text));
    if (view?.kind === "text") {
      return {
        name: view.path,
        contentType: "text/plain",
        size: new TextEncoder().encode(view.text).length,
        kind: "text",
        text: view.text,
        look: await readable(view.path, lookOf(view.path, "", view.text), signal),
        first: view.from,
        isCut: view.isCut === true || view.text.split("\n").length < view.lines,
        isExcerpt: true,
      };
    }
  }
  return {
    name,
    contentType,
    size,
    kind: "text",
    text,
    look: await readable(name, lookOf(name, contentType, text), signal),
    first: 1,
    isCut,
    isExcerpt: false,
  };
}

// agent-default (not a user rule): 2027-01-02 — code that takes longer to color and lay out shows as it is.
const READABLE_MS = 3000;

async function readable(name: string, look: FileLook, signal: AbortSignal): Promise<FileLook> {
  if (look.kind !== "lines") {
    return look;
  }
  const late = AbortSignal.any([signal, AbortSignal.timeout(READABLE_MS)]);
  const colors = Promise.race([
    loadColors(),
    new Promise<void>((resolve) => {
      late.addEventListener("abort", () => resolve(), { once: true });
    }),
  ]);
  const [shown] = await Promise.all([layOut(name, look.text, late), colors]);
  return shown === undefined ? look : { ...look, shown };
}

async function packed(
  head: Pick<OpenedFile, "name" | "contentType" | "size">,
  whole: () => Promise<Uint8Array>,
): Promise<OpenedFile> {
  const format = PACKED.get(extensionOf(head.name));
  if (format === undefined) {
    return { ...head, kind: "other" };
  }
  if (head.size > MOST_PACKED) {
    return { ...head, kind: "other", why: "It’s too large to show here." };
  }
  const [bytes, office] = await Promise.all([
    whole(),
    import("./office.ts").catch((error: unknown) => ({ error })),
  ]);
  try {
    if ("error" in office) {
      throw office.error;
    }
    const { look, isCut } = await office.lookOfPacked(format, bytes);
    return { ...head, kind: "text", text: undefined, look, first: 1, isCut, isExcerpt: false };
  } catch (error) {
    reportError(error);
    return { ...head, kind: "other", why: "It couldn’t be read here." };
  }
}

let last: { id: string; file: OpenedFile } | undefined;
onForget(() => {
  last = undefined;
});

export const openedLast = (id: string): OpenedFile | undefined =>
  last?.id === id ? last.file : undefined;

export async function openFile(
  id: string,
  shared: string | undefined,
  signal: AbortSignal,
): Promise<OpenedFile> {
  const file = openedLast(id) ?? (await read(id, shared, signal));
  checkOwner();
  last = { id, file };
  return file;
}
