import { answerModel } from "./model.ts";
import { answerSuperhuman } from "./superhuman.ts";

/** Every request the Worker makes. A host without a stand-in is refused, so nothing leaves this machine. */
export async function outside(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const { host } = new URL(request.url);
  switch (host) {
    case "api.anthropic.com":
      return answerModel(request);
    case "mcp.mail.superhuman.com":
      return answerSuperhuman(request);
    default:
      return Response.json({ error: `${host} has no stand-in in offline/` }, { status: 503 });
  }
}
