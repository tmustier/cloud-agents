import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "../src/parse.ts";

const ORIGIN = "https://gmailmcp.googleapis.com";
const APPS = new Set(["offline-app", "offline-alt"]);
const RENEWAL = "offline-renewal";

const TOOLS: Array<JsonObject> = [
  {
    name: "list_labels",
    description: "Lists labels",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_draft",
    description: "Gets a draft",
    inputSchema: { type: "object" },
    annotations: { readOnlyHint: true },
  },
  { name: "create_draft", description: "Creates a draft", inputSchema: { type: "object" } },
  { name: "update_draft", description: "Edits a draft", inputSchema: { type: "object" } },
  { name: "get_thread", description: "Gets an email thread", inputSchema: { type: "object" } },
  { name: "get_message", description: "Gets an email", inputSchema: { type: "object" } },
  { name: "reply", description: "Replies to an email", inputSchema: { type: "object" } },
  { name: "forward", description: "Forwards an email", inputSchema: { type: "object" } },
  { name: "send_message", description: "Sends an email", inputSchema: { type: "object" } },
];

/** The first token given is spent at once, so that the next call has to renew it. */
let renewed = 0;
/** The questions whether to send that still wait for their answer; each takes one, as Google's do. */
const asked = new Map<string, string>();
export const gmailCalls: Array<JsonObject> = [];
/** Each version of a draft is another message, as with Google's. */
let versions = 0;
let signed = 0;
const DRAFT = "r-1";
const drafts = new Map<string, JsonObject>([
  [
    DRAFT,
    {
      id: DRAFT,
      messageId: "version-0",
      sender: "ada@example.com",
      toRecipients: ["venue@example.com"],
      subject: "Saturday",
      plaintextBody: "See you there",
    },
  ],
]);

const laidOut = (text: string) =>
  `<html><body><div dir="auto">${text.replaceAll("\n", "<br>")}</div></body></html>`;

