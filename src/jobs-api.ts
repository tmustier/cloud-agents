import { exports } from "cloudflare:workers";
import type { Control } from "./control";
import { parseJobSpec } from "./job-spec";
import { formatError } from "./parse";

/** The `/jobs` part of the API, for one owner's scheduled jobs. */
export async function answerJobs(
  request: Request,
  url: URL,
  owner: string,
  control: DurableObjectStub<Control>,
  primaryOwner = owner,
): Promise<Response> {
  let path: Array<string>;
  try {
    path = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return Response.json({ error: "invalid job path" }, { status: 400 });
  }
  if (path.length > 3) {
    return Response.json({ error: "not found" }, { status: 404 });
  }
  const [, name, action] = path;
  const { method } = request;
  if (name === undefined) {
    if (method !== "GET") {
      return Response.json({ error: "not found" }, { status: 404 });
    }
    const statuses = await Promise.all(
      (await control.jobNames()).map((known) => jobOf(owner, known).status()),
    );
    return Response.json(statuses.filter((status) => status !== undefined));
  }
  if (method === "PUT" && action === undefined) {
    let spec;
    try {
      spec = parseJobSpec(name, await request.json().catch(() => undefined));
    } catch (error) {
      return Response.json({ error: `${name}: ${formatError(error)}` }, { status: 400 });
    }
    if (spec.knowledgeBase !== undefined && owner !== primaryOwner) {
      return Response.json(
        { error: `${name}: only the primary owner can publish the knowledge base` },
        { status: 403 },
      );
    }
    await control.registerJob(name);
    const result = await jobOf(owner, name).configure(owner, spec);
    return Response.json(result, { status: "error" in result ? 409 : 200 });
  }
  if (!(await control.jobNames()).includes(name)) {
    return Response.json({ error: "no such job" }, { status: 404 });
  }
  const job = jobOf(owner, name);
  switch (`${method} ${action ?? ""}`) {
    case "GET ":
      return Response.json(await job.status());
    case "DELETE ": {
      const removed = await job.remove();
      if (removed === false) {
        return Response.json({ deleting: name }, { status: 202 });
      }
      // Objects on earlier Worker releases leave deregistration to the caller.
      if (removed === undefined) {
        await control.removeJob(name);
      }
      return Response.json({ deleted: name });
    }
    case "POST run": {
      const started = await job.runNow();
      return Response.json(started, { status: started.error === undefined ? 200 : 409 });
    }
    case "POST stop":
      return Response.json({ stopped: await job.stopRun() });
    case "GET log":
      return (
        (await job.log(url.searchParams.get("run") ?? undefined)) ??
        Response.json({ error: "no log" }, { status: 404 })
      );
    default:
      return Response.json({ error: "not found" }, { status: 404 });
  }
}

function jobOf(owner: string, name: string) {
  return exports.Job.getByName(`${owner}:${name}`);
}
