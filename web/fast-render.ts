import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import wasmUrl from "./fast-render/fast_render.wasm?url";

export const MD_BREAKS = 1 << 0;
export const MD_WRITING = 1 << 1;
export const MD_LINK_MENTIONS = 1 << 2;
export const MD_IMAGE_LINKS = 1 << 3;
export const MD_LOCAL_AS_SPAN = 1 << 4;
export const MD_LINK_AGENTS = 1 << 5;

type FastRenderExports = {
  memory: WebAssembly.Memory;
  alloc: (len: number) => number;
  dealloc: (ptr: number, len: number) => void;
  result_ptr: () => number;
  result_len: () => number;
  result_flags: () => number;
  set_agent_ids: (ptr: number, len: number) => void;
  set_origin: (ptr: number, len: number) => void;
  render_markdown: (ptr: number, len: number, opts: number, wrapRoot: number) => number;
  find_settled_split: (ptr: number, len: number) => number;
  render_diff: (ptr: number, len: number, canAsk: number, fromRow: number, toRow: number) => number;
};

function isFastRenderExports(
  value: WebAssembly.Exports,
): value is WebAssembly.Exports & FastRenderExports {
  return (
    typeof value["memory"] === "object" &&
    typeof value["render_markdown"] === "function" &&
    typeof value["render_diff"] === "function"
  );
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

let instance: FastRenderExports | undefined;
let loading: Promise<void> | undefined;
let lastAgents: ReadonlyArray<Pick<AgentRow, "id">> | undefined;
let lastOrigin: string | undefined;
const listeners = new Set<() => void>();

function notifyReady(): void {
  for (const listener of listeners) {
    listener();
  }
}

type NodeFs = { readFileSync: (path: URL) => Uint8Array };

function isNodeFs(value: unknown): value is NodeFs {
  return typeof value === "object" && value !== null && "readFileSync" in value;
}

type NodeGlobal = typeof globalThis & {
  process?: { getBuiltinModule?: (id: string) => NodeFs | undefined };
};

function hasNodeProcess(value: typeof globalThis): value is NodeGlobal {
  return "process" in value;
}

/** Synchronously initializes from local disk when running under Node/Vitest (SSR & tests). */
function tryInitSyncNode(): FastRenderExports | undefined {
  if (instance !== undefined) {
    return instance;
  }
  if (typeof window !== "undefined") {
    return undefined;
  }
  try {
    if (!hasNodeProcess(globalThis)) {
      return undefined;
    }
    const fs = globalThis.process?.getBuiltinModule?.("node:fs");
    if (!isNodeFs(fs)) {
      return undefined;
    }
    const bytes = fs.readFileSync(new URL("./fast-render/fast_render.wasm", import.meta.url));
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod, {});
    if (isFastRenderExports(inst.exports)) {
      instance = inst.exports;
      return instance;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** Preloads and compiles `fast_render.wasm` once in the browser. */
export function preloadFastRender(): Promise<void> {
  if (instance !== undefined) {
    return Promise.resolve();
  }
  if (tryInitSyncNode() !== undefined) {
    return Promise.resolve();
  }
  loading ??= fetch(wasmUrl)
    .then(async (response) => {
      if (!response.ok) {
        throw new Error(`fast_render.wasm HTTP ${response.status}`);
      }
      const isWasmMime =
        response.headers.get("content-type")?.includes("application/wasm") === true;
      const instantiated =
        isWasmMime && typeof WebAssembly.instantiateStreaming === "function"
          ? await WebAssembly.instantiateStreaming(response, {})
          : await WebAssembly.instantiate(await response.arrayBuffer(), {});
      if (!isFastRenderExports(instantiated.instance.exports)) {
        throw new Error("fast_render.wasm exports are incomplete");
      }
      instance = instantiated.instance.exports;
      notifyReady();
    })
    .catch(() => {
      loading = undefined;
    });
  return loading;
}

export function isFastRenderReady(): boolean {
  return instance !== undefined || tryInitSyncNode() !== undefined;
}

export function subscribeFastRender(listener: () => void): () => void {
  listeners.add(listener);
  if (instance === undefined) {
    void preloadFastRender();
  }
  return () => {
    listeners.delete(listener);
  };
}

function withUtf8<T>(
  wasm: FastRenderExports,
  text: string,
  fn: (ptr: number, len: number) => T,
): T {
  const bytes = encoder.encode(text);
  const len = bytes.length;
  if (len === 0) {
    return fn(0, 0);
  }
  const ptr = wasm.alloc(len);
  try {
    new Uint8Array(wasm.memory.buffer, ptr, len).set(bytes);
    return fn(ptr, len);
  } finally {
    wasm.dealloc(ptr, len);
  }
}

function readOutput(wasm: FastRenderExports): string {
  const len = wasm.result_len();
  if (len === 0) {
    return "";
  }
  const ptr = wasm.result_ptr();
  return decoder.decode(new Uint8Array(wasm.memory.buffer, ptr, len));
}

function syncContext(
  wasm: FastRenderExports,
  agents: ReadonlyArray<Pick<AgentRow, "id">> | undefined,
  origin: string | undefined,
): void {
  if (agents !== undefined && agents !== lastAgents) {
    lastAgents = agents;
    const joined = agents.map((agent) => agent.id).join("\n");
    withUtf8(wasm, joined, (ptr, len) => wasm.set_agent_ids(ptr, len));
  }
  const resolvedOrigin = origin ?? (typeof location === "object" ? location.origin : "");
  if (resolvedOrigin !== lastOrigin) {
    lastOrigin = resolvedOrigin;
    withUtf8(wasm, resolvedOrigin, (ptr, len) => wasm.set_origin(ptr, len));
  }
}

export type MarkdownMode = "chat" | "answer" | "file";

export type RenderedMarkdown = {
  html: string;
  hasChips: boolean;
};

export function renderMarkdownHtml(
  text: string,
  options: {
    breaks?: boolean;
    writing?: boolean;
    mode: MarkdownMode;
    agents?: ReadonlyArray<Pick<AgentRow, "id">>;
    origin?: string;
    wrapRoot?: boolean;
  },
): RenderedMarkdown | undefined {
  const wasm = instance ?? tryInitSyncNode();
  if (wasm === undefined) {
    void preloadFastRender();
    return undefined;
  }
  syncContext(wasm, options.agents, options.origin);
  let flags = MD_IMAGE_LINKS | MD_LINK_AGENTS;
  if (options.breaks === true) {
    flags |= MD_BREAKS;
  }
  if (options.writing === true) {
    flags |= MD_WRITING;
  }
  if (options.mode === "chat") {
    flags |= MD_LINK_MENTIONS;
  } else if (options.mode === "file") {
    flags |= MD_LOCAL_AS_SPAN;
  }
  const wrap = options.wrapRoot === false ? 0 : 1;
  withUtf8(wasm, text, (ptr, len) => wasm.render_markdown(ptr, len, flags, wrap));
  return {
    html: readOutput(wasm),
    hasChips: (wasm.result_flags() & 1) !== 0,
  };
}

/** Returns the UTF-16 string offset where settled blocks end for streaming incremental rendering. */
export function findSettledMarkdownSplit(text: string): number {
  const wasm = instance ?? tryInitSyncNode();
  if (wasm === undefined || text.length < 32) {
    return 0;
  }
  const utf8Bytes = encoder.encode(text);
  const len = utf8Bytes.length;
  const ptr = wasm.alloc(len);
  let byteSplit = 0;
  try {
    new Uint8Array(wasm.memory.buffer, ptr, len).set(utf8Bytes);
    byteSplit = wasm.find_settled_split(ptr, len);
  } finally {
    wasm.dealloc(ptr, len);
  }
  if (byteSplit === 0 || byteSplit >= len) {
    return 0;
  }
  return decoder.decode(utf8Bytes.subarray(0, byteSplit)).length;
}

export function renderDiffHtml(
  patch: string,
  options: { canAsk: boolean; fromRow?: number; toRow?: number },
): string | undefined {
  const wasm = instance ?? tryInitSyncNode();
  if (wasm === undefined) {
    void preloadFastRender();
    return undefined;
  }
  const from = options.fromRow ?? 0;
  const to = options.toRow ?? -1;
  withUtf8(wasm, patch, (ptr, len) => wasm.render_diff(ptr, len, options.canAsk ? 1 : 0, from, to));
  return readOutput(wasm);
}
