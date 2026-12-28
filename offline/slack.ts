import { isJsonObject } from "../src/parse.ts";
import type { JsonObject } from "@earendil-works/pi-durable";

export const slackCalls: Array<JsonObject> = [];

/** Offline Web API. The busy bot makes transient delivery failures reproducible. */
export async function answerSlack(request: Request): Promise<Response> {
  const method = new URL(request.url).pathname.split(".").at(-1);
  if (method !== "postMessage" && method !== "update") {
    return Response.json({ ok: false, error: "unknown_method" });
  }
  const body: unknown = await request.json();
  if (!isJsonObject(body) || typeof body["channel"] !== "string") {
    return Response.json({ ok: false, error: "invalid_arguments" });
  }
  const channel = body["channel"].startsWith("U") ? "D0OWNER" : body["channel"];
  const ts = body["ts"] ?? `${Date.now()}.${slackCalls.length}`;
  const ok = request.headers.get("authorization") !== "Bearer offline-busy";
  slackCalls.push({ ...body, channel, ts, method, ok });
  return ok ? Response.json({ ok, channel, ts }) : new Response("Busy", { status: 503 });
}
