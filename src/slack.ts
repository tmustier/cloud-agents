import { head } from "./clip.ts";
import type { AskingCall } from "./approvals";
import { saidOf } from "./answered.ts";
import { askLines } from "./ask-view.ts";
import type { Ask, AskAnswer } from "./asks.ts";
import type { AskView } from "./ask-view.ts";
import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse";

const SLACK_MAX_DRIFT_SECONDS = 300;
export const SLACK_MAX_CHUNK_CHARS = 3800;

export type SlackEvent =
  | { readonly kind: "challenge"; readonly challenge: string }
  | {
      readonly kind: "message";
      readonly isDm: boolean;
      readonly hasFiles: boolean;
      readonly eventId: string;
      readonly channel: string;
      readonly threadTs: string;
      readonly messageTs: string;
      readonly user: string;
      readonly text: string;
    }
  | { readonly kind: "ignore" };

export type SlackCommand =
  | { readonly kind: "unknown" }
  | { readonly kind: "fleet" }
  | { readonly kind: "approvals" }
  | { readonly kind: "status" }
  | { readonly kind: "stop"; readonly tree: boolean }
  | { readonly kind: "message"; readonly text: string; readonly steer: boolean };

export type SlackApprovalAction = {
  userId: string;
  action: "allow" | "refuse";
  key: string;
  of?: AskingCall;
  responseUrl?: string;
  channel?: string;
  messageTs?: string;
};

export type SlackBlock = JsonObject;

export type SlackPostResult = {
  ok: boolean;
  channel?: string;
  ts?: string;
  error?: string;
};

type SlackPostBody = {
  channel: string;
  text: string;
  thread_ts?: string;
  blocks?: Array<SlackBlock>;
};

type SlackInteractionReplyBody = {
  replace_original: boolean;
  text: string;
  blocks?: Array<SlackBlock>;
};

export async function verifySlackSignature(input: {
  signingSecret: string;
  timestamp: string | null;
  signature: string | null;
  rawBody: string;
  nowSeconds?: number;
}): Promise<boolean> {
  if (!input.signingSecret || !input.timestamp || !input.signature) {
    return false;
  }
  const ts = Number(input.timestamp);
  if (!Number.isFinite(ts)) {
    return false;
  }
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > SLACK_MAX_DRIFT_SECONDS) {
    return false;
  }
  const expected = await signSlackRequest(input.signingSecret, input.timestamp, input.rawBody);
  return timingSafeEqualStrings(expected, input.signature);
}

export async function signSlackRequest(
  signingSecret: string,
  timestamp: string,
  rawBody: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(signingSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBytes = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`v0:${timestamp}:${rawBody}`)),
  );
  const hex = [...sigBytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `v0=${hex}`;
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const bytesA = new TextEncoder().encode(a);
  const bytesB = new TextEncoder().encode(b);
  if (bytesA.byteLength !== bytesB.byteLength) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < bytesA.byteLength; i++) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
}

export function stripBotMention(text: string): string {
  return text.replace(/^\s*<@[A-Z0-9]+>\s*/i, "").trim();
}

