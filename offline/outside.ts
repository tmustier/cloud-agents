import { answerGmail } from "./gmail.ts";
import { uncompressed } from "../src/images.ts";
import { answerCodex, answerModel } from "./model.ts";
import { answerSuperhuman } from "./superhuman.ts";

/** Every request the Worker makes. A host without a stand-in is refused, so nothing leaves this machine. */
export async function outside(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, uncompressed(init));
  const { host, pathname } = new URL(request.url);
  switch (host) {
    case "chatgpt.com":
      if (pathname === "/backend-api/codex/realtime/calls") {
        return new Response("v=0\r\nanswer", { headers: { "content-type": "application/sdp" } });
      }
      return answerCodex(request);
    case "api.anthropic.com":
      return answerModel(request);
    case "gmailmcp.googleapis.com":
    case "accounts.google.com":
    case "oauth2.googleapis.com":
      return answerGmail(request);
    case "mcp.mail.superhuman.com":
      return answerSuperhuman(request);
    default:
      return Response.json({ error: `${host} has no stand-in in offline/` }, { status: 503 });
  }
}
