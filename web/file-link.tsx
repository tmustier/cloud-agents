import type { ComponentProps } from "react";
import { extensionOf } from "./file-text.ts";
import { go } from "./hooks.ts";

/** Where a file of `agent`'s conversation shows. */
export const filePath = (agent: string, file: string): string => `/a/${agent}/file/${file}`;

/** Has the reader for a PDF on its way before the file is there. */
const prepare = (name: string | undefined) => {
  if (name !== undefined && extensionOf(name) === "pdf") {
    void import("./pdf-view.tsx");
    void import("./pdf-code.ts").then(({ startReader }) => startReader()).catch(() => {});
  }
};

/** Opens a file in the page; with its `name`, what reads it can load at once. */
export function FileLink({
  agent,
  file,
  name,
  ...props
}: Omit<ComponentProps<"a">, "href" | "onClick"> & { agent: string; file: string; name?: string }) {
  const href = filePath(agent, file);
  return (
    <a
      {...props}
      href={href}
      onPointerDown={() => prepare(name)}
      onClick={(event) => {
        if (!event.metaKey && !event.ctrlKey) {
          event.preventDefault();
          go(href);
        }
      }}
    />
  );
}
