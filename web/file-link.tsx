import type { ComponentProps } from "react";
import { go } from "./hooks.ts";

/** Where a file of `agent`'s conversation shows. */
export const filePath = (agent: string, file: string): string => `/a/${agent}/file/${file}`;

/** Opens a file in the page. */
export function FileLink({
  agent,
  file,
  ...props
}: Omit<ComponentProps<"a">, "href" | "onClick"> & { agent: string; file: string }) {
  const href = filePath(agent, file);
  return (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        if (!event.metaKey && !event.ctrlKey) {
          event.preventDefault();
          go(href);
        }
      }}
    />
  );
}
