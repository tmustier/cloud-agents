import type { Control } from "./control";
import { readGitHubDelivery, verifyGitHubSignature } from "./github-watch";
import { tryParseJsonObject } from "./parse";

export async function answerGitHub(
  request: Request,
  control: DurableObjectStub<Control>,
  ctx: ExecutionContext,
): Promise<Response> {
  const id = request.headers.get("x-github-hook-id") ?? "";
  const hook =
    /^\d+$/.test(id) && Number.isSafeInteger(Number(id))
      ? await control.gitHubHook(Number(id))
      : undefined;
  const body = await request.text();
  if (
    hook === undefined ||
    !(await verifyGitHubSignature(hook.secret, body, request.headers.get("x-hub-signature-256")))
  ) {
    return Response.json({ error: "unauthorised" }, { status: 401 });
  }
  const payload = tryParseJsonObject(body);
  if (payload === undefined) {
    return Response.json({ error: "Expected a GitHub event object." }, { status: 400 });
  }
  const news = readGitHubDelivery(request.headers.get("x-github-event") ?? "", payload);
  if (news !== undefined) {
    // GitHub times out a webhook delivery after ten seconds.
    ctx.waitUntil(control.gitHubNews(hook.repo, news));
  }
  return Response.json({ ok: true });
}
