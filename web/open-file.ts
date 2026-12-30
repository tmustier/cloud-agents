import { checkOwner, fetchForOwner } from "./owner.ts";
import { isLivePage } from "../src/live-page.ts";
import { FILE_VIEW_TYPE, parseFileView } from "../src/work-views.ts";
import { fileUrl } from "./api.ts";
import { lookOf, textIn } from "./file-text.ts";
import type { FileLook } from "./file-text.ts";
import { onForget } from "./kept.ts";

// agent-default (not a user rule): 2026-12-30 — how much of a file is read to show it, in bytes; it is saved whole.
const MOST = 1_000_000;

/** A file as its screen shows it. */
export type OpenedFile = { name: string; contentType: string; size: number } & (
  | {
      kind: "text";
      text: string;
      look: FileLook;
      /** The number of its first line, from 1. */
      first: number;
      /** There is more of it than shows. */
      isCut: boolean;
      /** It is all that is kept, rather than what a download would bring. */
      isExcerpt: boolean;
    }
  | { kind: "picture" | "recording" | "sound" | "page" | "other" }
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

function drawnAs(contentType: string): Exclude<OpenedFile["kind"], "text"> | undefined {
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

async function read(id: string, shared: string | undefined): Promise<OpenedFile> {
  const url = fileUrl(id, shared);
  const part = await fetchForOwner(url, { headers: { range: `bytes=0-${MOST - 1}` } });
  // An empty file has no first byte to ask for.
  const response = part.status === 416 ? await fetchForOwner(url) : part;
  if (!response.ok) {
    throw new Error(
      response.status === 404 ? "This file isn’t here anymore." : "This file couldn’t be loaded.",
    );
  }
  const head = headOf(response);
  const kind = drawnAs(head.contentType);
  if (kind !== undefined) {
    await response.body?.cancel();
    return { ...head, kind };
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const size = Math.max(head.size, bytes.length);
  const isCut = size > bytes.length;
  const text = textIn(bytes, isCut);
  if (text === undefined) {
    return { ...head, size, kind: "other" };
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
        look: lookOf(view.path, "", view.text),
        first: view.from,
        isCut: view.text.split("\n").length < view.lines,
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
    look: lookOf(name, contentType, text),
    first: 1,
    isCut,
    isExcerpt: false,
  };
}

/** The file opened last: what an agent sent never changes, so coming back to it needs no reading. */
let last: { id: string; file: OpenedFile } | undefined;
onForget(() => {
  last = undefined;
});

export const openedLast = (id: string): OpenedFile | undefined =>
  last?.id === id ? last.file : undefined;

export async function openFile(id: string, shared: string | undefined): Promise<OpenedFile> {
  const file = openedLast(id) ?? (await read(id, shared));
  checkOwner();
  last = { id, file };
  return file;
}