export function parseSlackEventPayload(payload: unknown): SlackEvent {
  if (!isJsonObject(payload)) {
    return { kind: "ignore" };
  }
  if (payload["type"] === "url_verification" && typeof payload["challenge"] === "string") {
    return { kind: "challenge", challenge: payload["challenge"] };
  }
  if (payload["type"] !== "event_callback" || !isJsonObject(payload["event"])) {
    return { kind: "ignore" };
  }
  const event = payload["event"];
  const eventType = event["type"];
  const isDm = eventType === "message" && event["channel_type"] === "im";
  const isMention = eventType === "app_mention";
  if (!isDm && !isMention) {
    return { kind: "ignore" };
  }
  if (
    event["bot_id"] !== undefined ||
    (event["subtype"] !== undefined && event["subtype"] !== "file_share")
  ) {
    return { kind: "ignore" };
  }
  const channel = event["channel"];
  const messageTs = event["ts"];
  const user = event["user"];
  const hasFiles =
    event["subtype"] === "file_share" ||
    (Array.isArray(event["files"]) && event["files"].length > 0);
  const rawText = event["text"] ?? (hasFiles ? "" : undefined);
  if (
    typeof channel !== "string" ||
    typeof messageTs !== "string" ||
    typeof user !== "string" ||
    typeof rawText !== "string"
  ) {
    return { kind: "ignore" };
  }
  const text = isMention ? stripBotMention(rawText) : rawText.trim();
  if (text === "" && !hasFiles) {
    return { kind: "ignore" };
  }
  const threadTs =
    typeof event["thread_ts"] === "string" && event["thread_ts"] !== ""
      ? event["thread_ts"]
      : messageTs;
  const eventId =
    typeof payload["event_id"] === "string" && payload["event_id"] !== ""
      ? payload["event_id"]
      : messageTs;
  return { kind: "message", isDm, hasFiles, eventId, channel, threadTs, messageTs, user, text };
}

export function parseSlackCommand(text: string): SlackCommand {
  const trimmed = text.trim();
  if (trimmed === "!ls" || trimmed === "!fleet") {
    return { kind: "fleet" };
  }
  if (trimmed === "!approvals") {
    return { kind: "approvals" };
  }
  if (trimmed === "!status") {
    return { kind: "status" };
  }
  if (trimmed === "!stop") {
    return { kind: "stop", tree: false };
  }
  if (trimmed === "!stop --tree") {
    return { kind: "stop", tree: true };
  }
  const queueMatch = /^(?:!queue|queue:)\s+([\s\S]+)$/i.exec(trimmed);
  if (queueMatch?.[1]) {
    return { kind: "message", text: queueMatch[1].trim(), steer: false };
  }
  const steerMatch = /^(?:!steer|steer:)\s+([\s\S]+)$/i.exec(trimmed);
  if (steerMatch?.[1]) {
    return { kind: "message", text: steerMatch[1].trim(), steer: true };
  }
  if (/^!\w/.test(trimmed)) {
    return { kind: "unknown" };
  }
  return { kind: "message", text: trimmed, steer: true };
}

export function parseSlackInteractionPayload(rawFormBody: string): SlackApprovalAction | undefined {
  const params = new URLSearchParams(rawFormBody);
  const rawPayload = params.get("payload");
  if (!rawPayload) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawPayload);
  } catch {
    return undefined;
  }
  if (!isJsonObject(parsed) || parsed["type"] !== "block_actions") {
    return undefined;
  }
  const userObj = parsed["user"];
  const userId =
    isJsonObject(userObj) && typeof userObj["id"] === "string" ? userObj["id"] : undefined;
  const actions = Array.isArray(parsed["actions"]) ? parsed["actions"] : [];
  const firstAction = actions[0];
  if (userId === undefined || !isJsonObject(firstAction)) {
    return undefined;
  }
  const actionId = firstAction["action_id"];
  const value = firstAction["value"];
  if (
    (actionId !== "approval_allow" && actionId !== "approval_refuse") ||
    typeof value !== "string" ||
    value === ""
  ) {
    return undefined;
  }
  const channelObj = parsed["channel"];
  const messageObj = parsed["message"];
  const result: SlackApprovalAction = {
    userId,
    action: actionId === "approval_allow" ? "allow" : "refuse",
    key: value,
  };
  const [key, agentId, taskId] = value.split("/");
  if (key && agentId && taskId) {
    result.key = key;
    result.of = { agentId, taskId };
  }
  if (typeof parsed["response_url"] === "string" && parsed["response_url"] !== "") {
    result.responseUrl = parsed["response_url"];
  }
  if (isJsonObject(channelObj) && typeof channelObj["id"] === "string") {
    result.channel = channelObj["id"];
  }
  if (isJsonObject(messageObj) && typeof messageObj["ts"] === "string") {
    result.messageTs = messageObj["ts"];
  }
  return result;
}

