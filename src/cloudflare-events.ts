import { timingSafeEqualStrings } from "./auth";
import type { Control } from "./control";
import { tryParseJsonObject } from "./parse";
import { readWorkerIssue } from "./worker-watch";

/** An alert from Cloudflare, which sends the destination's secret along as it is. */
export async function answerCloudflare(
  request: Request,
  control: DurableObjectStub<Control>,
): Promise<Response> {
  const secret = await control.cloudflareAlertsSecret();
  const given = request.headers.get("cf-webhook-auth");
  if (secret === undefined || given === null || !timingSafeEqualStrings(secret, given)) {
    return Response.json({ error: "unauthorised" }, { status: 401 });
  }
  const payload = tryParseJsonObject(await request.text());
  if (payload === undefined) {
    return Response.json({ error: "Expected a Cloudflare alert object." }, { status: 400 });
  }
  const issue = readWorkerIssue(payload);
  if (issue !== undefined) {
    await control.workerFailed(issue);
  }
  return Response.json({ ok: true });
}
