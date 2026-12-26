import { OpenInNewIcon } from "@earendil-works/elanor-icons-react/open-in-new";
import { RefreshIcon } from "@earendil-works/elanor-icons-react/refresh";
import { CopyButton } from "@earendil-works/elanor-react";
import { useCallback, useEffect, useState } from "react";
import { api, portalUrl } from "./api.ts";
import { back, useAction } from "./hooks.ts";
import { BackIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";

/** Lets the app do what it does in a tab, but not lead the page around it elsewhere. */
const MAY =
  "allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox";

/** A web app the agent runs, live. */
export function Portal({
  id,
  port,
  title,
}: {
  id: string;
  port: number;
  title: string | undefined;
}) {
  const { pending, problem, run } = useAction();
  const [opened, setOpened] = useState<{ url: string; address: string }>();
  const isOpen = title !== undefined;
  const open = useCallback(
    () => void run(async () => setOpened(await api.openPortal(id, port))),
    [run, id, port],
  );
  useEffect(() => {
    if (isOpen) {
      open();
    }
  }, [isOpen, open]);
  return (
    <section className="portal" aria-label="Portal">
      <header className="bar">
        <button
          type="button"
          className="icon"
          aria-label="Back to the chat"
          onClick={() => back(`/a/${id}`)}
        >
          <BackIcon />
        </button>
        <h1>{title ?? "Portal"}</h1>
        {isOpen && (
          <>
            <button
              type="button"
              className="icon"
              aria-label="Reload"
              title="Reload"
              disabled={pending}
              onClick={open}
            >
              <RefreshIcon />
            </button>
            {opened !== undefined && (
              <CopyButton value={opened.address} aria-label="Copy address" hierarchy="tertiary" />
            )}
            <a
              className="icon"
              href={portalUrl(id, port)}
              target="_blank"
              rel="noreferrer"
              aria-label="Open in a new tab"
              title="Open in a new tab"
            >
              <OpenInNewIcon />
            </a>
          </>
        )}
      </header>
      <Notice problem={problem} />
      {!isOpen && (
        <p className="quiet pad">This portal is closed. Ask the agent to open it again.</p>
      )}
      {isOpen && opened !== undefined && (
        <iframe
          key={opened.url}
          src={opened.url}
          title={title}
          sandbox={MAY}
          allow="clipboard-write; fullscreen"
        />
      )}
    </section>
  );
}