export function slackEscape(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function buildAlertBlocks(input: {
  agentName: string;
  text: string;
  url?: string;
  asks?: { agentId: string; open: ReadonlyArray<Ask> };
}): Array<SlackBlock> {
  const { agentId = "", open = [] } = input.asks ?? {};
  return [
    { type: "markdown", text: input.text },
    ...open.flatMap(({ id, options, pick, multiple, picks = [] }, at): Array<SlackBlock> =>
      options.length === 0
        ? []
        : multiple === true
          ? [
              {
                type: "actions",
                block_id: `ask_${id}`,
                elements: [
                  {
                    type: "checkboxes",
                    action_id: CHOICES,
                    options: options.map(({ label }) => checkbox(label)),
                    ...(picks.length > 0 && { initial_options: picks.map(checkbox) }),
                  },
                  {
                    type: "button",
                    text: {
                      type: "plain_text",
                      text: open.length > 1 ? `${at + 1}. Send` : "Send",
                    },
                    style: "primary",
                    action_id: `${ANSWER}several`,
                    value: `${agentId}/${id}`,
                  },
                ],
              },
            ]
          : [
              {
                type: "actions",
                block_id: `ask_${id}`,
                elements: options.map(({ label }, index) => ({
                  type: "button",
                  text: {
                    type: "plain_text",
                    text: open.length > 1 ? `${at + 1}. ${label}` : label,
                  },
                  ...(label === pick && { style: "primary" }),
                  action_id: `${ANSWER}${index}`,
                  value: `${agentId}/${id}/${label}`,
                })),
              },
            ],
    ),
    {
      type: "context",
      elements: [
        {
          type: "plain_text",
          text: open.some(({ secret }) => secret !== undefined)
            ? `${input.agentName} · open it to add the secret, as a reply here would show it to the agent`
            : open.some(({ connect }) => connect !== undefined)
              ? `${input.agentName} · open it to sign in`
              : `${input.agentName} · reply in this message's thread to answer it`,
        },
        ...(input.url === undefined ? [] : [{ type: "mrkdwn", text: `<${input.url}|Open it>` }]),
      ],
    },
  ];
}

const ANSWER = "ask_answer_";
const CHOICES = "ask_choices";

const checkbox = (label: string) => ({ text: { type: "plain_text", text: label }, value: label });

function ticked(payload: JsonObject, id: string): string | undefined {
  let found: unknown = payload["state"];
  for (const key of ["values", `ask_${id}`, CHOICES, "selected_options"]) {
    found = isJsonObject(found) ? found[key] : undefined;
  }
  const labels = (Array.isArray(found) ? found : []).flatMap((one: unknown) =>
    isJsonObject(one) && typeof one["value"] === "string" ? [one["value"]] : [],
  );
  return labels.length === 0 ? undefined : saidOf(labels);
}

export type SlackAnswer = {
  userId: string;
  agentId: string;
  answer: AskAnswer;
  responseUrl?: string;
};

export function parseSlackAnswer(rawBody: string): SlackAnswer | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new URLSearchParams(rawBody).get("payload") ?? "");
  } catch {
    return undefined;
  }
  const payload = isJsonObject(parsed) ? parsed : {};
  const user = isJsonObject(payload["user"]) ? payload["user"] : {};
  const [action] = Array.isArray(payload["actions"]) ? payload["actions"] : [];
  if (
    payload["type"] !== "block_actions" ||
    !isJsonObject(action) ||
    typeof user["id"] !== "string" ||
    typeof action["action_id"] !== "string" ||
    !action["action_id"].startsWith(ANSWER) ||
    typeof action["value"] !== "string"
  ) {
    return undefined;
  }
  const [agentId, id, ...label] = action["value"].split("/");
  const text =
    action["action_id"] === `${ANSWER}several` ? ticked(payload, id ?? "") : label.join("/");
  if (!agentId || !id || !text) {
    return undefined;
  }
  return {
    userId: user["id"],
    agentId,
    answer: { id, text },
    ...(typeof payload["response_url"] === "string" && { responseUrl: payload["response_url"] }),
  };
}

