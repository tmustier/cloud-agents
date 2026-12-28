import type { ComponentProps } from "react";
import { go } from "./hooks.ts";
import { warmStream } from "./kept.ts";

export function AgentLink({
  agent,
  entry,
  className = "agent-link",
  ...props
}: Omit<ComponentProps<"a">, "href" | "onClick"> & { agent: string; entry?: number }) {
  const href = `/a/${agent}${entry === undefined ? "" : `#m${entry}`}`;
  return (
    <a
      {...props}
      href={href}
      className={className}
      onPointerDown={() => warmStream(agent)}
      onPointerEnter={() => warmStream(agent)}
      onClick={(event) => {
        if (!event.metaKey && !event.ctrlKey) {
          event.preventDefault();
          go(href);
        }
      }}
    />
  );
}
