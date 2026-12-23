import { exports } from "cloudflare:workers";
import type { Control } from "./control";
import { readGitHubDelivery, verifyGitHubSignature, watchMessage } from "./github-watch";
import type { GitHubNews } from "./github-watch";
import { parseJsonObject } from "./parse";

/** A delivery from GitHub, checked against its webhook's secret before anything in it counts. */
export async function answerGitHub(
  request: Request,
  control: DurableObjectStub<Control>,
  ctx: ExecutionContext,
): Promise<Response> {
  const hook = await control.gitHubHook(Number(request.headers.get("x-github-hook-id")));
  const body = await request.text();
  if (
    hook === undefined ||
    !(await verifyGitHubSignature(hook.secret, body, request.headers.get("x-hub-signature-256")))
  ) {
    return Response.json({ error: "unauthorised" }, { status: 401 });
  }
  const news = readGitHubDelivery(
    request.headers.get("x-github-event") ?? "",
    parseJsonObject(body),
  );
  if (news !== undefined) {
    // GitHub waits ten seconds for its answer.
    ctx.waitUntil(tell(control, hook.repo, news));
  }
  return Response.json({ ok: true });
}

async function tell(
  control: DurableObjectStub<Control>,
  repo: string,
  news: GitHubNews,
): Promise<void> {
  const found = await control.gitHubNews(repo, news);
  if (found === undefined) {
    return;
  }
  for (const { agentId, url, sha } of found.watches) {
    // A commit's checks are all there is to hear about it.
    const isLast = found.final || sha !== undefined;
    await exports.Agent.getByName(agentId).hear(
      `github:${url}:${found.key}`,
      watchMessage(url, found.text, isLast),
    );
    if (isLast) {
      await control.unwatchGitHub(agentId, url);
    }
  }
}
