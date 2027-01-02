import { exports } from "cloudflare:workers";
import { answerGmail, answerGmailApi, answerSender, isSender } from "./gmail.ts";
import { answerClaudeContent, answerClaudeFrame } from "./artifacts.ts";
import { answerGitHub } from "./github.ts";
import { answerSlack } from "./slack.ts";
import { uncompressed } from "../src/images.ts";
import { answerCodex, answerModel } from "./model.ts";
import { answerProviders } from "./providers.ts";
import { answerSuperhuman } from "./superhuman.ts";

// Valid 1x1 PNG used by offline photo mirroring and Google Places photo stand-ins.
const SAMPLE_PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  ),
  (ch) => ch.charCodeAt(0),
);

/** Every request the Worker makes. A host without a stand-in is refused, so nothing leaves this machine. */
export async function outside(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, uncompressed(init));
  const { host, pathname } = new URL(request.url);
  switch (host) {
    case "slack.com":
      return answerSlack(request);
    case "api.github.com":
      return answerGitHub(request);
    case "chatgpt.com":
      if (pathname === "/backend-api/codex/realtime/calls") {
        return new Response("v=0\r\nanswer", { headers: { "content-type": "application/sdp" } });
      }
      if (pathname === "/backend-api/wham/usage") {
        return Response.json({
          plan_type: "pro",
          rate_limit: {
            primary_window: {
              used_percent: 88,
              limit_window_seconds: 18_000,
              reset_at: Math.floor(Date.now() / 1000) + 3600,
            },
          },
        });
      }
      return answerCodex(request);
    case "api.anthropic.com":
      if (pathname.startsWith("/api/frame/") || pathname === "/v1/mcp_servers") {
        return answerClaudeFrame(request);
      }
      if (pathname === "/api/oauth/usage") {
        const resets_at = new Date(Date.now() + 3 * 86_400_000).toISOString();
        return Response.json({
          five_hour: null,
          seven_day: { utilization: 36, resets_at },
          limits: [
            {
              kind: "weekly_scoped",
              percent: 62,
              resets_at,
              scope: { model: { display_name: "Fable" } },
            },
          ],
        });
      }
      return request.headers.get("authorization")?.includes("-lent-") === true
        ? Response.json({ type: "error", error: { type: "authentication_error" } }, { status: 401 })
        : answerModel(request);
    // This Worker, and a test copy of it, which another user of this one stands in for.
    case "cloud-agents.example.test":
    case "cloud-agents-test-copy.example.test":
      return exports.default.fetch(request);
    case "bedrock-runtime.eu-west-2.amazonaws.com":
    case "house.openai.azure.com":
    case "auth.x.ai":
    case "openrouter.ai":
    case "api.x.ai":
    case "cli-chat-proxy.grok.com":
    case "opencode.ai":
    case "radius.pi.dev":
    case "models.example.test":
      return answerProviders(request);
    case "gmail.googleapis.com":
      return answerGmailApi(request);
    case "gmailmcp.googleapis.com":
    case "accounts.google.com":
      return answerGmail(request);
    case "oauth2.googleapis.com":
      return (await isSender(request)) ? answerSender(request) : answerGmail(request);
    case "mcp.mail.superhuman.com":
      return answerSuperhuman(request);
    case "refused.example.test":
      return new Response(`raw-provider-body: ${request.headers.get("authorization")}`, {
        status: 403,
      });
    case "photos.example.test":
      if (pathname === "/not-an-image") {
        return new Response("<html>not an image</html>", {
          headers: { "content-type": "image/png" },
        });
      }
      if (pathname === "/venue-page") {
        return new Response(
          '<!doctype html><html><head><meta property="og:image" content="/venue-og.png"></head></html>',
          { headers: { "content-type": "text/html; charset=utf-8" } },
        );
      }
      return new Response(SAMPLE_PNG, { headers: { "content-type": "image/png" } });
    case "places.googleapis.com": {
      if (request.headers.get("x-goog-api-key") !== "offline-places-key") {
        return Response.json({ error: { message: "bad api key" } }, { status: 403 });
      }
      if (pathname === "/v1/places:searchText") {
        return Response.json({
          places: [
            {
              id: "ChIJ-offline-place",
              googleMapsUri: "https://maps.google.com/?cid=1234567890",
              photos: [{ name: "places/ChIJ-offline-place/photos/photo-1" }],
            },
          ],
        });
      }
      if (pathname === "/v1/places/ChIJ-offline-place/photos/photo-1/media") {
        return new Response(SAMPLE_PNG, { headers: { "content-type": "image/png" } });
      }
      return Response.json({ error: "not found" }, { status: 404 });
    }
    case "tiles.example.test":
      return new Response(SAMPLE_PNG, { headers: { "content-type": "image/png" } });
    default:
      if (host.endsWith(".frame.claudeusercontent.com")) {
        return answerClaudeContent(request);
      }
      return Response.json({ error: `${host} has no stand-in in offline/` }, { status: 503 });
  }
}
