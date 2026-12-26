import type { ReactNode } from "react";
import { go } from "./hooks.ts";

export function AgentLink({ id, children }: { id: string; children?: ReactNode }) {
  return (
    <a
      href={`/a/${id}`}
      className="agent-link"
      onClick={(event) => {
        if (!event.metaKey && !event.ctrlKey) {
          event.preventDefault();
          go(`/a/${id}`);
        }
      }}
    >
      {children}
    </a>
  );
}
