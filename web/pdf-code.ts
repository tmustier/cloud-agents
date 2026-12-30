import type {
  getDocument,
  GlobalWorkerOptions,
  PDFDocumentProxy,
  PDFPageProxy,
  TextLayer,
} from "pdfjs-dist";

/** What is used of it. */
type Pdfjs = {
  getDocument: typeof getDocument;
  GlobalWorkerOptions: typeof GlobalWorkerOptions;
  TextLayer: typeof TextLayer;
};

export type Pdf = PDFDocumentProxy;
export type PdfPage = PDFPageProxy;

// agent-default (not a user rule): 2026-12-30 — how much of a long PDF is asked for at a time, in bytes.
const PART = 524_288;

let library: Pdfjs | undefined;

/** PDF.js, from its own folder on this server. */
async function start(): Promise<Pdfjs> {
  if (library === undefined) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `vite.config.ts` puts this very package there.
    library = (await import(/* @vite-ignore */ `${PDF_READER}pdf.min.mjs`)) as Pdfjs;
    library.GlobalWorkerOptions.workerSrc = `${PDF_READER}pdf.worker.min.mjs`;
  }
  return library;
}

/** Opens the PDF at `url` until `signal` ends it. */
export async function openPdf(url: string, signal: AbortSignal): Promise<Pdf> {
  const pdfjs = await start();
  signal.throwIfAborted();
  const opening = pdfjs.getDocument({
    url: new URL(url, location.origin).href,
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
  return opening.promise;
}

/** Why a PDF doesn't open, in words for its reader. */
export const whyNot = (error: unknown): string =>
  error instanceof Error && error.name === "PasswordException"
    ? "It needs a password, which you can type in another app."
    : "It couldn’t be read here.";

/** Lays the text of `page` over it, clear, so that it can be selected. */
export async function layText(page: PdfPage, container: HTMLElement): Promise<void> {
  const pdfjs = await start();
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
