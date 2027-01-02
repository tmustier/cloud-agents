import { announce } from "@earendil-works/elanor-react";
import { Markdown as FallbackMarkdown } from "@earendil-works/elanor-markdown/react";
import type { MarkdownComponents } from "@earendil-works/elanor-markdown/react";
import {
  memo,
  use,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import type { MouseEvent, PointerEvent, RefObject } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import {
  AgentIdsContext,
  AgentsContext,
  agentsById,
  answerComponents,
  chatComponents,
} from "./agent-mentions.tsx";
import { isFastRenderReady, renderMarkdownHtml, subscribeFastRender } from "./fast-render.ts";
import type { MarkdownMode } from "./fast-render.ts";
import { go } from "./hooks.ts";
import { warmStream } from "./kept.ts";

function isElement(target: EventTarget | null): target is Element {
  return target !== null && "closest" in target && typeof target.closest === "function";
}

function asElement(target: EventTarget | null): Element | undefined {
  return isElement(target) ? target : undefined;
}

const ROOT_CLASS = "markdown-module_root__NUlU6 prose-module_root__6zj86";
const EMPTY_AGENTS: ReadonlyArray<Pick<AgentRow, "id">> = [];

/** Splits streaming Markdown into independent top-level blocks at blank lines outside code/math fences. */
function splitStreamingBlocks(text: string): Array<string> {
  const blocks: Array<string> = [];
  const len = text.length;
  let blockStart = 0;
  let i = 0;
  let fenceChar = "";
  let fenceLen = 0;
  let inMath = false;

  while (i < len) {
    const lineStart = i;
    while (i < len && text.charCodeAt(i) !== 10) {
      i += 1;
    }
    const lineEnd = i;
    if (i < len && text.charCodeAt(i) === 10) {
      i += 1;
    }
    const raw =
      lineEnd > lineStart && text.charCodeAt(lineEnd - 1) === 13
        ? text.slice(lineStart, lineEnd - 1)
        : text.slice(lineStart, lineEnd);
    const trimmed = raw.trimStart();
    const indent = raw.length - trimmed.length;

    if (fenceChar !== "") {
      if (indent <= 3) {
        let count = 0;
        while (count < trimmed.length && trimmed[count] === fenceChar) {
          count += 1;
        }
        if (count >= fenceLen && trimmed.slice(count).trim() === "") {
          fenceChar = "";
          fenceLen = 0;
        }
      }
      continue;
    }

    if (inMath) {
      if (trimmed.endsWith("$$") || trimmed.endsWith(String.raw`\]`)) {
        inMath = false;
      }
      continue;
    }

    if (indent <= 3) {
      const first = trimmed[0];
      if (first === "`" || first === "~") {
        let count = 0;
        while (count < trimmed.length && trimmed[count] === first) {
          count += 1;
        }
        if (count >= 3 && (first !== "`" || !trimmed.slice(count).includes("`"))) {
          fenceChar = first;
          fenceLen = count;
          continue;
        }
      }
      if (
        (trimmed.startsWith("$$") && !(trimmed.length > 2 && trimmed.endsWith("$$"))) ||
        (trimmed.startsWith(String.raw`\[`) && !trimmed.endsWith(String.raw`\]`))
      ) {
        inMath = true;
        continue;
      }
    }

    if (trimmed === "" && lineStart > blockStart) {
      const chunk = text.slice(blockStart, lineStart);
      if (chunk.trim() !== "") {
        blocks.push(chunk);
      }
      blockStart = i;
    }
  }

  if (blockStart < len) {
    const tail = text.slice(blockStart);
    if (tail.trim() !== "") {
      blocks.push(tail);
    }
  }
  return blocks;
}

/** Only mounts when rendered HTML contains `.agent-chip` anchors, keeping 99% of messages off `AgentsContext`. */
function AgentChipSync({ container }: { container: RefObject<HTMLDivElement | null> }) {
  const agents = use(AgentsContext);
  useLayoutEffect(() => {
    const root = container.current;
    if (root === null) {
      return;
    }
    const byId = agentsById(agents);
    for (const anchor of root.querySelectorAll<HTMLAnchorElement>("a[data-agent-chip]")) {
      const id = anchor.dataset["agentChip"];
      if (id === undefined) {
        continue;
      }
      const agent = byId.get(id);
      const nextName = agent?.name ?? id.slice(0, 8);
      if (anchor.textContent !== nextName) {
        anchor.textContent = nextName;
      }
      if (agent?.status !== undefined) {
        if (anchor.dataset["status"] !== agent.status) {
          anchor.dataset["status"] = agent.status;
        }
      } else if ("status" in anchor.dataset) {
        delete anchor.dataset["status"];
      }
    }
  }, [agents, container]);
  return null;
}

/** Morphs `target`'s children in-place to match `source`, preserving elements so streaming text updates only mutate `Text.data`. */
function morphChildren(target: ParentNode, source: ParentNode): void {
  const targetKids = target.childNodes;
  const sourceKids = source.childNodes;
  let index = 0;
  while (index < sourceKids.length) {
    const next = sourceKids[index];
    const current = targetKids[index];
    if (next === undefined) {
      break;
    }
    if (current === undefined) {
      target.append(next.cloneNode(true));
      index += 1;
      continue;
    }
    if (current.nodeType === next.nodeType && current.nodeName === next.nodeName) {
      if (current.nodeType === Node.TEXT_NODE) {
        if (current.nodeValue !== next.nodeValue) {
          current.nodeValue = next.nodeValue;
        }
      } else if (isElement(current) && isElement(next)) {
        const showsCopyResult =
          current.matches(COPY_BUTTON) && current.getAttribute("data-copy-state") !== "idle";
        for (const attr of Array.from(current.attributes)) {
          if (!next.hasAttribute(attr.name)) {
            current.removeAttribute(attr.name);
          }
        }
        for (const attr of Array.from(next.attributes)) {
          const isCopyResult =
            showsCopyResult && (attr.name === "data-copy-state" || attr.name === "title");
          if (!isCopyResult && current.getAttribute(attr.name) !== attr.value) {
            current.setAttribute(attr.name, attr.value);
          }
        }
        morphChildren(current, next);
      }
    } else {
      target.replaceChild(next.cloneNode(true), current);
    }
    index += 1;
  }
  while (target.childNodes.length > sourceKids.length) {
    const last = target.lastChild;
    if (last === null) {
      break;
    }
    last.remove();
  }
}

/** Active streaming tail block: morphs DOM in place so appended tokens mutate Text nodes without style invalidation. */
const TailBlock = memo(function TailBlock({
  text,
  breaks,
  mode,
  agentIds,
}: {
  text: string;
  breaks: boolean;
  mode: MarkdownMode;
  agentIds: ReadonlyArray<Pick<AgentRow, "id">>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const rendered = useMemo(
    () =>
      renderMarkdownHtml(text, {
        breaks,
        writing: true,
        mode,
        agents: agentIds,
        wrapRoot: false,
      }),
    [text, breaks, mode, agentIds],
  );
  const html = rendered?.html ?? "";
  useLayoutEffect(() => {
    const host = ref.current;
    if (host === null) {
      return;
    }
    const tpl = document.createElement("template");
    tpl.innerHTML = html;
    morphChildren(host, tpl.content);
  }, [html]);
  return (
    <>
      <div ref={ref} style={{ display: "contents" }} />
      {rendered?.hasChips === true && <AgentChipSync container={ref} />}
    </>
  );
});

/** Independent settled streaming block: renders once via Wasm and never touches DOM on later chunks. */
const SettledBlock = memo(function SettledBlock({
  text,
  breaks,
  mode,
  agentIds,
}: {
  text: string;
  breaks: boolean;
  mode: MarkdownMode;
  agentIds: ReadonlyArray<Pick<AgentRow, "id">>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const rendered = useMemo(
    () =>
      renderMarkdownHtml(text, {
        breaks,
        writing: false,
        mode,
        agents: agentIds,
        wrapRoot: false,
      }),
    [text, breaks, mode, agentIds],
  );
  return (
    <>
      <div
        ref={ref}
        style={{ display: "contents" }}
        dangerouslySetInnerHTML={{ __html: rendered?.html ?? "" }}
      />
      {rendered?.hasChips === true && <AgentChipSync container={ref} />}
    </>
  );
});

const COPY_BUTTON = 'button[data-elanor="copy-button"]';
const COPIED_MS = 2000;
const copyResets = new WeakMap<HTMLButtonElement, number>();

function showCopyState(button: HTMLButtonElement, state: "idle" | "copied" | "error"): void {
  clearTimeout(copyResets.get(button));
  copyResets.delete(button);
  const { elanorCopiedLabel, elanorErrorLabel } = button.dataset;
  const feedback =
    state === "copied" ? elanorCopiedLabel : state === "error" ? elanorErrorLabel : undefined;
  button.dataset["copyState"] = state;
  button.title = feedback ?? button.ariaLabel ?? "";
  if (feedback !== undefined) {
    announce(feedback, button);
  }
  if (state === "copied") {
    copyResets.set(
      button,
      window.setTimeout(() => showCopyState(button, "idle"), COPIED_MS),
    );
  }
}

async function handleCopy(button: HTMLButtonElement): Promise<void> {
  const value = button.dataset["elanorCopyValue"];
  if (value === undefined) {
    return;
  }
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    showCopyState(button, "error");
    return;
  }
  showCopyState(button, "copied");
}

/**
 * Rust/Wasm-compiled Markdown renderer emitting Elanor-classed HTML directly.
 * Avoids allocating hundreds of React fibers per message and caches settled blocks during streaming.
 */
export const FastMarkdown = memo(function FastMarkdown({
  text,
  breaks = false,
  writing = false,
  mode,
  fallbackComponents,
}: {
  text: string;
  breaks?: boolean;
  writing?: boolean;
  mode: MarkdownMode;
  fallbackComponents?: Partial<MarkdownComponents> | undefined;
}) {
  const ready = useSyncExternalStore(subscribeFastRender, isFastRenderReady, isFastRenderReady);
  const agentIds = use(AgentIdsContext) ?? EMPTY_AGENTS;
  const containerRef = useRef<HTMLDivElement>(null);

  const onClick = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const target = asElement(event.target);
    if (target === undefined) {
      return;
    }
    const copyBtn = target.closest<HTMLButtonElement>(COPY_BUTTON);
    if (copyBtn !== null) {
      event.preventDefault();
      void handleCopy(copyBtn);
      return;
    }
    const chip = target.closest<HTMLAnchorElement>("a[data-agent-chip]");
    if (
      chip !== null &&
      event.button === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey
    ) {
      const href = chip.getAttribute("href");
      if (href !== null) {
        event.preventDefault();
        go(href);
      }
    }
  }, []);

  const onWarm = useCallback((event: PointerEvent<HTMLDivElement> | MouseEvent<HTMLDivElement>) => {
    const target = asElement(event.target);
    if (target === undefined) {
      return;
    }
    const chip = target.closest<HTMLAnchorElement>("a[data-agent-chip]");
    const id = chip?.dataset["agentChip"];
    if (id !== undefined) {
      warmStream(id);
    }
  }, []);

  // During streaming without reference link definitions, split into memoized per-block chunks so
  // settled blocks never re-parse or replace their DOM on subsequent frames.
  const blocks = useMemo(
    () => (ready && writing && !text.includes("]:") ? splitStreamingBlocks(text) : undefined),
    [ready, writing, text],
  );

  const whole = useMemo(
    () =>
      ready && blocks === undefined
        ? renderMarkdownHtml(text, {
            breaks,
            writing,
            mode,
            agents: agentIds,
            wrapRoot: false,
          })
        : undefined,
    [ready, blocks, text, breaks, writing, mode, agentIds],
  );

  if (!ready || (blocks === undefined && whole === undefined)) {
    const components = fallbackComponents ?? (mode === "chat" ? chatComponents : answerComponents);
    return (
      <FallbackMarkdown breaks={breaks} text={text} writing={writing} components={components} />
    );
  }

  if (blocks !== undefined) {
    const last = blocks.length - 1;
    return (
      <div
        ref={containerRef}
        className={ROOT_CLASS}
        data-text-context="prose"
        onClick={onClick}
        onPointerDown={onWarm}
        onMouseOver={onWarm}
      >
        {blocks.map((block, index) =>
          index === last ? (
            <TailBlock
              key={`tail-${index}`}
              text={block}
              breaks={breaks}
              mode={mode}
              agentIds={agentIds}
            />
          ) : (
            <SettledBlock
              key={index}
              text={block}
              breaks={breaks}
              mode={mode}
              agentIds={agentIds}
            />
          ),
        )}
      </div>
    );
  }

  return (
    <>
      <div
        ref={containerRef}
        className={ROOT_CLASS}
        data-text-context="prose"
        onClick={onClick}
        onPointerDown={onWarm}
        onMouseOver={onWarm}
        dangerouslySetInnerHTML={{ __html: whole?.html ?? "" }}
      />
      {whole?.hasChips === true && <AgentChipSync container={containerRef} />}
    </>
  );
});