export type SlackWriter = { name: string; url?: string };

type SlackApproval = {
  agentName: string;
  view: AskView;
  writers?: ReadonlyArray<SlackWriter>;
};

export function buildApprovalBlocks(
  input: SlackApproval & {
    agentId: string;
    taskId: string;
    key: string;
    url?: string | undefined;
  },
): Array<SlackBlock> {
  const value = `${input.key}/${input.agentId}/${input.taskId}`;
  const short = input.key.slice(0, 8);
  return [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: approvalText(input),
      },
    },
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `Agent \`${input.agentId}\` · Key \`${short}\`${input.url ? ` · <${input.url}|Open it>` : ""}`,
        },
      ],
    },
    {
      type: "actions",
      block_id: `approval_${short}`,
      elements: [
        {
          type: "button",
          text: { type: "plain_text", text: "Approve" },
          style: "primary",
          action_id: "approval_allow",
          value,
        },
        {
          type: "button",
          text: { type: "plain_text", text: "Decline" },
          style: "danger",
          action_id: "approval_refuse",
          value,
        },
      ],
    },
  ];
}

export type SlackResolution =
  | { allow: boolean; actor?: string; reason?: string }
  | { ended: "Withdrawn" | "Expired" };

export function slackVerdict(input: SlackResolution): string {
  return "ended" in input ? input.ended : input.allow ? "Approved" : "Declined";
}

export function buildApprovalResolvedBlocks(
  input: SlackApproval & SlackResolution,
): Array<SlackBlock> {
  const verdict = slackVerdict(input);
  const by = "actor" in input && input.actor ? ` by <@${input.actor}>` : "";
  const reasonSuffix = "reason" in input && input.reason ? ` (${slackEscape(input.reason)})` : "";
  return [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: approvalText(input),
      },
    },
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `*${verdict}*${by}${reasonSuffix}`,
        },
      ],
    },
  ];
}

function slackHead(text: string, most: number): string {
  const part = head(text, most);
  const amp = part.lastIndexOf("&");
  if (amp !== -1) {
    const escape = /^&(?:amp|lt|gt);/.exec(text.slice(amp, amp + "&amp;".length));
    if (escape && amp + escape[0].length > part.length) {
      return part.slice(0, amp);
    }
  }
  return part;
}

export function chunkSlackText(text: string, maxChars = SLACK_MAX_CHUNK_CHARS): Array<string> {
  const trimmed = text.trim();
  if (trimmed === "") {
    return ["(empty response)"];
  }
  const chunks: Array<string> = [];
  let remaining = trimmed;
  while (remaining.length > maxChars) {
    const line = remaining.lastIndexOf("\n", maxChars);
    if (line > 0 && line >= Math.floor(maxChars * 0.5)) {
      chunks.push(remaining.slice(0, line));
      remaining = remaining.slice(line + 1);
    } else {
      const chunk = slackHead(remaining, maxChars);
      if (chunk === "") {
        throw new RangeError("A Slack character does not fit in the chunk");
      }
      chunks.push(chunk);
      remaining = remaining.slice(chunk.length);
    }
  }
  if (remaining.length > 0) {
    chunks.push(remaining);
  }
  return chunks;
}

export async function slackPostMessage(
  input: {
    botToken: string;
    text: string;
    threadTs?: string;
    blocks?: Array<SlackBlock>;
    signal?: AbortSignal;
  } & ({ channel: string } | { user: string }),
): Promise<SlackPostResult> {
  if ("user" in input && !/^[UW][A-Z0-9]+$/.test(input.user)) {
    return { ok: false, error: "expected a Slack user ID" };
  }
  const body: SlackPostBody = {
    channel: "user" in input ? input.user : input.channel,
    text: input.text,
  };
  if (input.threadTs !== undefined) {
    body.thread_ts = input.threadTs;
  }
  if (input.blocks !== undefined) {
    body.blocks = input.blocks;
  }
  return slackMessage("postMessage", input.botToken, body, input.signal);
}

