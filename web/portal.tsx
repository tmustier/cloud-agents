import { OpenInNewIcon } from "@earendil-works/elanor-icons-react/open-in-new";
import { RefreshIcon } from "@earendil-works/elanor-icons-react/refresh";
import { CopyButton } from "@earendil-works/elanor-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { PanelHead } from "./panel.tsx";
import { api, portalUrl } from "./api.ts";
import { useAction } from "./hooks.ts";
import { Notice } from "./notice.tsx";

/** Lets the app do what it does in a tab, but not lead the page around it elsewhere. */
const MAY =
  "allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox";

/** A web app the agent runs, live. */
export function Portal({
  id,
  port,
  title,
  shared,
}: {
  id: string;
  port: number;
  title: string | undefined;
  shared: boolean;
}) {
  const { pending, problem, run } = useAction();
  const [opened, setOpened] = useState<{ url: string; address: string }>();
  const isOpen = title !== undefined;
  const generation = useRef(0);
  if (!isOpen && opened !== undefined) {
    setOpened(undefined);
  }
  const open = useCallback(() => {
    const attempt = ++generation.current;
    void run(async () => {
      try {
        const next = await api.openPortal(id, port);
        if (generation.current === attempt) {
          setOpened(next);
        }
      } catch (error) {
        if (generation.current === attempt) {
          setOpened(undefined);
        }
        throw error;
      }
    });
  }, [run, id, port]);
  useEffect(() => {
    if (isOpen) {
      open();
    } else {
      generation.current += 1;
    }
    return () => {
      generation.current += 1;
    };
  }, [isOpen, open]);
  return (
    <section className="portal" aria-label="Portal">
      <PanelHead title={title ?? "Portal"}>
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
      </PanelHead>
      <Notice problem={problem} />
      {pending && opened === undefined && (
        <p className="quiet pad" role="status">
          Opening…
        </p>
      )}
      {!isOpen && (
        <p className="quiet pad">
          {shared
            ? "Only the owner can open this portal."
            : "No portal is open at this address. Check the link or ask the agent to open it."}
        </p>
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
