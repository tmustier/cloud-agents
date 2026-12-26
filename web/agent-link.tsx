import type { ComponentProps } from "react";
import { go } from "./hooks.ts";

export function AgentLink({
  agent,
  className = "agent-link",
  ...props
}: Omit<ComponentProps<"a">, "href" | "onClick"> & { agent: string }) {
  return (
    <a
      {...props}
      href={`/a/${agent}`}
      className={className}
      onClick={(event) => {
        if (!event.metaKey && !event.ctrlKey) {
          event.preventDefault();
          go(`/a/${agent}`);
        }
      }}
    />
  );
}