export function slackUpdateMessage(
  botToken: string,
  body: { channel: string; ts: string; text: string; blocks: Array<SlackBlock> },
): Promise<SlackPostResult> {
  return slackMessage("update", botToken, body);
}

async function slackMessage(
  method: "postMessage" | "update",
  botToken: string,
  body: SlackPostBody & { ts?: string },
  signal?: AbortSignal,
): Promise<SlackPostResult> {
  const response = await fetch(`https://slack.com/api/chat.${method}`, {
    method: "POST",
    signal,
    headers: {
      authorization: `Bearer ${botToken}`,
      "content-type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(body),
  });
  if (response.status === 429 || response.status >= 500) {
    await response.body?.cancel();
    return { ok: false, error: `HTTP ${response.status}` };
  }
  const parsed: unknown = await response.json();
  if (!isJsonObject(parsed)) {
    return { ok: false, error: `HTTP ${response.status}` };
  }
  const result: SlackPostResult = {
    ok: parsed["ok"] === true,
  };
  if (typeof parsed["channel"] === "string") {
    result.channel = parsed["channel"];
  }
  if (typeof parsed["ts"] === "string") {
    result.ts = parsed["ts"];
  }
  if (typeof parsed["error"] === "string") {
    result.error = parsed["error"];
  }
  return result;
}

export async function slackRespondToInteraction(input: {
  responseUrl: string;
  text: string;
  blocks?: Array<SlackBlock>;
  isBeside?: boolean;
}): Promise<void> {
  const body: SlackInteractionReplyBody = {
    replace_original: input.isBeside !== true,
    text: input.text,
  };
  if (input.blocks !== undefined) {
    body.blocks = input.blocks;
  }
  await fetch(input.responseUrl, {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
  });
}

// Slack refuses a section with a longer text.
const MAX_SECTION = 3000;
// agent-default (not a user rule): 2026-12-26 — leaves room for the arguments beside a long name.
const MAX_NAME = 200;
const CUT = "\n*Cut short here.* Read the full text on the page before you approve.";

function cardName(text: string): string {
  const escaped = slackEscape(text.replaceAll(/[\r\n\u2028\u2029`]/g, " "));
  return escaped.length <= MAX_NAME ? escaped : `${slackHead(escaped, MAX_NAME - 1)}…`;
}

// agent-default (not a user rule): 2026-12-31 — a reason is a sentence or two; a longer one leaves the call itself its room in Slack's 3000 characters.
const MAX_WHY = 600;

function approvalText({ agentName, view, writers }: SlackApproval): string {
  const why = view.why === undefined ? "" : slackEscape(view.why.replaceAll(/\s+/g, " "));
  const title = `*${cardName(view.title)}*\nfrom ${cardName(agentName)}\n${
    why === "" ? "" : `${why.length <= MAX_WHY ? why : `${slackHead(why, MAX_WHY - 1)}…`}\n`
  }`;
  const foot = "\n```";
  let by = "";
  if (writers?.length) {
    const names = writers.map(({ name, url }) => {
      const shown = cardName(name.replaceAll("|", " "));
      return url ? `<${url}|${shown}>` : shown;
    });
    by = `Asked by ${new Intl.ListFormat("en-GB").format(names)}\n`;
    if (title.length + by.length + "```\n".length + foot.length + CUT.length > MAX_SECTION) {
      by = `Asked by ${names.length} people\n`;
    }
  }
  const head = `${title}${by}\`\`\`\n`;
  // Three backticks in the text would end the block it is quoted in, and let it pass for ours.
  const lines = askLines(view).replaceAll("```", "'''");
  const room = MAX_SECTION - head.length - foot.length;
  const said = slackEscape(lines);
  return said.length <= room
    ? `${head}${said}${foot}`
    : `${head}${slackHead(said, room - CUT.length)}${foot}${CUT}`;
}
