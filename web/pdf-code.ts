import type {
  getDocument,
  PDFDocumentProxy,
  PDFDataRangeTransport,
  PDFPageProxy,
  PDFWorker,
  TextLayer,
} from "pdfjs-dist";
import { onForget } from "./kept.ts";
import { note } from "./note.ts";
import { PART } from "./file-parts.ts";
import type { FileParts } from "./file-parts.ts";

/** What is used of it. */
type Pdfjs = {
  GlobalWorkerOptions: { rendererSrc: string };
  getDocument: typeof getDocument;
  PDFDataRangeTransport: typeof PDFDataRangeTransport;
  // Its own types have no `port` but null.
  PDFWorker: new (from: { port: Worker }) => PDFWorker;
  TextLayer: typeof TextLayer;
};

export type Pdf = PDFDocumentProxy;
export type PdfPage = PDFPageProxy;

// agent-default (not a user rule): 2026-12-30 — how often the reader is asked for when it doesn't arrive.
const TRIES = 3;

type Reader = { pdfjs: Pdfjs; worker: PDFWorker };
let reader: Promise<Reader> | undefined;

/** Its worker, running. PDF.js by itself would go on without one when it doesn't arrive, and hold up the page. */
async function startWorker(): Promise<Worker> {
  for (let tries = 1; ; tries += 1) {
    const worker = new Worker(`${PDF_READER}pdf.worker.min.mjs`, { type: "module" });
    const isThere = await new Promise<boolean>((resolve) => {
      worker.addEventListener("message", () => resolve(true), { once: true });
      worker.addEventListener("error", () => resolve(false), { once: true });
    });
    if (isThere) {
      return worker;
    }
    worker.terminate();
    if (tries === TRIES) {
      throw new Error("The reader for PDFs didn’t start");
    }
  }
}

async function load(): Promise<Reader> {
  const [pdfjs, port] = await Promise.all([
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `vite.config.ts` puts this very package there.
    import(/* @vite-ignore */ `${PDF_READER}pdf.min.mjs`) as Promise<Pdfjs>,
    startWorker(),
  ]);
  // Draws the pages beside this one's own work, where the browser can.
  pdfjs.GlobalWorkerOptions.rendererSrc = `${PDF_READER}pdf.renderer.min.mjs`;
  return { pdfjs, worker: new pdfjs.PDFWorker({ port }) };
}

/** PDF.js and its worker, from their own folder on this server. */
export function startReader(): Promise<Reader> {
  reader ??= load().catch((error: unknown) => {
    reader = undefined;
    throw error;
  });
  return reader;
}

export type PageSize = { width: number; height: number };
/** A PDF, and the size of its first page. */
export type OpenPdf = { pdf: Pdf; first: PageSize };

/** The PDF opened last, for when someone comes back to it. */
let last: { url: string; opened: Promise<OpenPdf>; way: AbortController } | undefined;

function forget(): void {
  last?.way.abort();
  last = undefined;
}
onForget(forget);

/** Opens the PDF at `url`, of which `parts` has what came of it so far. */
export function openPdf(url: string, parts: FileParts): Promise<OpenPdf> {
  if (last?.url === url) {
    note("opened a pdf", { again: true });
    return last.opened;
  }
  forget();
  const way = new AbortController();
  const { signal } = way;
  const open = async (): Promise<OpenPdf> => {
    const { pdfjs, worker } = await startReader();
    signal.throwIfAborted();
    const range = new pdfjs.PDFDataRangeTransport(parts.size, null);
    range.requestDataRange = (begin, end) => {
      parts.read(begin, end, signal).then(
        (bytes) => range.onDataRange(begin, bytes),
        () => {},
      );
    };
    const opening = pdfjs.getDocument({
      range,
      worker,
      cMapUrl: PDF_READER,
      cMapPacked: true,
      standardFontDataUrl: PDF_READER,
      wasmUrl: PDF_READER,
      // The page's policy lets no WebAssembly run; the same decoders are there as scripts.
      useWasm: false,
      disableAutoFetch: true,
      disableStream: true,
      rangeChunkSize: PART,
    });
    signal.addEventListener("abort", () => void opening.destroy(), { once: true });
    const pdf = await opening.promise;
    const { width, height } = (await pdf.getPage(1)).getViewport({ scale: 1 });
    parts.readAhead(signal).catch(() => {});
    return { pdf, first: { width, height } };
  };
  const began = performance.now();
  const opened = open();
  opened.then(
    ({ pdf }) =>
      note("opened a pdf", {
        ms: Math.round(performance.now() - began),
        pages: pdf.numPages,
        bytes: parts.size,
        arrived: parts.arrived(),
      }),
    () => {},
  );
  last = { url, opened, way };
  opened.catch(() => {
    if (last?.way === way) {
      forget();
    }
  });
  return opened;
}

/** Why a PDF doesn't open, in words for its reader. */
export const whyNot = (error: unknown): string =>
  error instanceof Error && error.name === "PasswordException"
    ? "It needs a password, which you can type in another app."
    : "It couldn’t be read here.";

/** Lays the text of `page` over it, clear, so that it can be selected. */
export async function layText(page: PdfPage, container: HTMLElement): Promise<void> {
  const { pdfjs } = await startReader();
  await new pdfjs.TextLayer({
    textContentSource: await page.getTextContent(),
    container,
    viewport: page.getViewport({ scale: 1 }),
  }).render();
}

export type PdfLink = { url: string; left: number; top: number; width: number; height: number };

const isLink = (one: unknown): one is { url: string; rect: [number, number, number, number] } =>
  typeof one === "object" &&
  one !== null &&
  "url" in one &&
  typeof one.url === "string" &&
  /^(?:https?:|mailto:|tel:)/i.test(one.url) &&
  "rect" in one &&
  Array.isArray(one.rect);

/** The links of `page` to elsewhere, each in parts of its width and height. */
export async function linksOf(page: PdfPage): Promise<Array<PdfLink>> {
  const viewport = page.getViewport({ scale: 1 });
  const annotations: Array<unknown> = await page.getAnnotations();
  return annotations.flatMap((one) => {
    if (!isLink(one)) {
      return [];
    }
    const [x1, y1, x2, y2] = one.rect;
    const [left = 0, top = 0] = viewport.convertToViewportPoint(x1, y1).map(Number);
    const [right = 0, bottom = 0] = viewport.convertToViewportPoint(x2, y2).map(Number);
    return [
      {
        url: one.url,
        left: Math.min(left, right) / viewport.width,
        top: Math.min(top, bottom) / viewport.height,
        width: Math.abs(right - left) / viewport.width,
        height: Math.abs(bottom - top) / viewport.height,
      },
    ];
  });
}
