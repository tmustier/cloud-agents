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
    case "server.arcgisonline.com": {
      const isDark = pathname.includes("World_Dark_Gray_Base");
      const bg = isDark ? "#232528" : "#f4f2ec";
      const line = isDark ? "#2f3338" : "#e3dfd5";
      const road = isDark ? "#383d44" : "#ffffff";
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><rect width="256" height="256" fill="${bg}"/><path d="M0 64H256M0 192H256M64 0V256M192 0V256" stroke="${line}" stroke-width="1"/><path d="M0 128H256M128 0V256" stroke="${road}" stroke-width="3"/></svg>`;
      return new Response(svg, { headers: { "content-type": "image/svg+xml" } });
    }
    default:
      return Response.json({ error: `${host} has no stand-in in offline/` }, { status: 503 });
  }
}
