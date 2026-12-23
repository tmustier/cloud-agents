import type { Control } from "./control";
import { readGitHubDelivery, verifyGitHubSignature } from "./github-watch";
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
    ctx.waitUntil(control.gitHubNews(hook.repo, news));
  }
  return Response.json({ ok: true });
}