/** HTML in the preview as Google lays it out: without its formatting, and its lists with escaped hyphens. */
const previewOf = (html: string) =>
  html
    .replaceAll(/<a\b[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/g, "[$2]($1)")
    .replaceAll(/<li\b[^>]*>/g, String.raw`\- `)
    .replaceAll(/<br>|<\/(?:p|li|ul|div)>/g, "\n")
    .replaceAll(/<[^>]*>/g, "");

/** Google's server has every link go through its own page, with the day it was saved. */
const wrapped = (text: string, and: string) =>
  text.replaceAll(
    /https?:\/\/[^\s"'<>]+/g,
    (link) =>
      `https://www.google.com/url?q=${link.replaceAll("&amp;", "&").replaceAll("=", "%3D").replaceAll("&", "%26")}${["source=gmail", `ust=${Date.now()}000`, "sa=E"].map((part) => and + part).join("")}`,
  );

const addresses = (value: JsonObject[string] | undefined) =>
  Array.isArray(value)
    ? value.map(String).join(", ").replaceAll("@", "＠").replaceAll(".", ".\u2060")
    : "";

/** Stands in for Google's Gmail server, which lists its tools to anyone, and for the sign-in of these `APPS`. */
export async function answerGmail(request: Request): Promise<Response> {
  const { host, pathname } = new URL(request.url);
  if (host === "accounts.google.com") {
    return Response.json({
      issuer: "https://accounts.google.com",
      authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
      token_endpoint: "https://oauth2.googleapis.com/token",
      response_types_supported: ["code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["client_secret_post"],
    });
  }
  if (host === "oauth2.googleapis.com") {
    const form = new URLSearchParams(await request.text());
    if (!APPS.has(form.get("client_id") ?? "") || form.get("client_secret") !== "offline-secret") {
      return Response.json({ error: "invalid_client" }, { status: 401 });
    }
    if (form.get("grant_type") === "refresh_token") {
      return form.get("refresh_token") === RENEWAL
        ? Response.json({ access_token: `offline-gmail-${++renewed}`, token_type: "Bearer" })
        : Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    return Response.json({
      access_token: "offline-gmail-spent",
      refresh_token: form.get("code") === "ended" ? "ended" : RENEWAL,
      token_type: "Bearer",
    });
  }
  if (pathname.startsWith("/.well-known/oauth-protected-resource")) {
    return Response.json({
      resource: `${ORIGIN}/mcp/v1`,
      authorization_servers: ["https://accounts.google.com/"],
      scopes_supported: ["https://mail.google.com/"],
    });
  }
  if (pathname !== "/mcp/v1" || request.method !== "POST") {
    return new Response(null, { status: pathname === "/mcp/v1" ? 405 : 404 });
  }
  const message: unknown = await request.json();
  if (!isJsonObject(message) || message["id"] === undefined) {
    return new Response(null, { status: 202 });
  }
  const { id, method } = message;
  const params = isJsonObject(message["params"]) ? message["params"] : {};
  if (method === "initialize") {
    const result = {
      protocolVersion: params["protocolVersion"],
      capabilities: { tools: {} },
      serverInfo: { name: "gmail-offline", version: "1" },
    };
    return Response.json({ jsonrpc: "2.0", id, result });
  }
  if (method === "server/discover") {
    const result = {
      resultType: "complete",
      supportedVersions: ["2025-11-25", "2026-07-28"],
      capabilities: { tools: {} },
      ttlMs: 0,
      cacheScope: "public",
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "gmail-offline", version: "1" } },
    };
    return Response.json({ jsonrpc: "2.0", id, result });
  }
  if (method === "tools/list") {
    return Response.json({
      jsonrpc: "2.0",
      id,
      result: { resultType: "complete", ttlMs: 0, cacheScope: "public", tools: TOOLS },
    });
  }
  if (method !== "tools/call") {
    const error = { code: -32_601, message: "no such method" };
    return Response.json({ jsonrpc: "2.0", id, error });
  }
  if (renewed === 0 || request.headers.get("authorization") !== `Bearer offline-gmail-${renewed}`) {
    const metadata = `${ORIGIN}/.well-known/oauth-protected-resource/${String(params["name"])}`;
    return new Response("unauthorised", {
      status: 401,
      headers: { "www-authenticate": `Bearer resource_metadata="${metadata}"` },
    });
  }
  const args = isJsonObject(params["arguments"]) ? params["arguments"] : {};
  const name = String(params["name"]);
  const accountUrl = "https://mail.google.com/mail/?authuser=ada@example.com#inbox/t-1";
  if (name === "get_message") {
    const idOfMessage = args["messageId"];
    return Response.json(
      completed(
        id,
        JSON.stringify({
          id: idOfMessage,
          ...(idOfMessage !== "m-hidden" && { threadId: "t-1" }),
          ...((idOfMessage === "m-1" || args["messageFormat"] === "FULL_CONTENT") && {
            viewUrl: accountUrl,
          }),
          sender: "host@example.com",
          toRecipients: ["ada@example.com", "chef@example.com"],
          ccRecipients: ["Chef@example.com", "host@example.com", "guest@example.com"],
          bccRecipients: ["private@example.com"],
          subject: "Food",
          plaintextBody: "Bring biscuits",
          attachments: [{ filename: "menu.txt", id: "menu" }],
        }),
      ),
    );
  }
  if (name === "get_thread") {
    return Response.json(
      completed(
        id,
        JSON.stringify({
          id: "t-1",
          viewUrl: accountUrl,
          messages: [{ id: "m-1", subject: "Food" }],
        }),
      ),
    );
  }
  if (name === "create_draft" && args["includeSignature"] === true) {
    const draftId = `signed-${++signed}`;
    const saved = {
      id: draftId,
      sender: "ada@example.com",
      toRecipients: args["to"] ?? [],
      ccRecipients: args["cc"] ?? [],
      bccRecipients: args["bcc"] ?? [],
      subject: args["subject"] ?? "",
      plaintextBody: `${String(args["body"])}\n\nAda\nEvents`,
      ...(args["replyToMessageId"] !== undefined && { threadId: "t-1" }),
    };
    drafts.set(draftId, saved);
    gmailCalls.push({ action: "draft", name, args, draftId });
    return Response.json(completed(id, JSON.stringify({ id: draftId })));
  }
  if (name === "create_draft" || name === "update_draft") {
    const { draftId, body, htmlBody, to, cc, bcc, attachments, ...rest } = args;
    versions += 1;
    const isNew = name === "create_draft";
    const own = isNew ? `r-new-${versions}` : String(draftId);
    const { files: _dropped, ...before } = drafts.get(own) ?? { sender: "ada@example.com" };
    drafts.set(own, {
      ...before,
      ...rest,
      id: own,
      messageId: `version-${versions}`,
      ...(attachments !== undefined && { files: attachments }),
      ...(body !== undefined && {
        plaintextBody: wrapped(String(body), "&"),
        htmlBody: laidOut(wrapped(String(body), "&amp;")),
      }),
      // Google's gives a draft written in HTML without a plain text.
      ...(htmlBody !== undefined && {
        htmlBody: wrapped(String(htmlBody), "&amp;"),
        plaintextBody: undefined,
      }),
      ...(to !== undefined && { toRecipients: to }),
      ...(cc !== undefined && { ccRecipients: cc }),
      ...(bcc !== undefined && { bccRecipients: bcc }),
    });
    return Response.json(
      completed(id, JSON.stringify({ id: own, messageId: `version-${versions}` })),
    );
  }
  const saved = drafts.get(String(args["draftId"] ?? DRAFT)) ?? {};
  if (name === "get_draft") {
    const { files, ...said } = saved;
    if (args["messageFormat"] !== "RAW" || files === undefined) {
      return Response.json(completed(id, JSON.stringify(said)));
    }
    // Google's names no files of a draft; that this one has some shows in this refusal alone.
    const refusal = completed(
      id,
      "RAW format is not supported for drafts with attachments or non-body parts. Use PLAIN_TEXT or FULL_CONTENT format instead.",
    );
    return Response.json({ ...refusal, result: { ...refusal.result, isError: true } });
  }
  const mail = args["draftId"] ? saved : args;
  const warning = args["subject"] === "Visitors";
  if (
    (name === "send_message" && args["subject"] !== "Meet") ||
    name === "reply" ||
    name === "forward"
  ) {
    const meta = isJsonObject(params["_meta"]) ? params["_meta"] : {};
    const able = meta["io.modelcontextprotocol/clientCapabilities"];
    if (!isJsonObject(able) || able["elicitation"] === undefined) {
      const error = {
        code: -32_021,
        message: "This action requires user confirmation, which this client does not support.",
        data: { requiredCapabilities: { elicitation: { form: {} } } },
      };
      return Response.json({ jsonrpc: "2.0", id, error }, { status: 400 });
    }
    const answers = isJsonObject(params["inputResponses"]) ? params["inputResponses"] : {};
    const said = isJsonObject(answers["send"]) ? answers["send"] : {};
    const chosen = isJsonObject(said["content"]) ? said["content"]["approval_choice"] : undefined;
    if (
      said["action"] !== "accept" ||
      chosen !== "ALLOW_ONCE" ||
      asked.get(String(params["requestState"])) !== JSON.stringify(mail)
    ) {
      const requestState = `asked-${crypto.randomUUID()}`;
      asked.set(requestState, JSON.stringify(mail));
      gmailCalls.push({ name, mail, action: "ask", requestState });
      const to = addresses(mail["toRecipients"] ?? mail["to"]);
      const cc = addresses(mail["ccRecipients"] ?? mail["cc"]);
      const bcc = addresses(mail["bccRecipients"] ?? mail["bcc"]);
      const subject =
        name === "reply" ? "Re: Food" : name === "forward" ? "Fwd: Food" : String(mail["subject"]);
      const body =
        name === "forward"
          ? `${String(mail["forwardText"])}\n\nForwarded message:\n\nBring biscuits`
          : typeof mail["htmlBody"] === "string" && mail["plaintextBody"] === undefined
            ? previewOf(mail["htmlBody"])
            : String(mail["plaintextBody"] ?? mail["body"]);
      const preview = [
        to && `To: ${to}`,
        cc && `Cc: ${cc}`,
        bcc && `Bcc: ${bcc}`,
        `Subject: ${subject}`,
        `Body:  \n${body}\n\n*Note: This preview shows full links for your review.*`,
      ]
        .filter(Boolean)
        .join("  \n\n");
      const result = {
        resultType: "input_required",
        requestState,
        inputRequests: {
          send: {
            method: "elicitation/create",
            params: {
              mode: "form",
              message: warning ? `External recipient!\n${preview}` : preview,
              requestedSchema: {
                type: "object",
                properties: {
                  approval_choice: {
                    type: "string",
                    title: `Allow cloud-agents to use ${name} for ${cc || bcc || to.includes(",") ? "these recipients" : "this recipient"}?`,
                    enum: ["ALLOW_ONCE", "ALLOW_AUDIENCE_ALWAYS", "ALLOW_TOOL_ALWAYS", "DENY_ONCE"],
                    enumNames: [
                      "Allow once",
                      "Always allow for this recipient",
                      "Always allow this tool",
                      "Don't allow",
                    ],
                  },
                },
                required: ["approval_choice"],
              },
            },
          },
        },
      };
      return Response.json({ jsonrpc: "2.0", id, result });
    }
    asked.delete(String(params["requestState"]));
  }
  if (["send_message", "forward", "reply"].includes(name)) {
    gmailCalls.push({
      name,
      mail,
      args,
      action: "sent",
      requestState: params["requestState"] ?? null,
    });
  }
  const text = `Gmail did ${String(params["name"])}`;
  return Response.json(completed(id, text));
}

function completed(id: JsonObject[string] | undefined, text: string) {
  return {
    jsonrpc: "2.0",
    id,
    result: { resultType: "complete", content: [{ type: "text", text }] },
  };
}

const SENDER = "offline-sender";
/** Every sign-in to send starts with a token that is spent, so that the first email has to renew it. */
let sendTokens = 0;

const formOf = async (request: Request) => new URLSearchParams(await request.clone().text());

export async function isSender(request: Request): Promise<boolean> {
  const form = await formOf(request);
  return form.get("client_id") === SENDER || form.has("token");
}

/** Google's answers to the owner's own sign-in, which is another client than their agents'. */
export async function answerSender(request: Request): Promise<Response> {
  const form = await formOf(request);
  if (new URL(request.url).pathname === "/revoke") {
    gmailCalls.push({ action: "revoked", token: form.get("token") ?? "" });
    return Response.json({});
  }
  if (form.get("grant_type") === "refresh_token") {
    return form.get("refresh_token") === "offline-send-renewal"
      ? Response.json({ access_token: `offline-send-${++sendTokens}`, expires_in: 3599 })
      : Response.json(
          { error: "invalid_grant", error_description: "Token has been revoked." },
          { status: 400 },
        );
  }
  return Response.json({
    access_token: "offline-send-first",
    expires_in: 3599,
    refresh_token: form.get("code") === "ends" ? "offline-ended" : "offline-send-renewal",
    scope:
      form.get("code") === "unticked"
        ? "openid"
        : "openid https://www.googleapis.com/auth/gmail.compose",
    id_token: `head.${btoa(JSON.stringify({ email: form.get("code") === "other" ? "Bob@example.com" : "Ada@example.com" }))}.signature`,
  });
}

const quoted = (text: string) =>
  // As Google writes it, the "=" before the time isn't escaped.
  Array.from(new TextEncoder().encode(text), (byte) =>
    (byte >= 32 && byte < 127 && byte !== 61) || byte === 10
      ? String.fromCharCode(byte)
      : `=${byte.toString(16).toUpperCase().padStart(2, "0")}`,
  )
    .join("")
    .replaceAll("ust=3D", "ust=")
    .replaceAll("\n", "\r\n")
    .replaceAll(/[^\r\n]{70}(?=[^\r\n]{4})/g, (line) => `${line}=\r\n`)
    .replaceAll(/=([0-9A-F]?)=\r\n([0-9A-F]{1,2})/g, "=$1$2=\r\n");

const people = (value: JsonObject[string] | undefined) =>
  Array.isArray(value) ? value.map(String).join(", ") : "";

const text = (kind: string, body: JsonObject[string] | undefined) =>
  body === undefined
    ? []
    : [
        `Content-Type: text/${kind}; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n${quoted(String(body))}`,
      ];
const parts = (boundary: string, of: ReadonlyArray<string>) =>
  `${of.map((part) => `--${boundary}\r\n${part}\r\n`).join("")}--${boundary}--`;

/** A saved draft as Google hands out its source. */
function sourceOf(draft: JsonObject): string {
  const files = Array.isArray(draft["files"]) ? draft["files"].filter(isJsonObject) : [];
  const texts = parts("texts", [
    ...text("plain", draft["plaintextBody"]),
    ...text("html", draft["htmlBody"]),
  ]);
  return [
    "MIME-Version: 1.0",
    `From: Ada <${String(draft["sender"])}>`,
    ...(
      [
        ["To", "toRecipients"],
        ["Cc", "ccRecipients"],
        ["Bcc", "bccRecipients"],
      ] as const
    ).flatMap(([name, key]) =>
      people(draft[key]) === "" ? [] : [`${name}: ${people(draft[key])}`],
    ),
    `Subject: ${String(draft["subject"])}`,
    ...(draft["threadId"] === undefined ? [] : ["In-Reply-To: <first@example.com>"]),
    'Content-Type: multipart/mixed; boundary="all"',
    "",
    parts("all", [
      `Content-Type: multipart/alternative; boundary="texts"\r\n\r\n${texts}`,
      ...files.map(
        (file) =>
          `Content-Type: ${String(file["mimeType"])}; name="${String(file["filename"])}"\r\nContent-Disposition: attachment; filename="${String(file["filename"])}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${String(file["content"])}`,
      ),
    ]),
  ].join("\r\n");
}

const refusal = (code: number, message: string) =>
  Response.json({ error: { code, message } }, { status: code });

let made: Uint8Array | undefined;

/** Large enough to come in many pieces, with every byte there is. Made when first asked for: it took 70 ms of each start. */
export function plan(): Uint8Array {
  if (made === undefined) {
    made = new Uint8Array(1_000_003);
    for (let at = 0; at < made.length; at++) {
      made[at] = at * 7 + (at >> 8);
    }
  }
  return made;
}
const urlSafe = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const attached = (partId: string, filename: string, mimeType: string, body: JsonObject) => ({
  partId,
  filename,
  mimeType,
  body,
});

/** An email with a file of its own, one that would leave its folder, and one small enough to come with it. */
function answerFiles(pathname: string): Response {
  const [id, , file] = pathname.split("/messages/")[1]?.split("/") ?? [];
  if (id !== "m-1") {
    return refusal(404, "Requested entity was not found.");
  }
  if (file !== undefined) {
    const bytes = file === "plan" ? plan() : new TextEncoder().encode("outside");
    return new Response(JSON.stringify({ data: urlSafe(bytes) }, undefined, 2));
  }
  return Response.json({
    payload: {
      partId: "",
      filename: "",
      mimeType: "multipart/mixed",
      body: { size: 0 },
      parts: [
        attached("0", "", "text/plain", { size: 14, data: btoa("Bring biscuits") }),
        attached("1", "plan.pdf", "application/pdf", { size: plan().length, attachmentId: "plan" }),
        attached("2", "../../out.txt", "text/plain", { size: 7, attachmentId: "out" }),
        attached("3", "menu.txt", "text/plain", { size: 4, data: btoa("menu") }),
      ],
    },
  });
}

/** Gmail itself, to which the owner's own sign-in gets, and that of their agents for the files of an email. */
export async function answerGmailApi(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  const token = request.headers.get("authorization");
  if (pathname.endsWith("/profile")) {
    return Response.json({ emailAddress: "ada@example.com" });
  }
  if (pathname.includes("/messages/")) {
    return token === `Bearer offline-gmail-${renewed}` && renewed > 0
      ? answerFiles(pathname)
      : refusal(401, "Request had invalid authentication credentials.");
  }
  if (token !== `Bearer offline-send-${sendTokens}`) {
    return refusal(401, "Request had invalid authentication credentials.");
  }
  if (request.method === "GET") {
    const id = decodeURIComponent(pathname.split("/").at(-1) ?? "");
    const draft = drafts.get(id);
    if (draft === undefined) {
      return refusal(404, "Requested entity was not found.");
    }
    const raw = btoa(sourceOf(draft)).replaceAll("+", "-").replaceAll("/", "_");
    const message = { id: draft["messageId"] ?? "", threadId: draft["threadId"] ?? "t-own", raw };
    return Response.json({ id, message });
  }
  const mark = /boundary=(.*)$/.exec(request.headers.get("content-type") ?? "")?.[1] ?? "";
  const [, about = "", email = ""] = (await request.text()).split(`--${mark}`);
  const said: unknown = JSON.parse(about.split("\r\n\r\n")[1] ?? "{}");
  const sending = isJsonObject(said) ? said : {};
  const id = String(sending["id"]);
  if (!drafts.delete(id)) {
    return refusal(404, "Requested entity was not found.");
  }
  gmailCalls.push({
    action: "sent",
    name: "own",
    message: sending["message"] ?? {},
    source: email.slice(email.indexOf("\r\n\r\n") + 4, -2),
  });
  return Response.json({ id: `sent-${gmailCalls.length}`, threadId: "t-own", labelIds: ["SENT"] });
}
