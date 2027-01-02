import {
  isFastRenderExports,
  MD_BREAKS,
  MD_IMAGE_LINKS,
  MD_LOCAL_AS_SPAN,
  readOutput,
  withUtf8,
} from "../web/fast-render/exports.ts";
import type { FastRenderExports } from "../web/fast-render/exports.ts";
import module from "../web/fast-render/fast_render.wasm";

let renderer: FastRenderExports | undefined;

function load(): FastRenderExports {
  const { exports } = new WebAssembly.Instance(module, {});
  if (!isFastRenderExports(exports)) {
    throw new Error("fast_render.wasm exports are incomplete");
  }
  return exports;
}

/** An answer as the chat draws it, except that links to agents and files of the owner's are plain words. */
export function sharedMarkdown(text: string): string {
  renderer ??= load();
  const wasm = renderer;
  withUtf8(wasm, text, (ptr, len) =>
    wasm.render_markdown(ptr, len, MD_BREAKS | MD_IMAGE_LINKS | MD_LOCAL_AS_SPAN, 0),
  );
  return readOutput(wasm);
}
