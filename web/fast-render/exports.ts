/** What `fast_render.wasm` exports, for the page and for the Worker, which load it in their own ways. */
export const MD_BREAKS = 1 << 0;
export const MD_WRITING = 1 << 1;
export const MD_LINK_MENTIONS = 1 << 2;
export const MD_IMAGE_LINKS = 1 << 3;
export const MD_LOCAL_AS_SPAN = 1 << 4;
export const MD_LINK_AGENTS = 1 << 5;

export type FastRenderExports = {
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

export function isFastRenderExports(
  value: WebAssembly.Exports,
): value is WebAssembly.Exports & FastRenderExports {
  return (
    typeof value["memory"] === "object" &&
    typeof value["render_markdown"] === "function" &&
    typeof value["render_diff"] === "function"
  );
}

export const encoder = new TextEncoder();
export const decoder = new TextDecoder();

export function withUtf8<T>(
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

export function readOutput(wasm: FastRenderExports): string {
  const len = wasm.result_len();
  if (len === 0) {
    return "";
  }
  const ptr = wasm.result_ptr();
  return decoder.decode(new Uint8Array(wasm.memory.buffer, ptr, len));
}
