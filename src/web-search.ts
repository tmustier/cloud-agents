import type { Provider } from "@earendil-works/pi-ai";
import { isJsonObject } from "./parse";

// agent-default (not a user rule): 2027-01-02 — use a fast model from the owner's enabled catalogue.
const engines = new Map([
  [
    "anthropic",
    [
      "claude-haiku-4-5-20251001",
      "claude-haiku-4-5",
      "claude-haiku-5-5",
      "claude-sonnet-4-6",
      "claude-sonnet-5-6",
      "claude-opus-5-5",
      "claude-opus-5-6",
    ],
  ],
  ["openai-codex", ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol"]],
  ["openai", ["gpt-5.4-mini", "gpt-6.3-astra"]],
]);

export function searchModel(provider: Provider) {
  const models = provider.getModels();
  return engines
    .get(provider.id)
    ?.map((id) => models.find((model) => model.id === id))
    .find((model) => model !== undefined);
}

export interface SearchQuery {
  query: string;
  provider?: string;
}
export function searchQuery(value: unknown): SearchQuery | undefined {
  if (!isJsonObject(value) || Object.keys(value).some((k) => k !== "query" && k !== "provider")) {
    return undefined;
  }
  const { query, provider } = value;
  if (
    typeof query !== "string" ||
    !query.trim() ||
    (provider !== undefined && (typeof provider !== "string" || !engines.has(provider)))
  ) {
    return undefined;
  }
  return { query: query.trim(), ...(provider && { provider }) };
}

export interface Source {
  url: string;
  title?: string;
  pageAge?: string;
  quotes?: Array<string>;
}

export function webSearch(provider: string) {
  const sources = new Map<string, Source>();
  function add(value: unknown) {
    if (!isJsonObject(value)) {
      return;
    }
    const { url, title, cited_text: quote } = value;
    if (typeof url !== "string" || !/^https?:\/\//i.test(url) || !URL.canParse(url)) {
      return;
    }
    const source: Source = sources.get(url) ?? { url };
    if (typeof title === "string" && title) {
      source.title = title;
    }
    if (typeof value.page_age === "string") {
      source.pageAge = value.page_age;
    }
    if (typeof quote === "string" && quote) {
      (source.quotes ??= []).push(quote);
    }
    sources.set(url, source);
  }
  function onProviderStreamEvent(event: unknown) {
    if (!isJsonObject(event)) {
      return;
    }
    const { type, content_block: block, delta, item, annotation } = event;
    if (
      type === "content_block_start" &&
      isJsonObject(block) &&
      block.type === "web_search_tool_result" &&
      Array.isArray(block.content)
    ) {
      for (const hit of block.content) {
        if (isJsonObject(hit) && hit.type === "web_search_result") {
          add(hit);
        }
      }
    } else if (
      type === "content_block_delta" &&
      isJsonObject(delta) &&
      delta.type === "citations_delta" &&
      isJsonObject(delta.citation) &&
      delta.citation.type === "web_search_result_location"
    ) {
      add(delta.citation);
    } else if (
      type === "response.output_item.done" &&
      isJsonObject(item) &&
      item.type === "web_search_call" &&
      item.status === "completed" &&
      isJsonObject(item.action) &&
      item.action.type === "search" &&
      Array.isArray(item.action.sources)
    ) {
      for (const source of item.action.sources) {
        if (isJsonObject(source) && source.type === "url") {
          add(source);
        }
      }
    } else if (
      type === "response.output_text.annotation.added" &&
      isJsonObject(annotation) &&
      annotation.type === "url_citation"
    ) {
      add(annotation);
    }
  }
  function onPayload(payload: unknown) {
    if (!payload || typeof payload !== "object") {
      throw new Error("Missing search request");
    }
    if (provider === "anthropic") {
      return {
        ...payload,
        // agent-default (not a user rule): 2027-01-02 — one search per query, as each can be billed separately.
        tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 1 }],
        tool_choice: { type: "tool", name: "web_search" },
      };
    }
    return {
      ...payload,
      tools: [{ type: "web_search", external_web_access: true }],
      include: ["reasoning.encrypted_content", "web_search_call.action.sources"],
    };
  }
  return { sources, options: { onPayload, onProviderStreamEvent } };
}
