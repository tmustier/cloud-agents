import type { Control } from "./control";
import { formatError } from "./parse";
import { describeUse, NO_REPO, parseSecretChange, parseSecretRepo } from "./secrets";
import type { SecretSummary } from "./secrets";

type SecretsControl = Pick<
  DurableObjectStub<Control>,
  "secrets" | "secretsFor" | "setSecret" | "removeSecret"
>;

const shown = (secret: SecretSummary) => ({ ...secret, how: describeUse(secret.use) });

const refused = (error: unknown, status = 400) =>
  Response.json({ error: formatError(error) }, { status });

/** The `/secrets` part of the API. `?repo=` says whose, and without it they are for every agent. */
export async function answerSecrets(
  request: Request,
  url: URL,
  control: SecretsControl,
): Promise<Response> {
  const [, name, ...rest] = url.pathname.split("/").filter(Boolean);
  const { method } = request;
  const asked = url.searchParams.getAll("repo");
  const isList = name === undefined && method === "GET";
  if (isList && asked.length === 0) {
    return Response.json((await control.secrets()).map(shown));
  }
  if (isList && asked.length === 1 && asked[0] === NO_REPO) {
    return Response.json((await control.secretsFor(undefined)).map(shown));
  }
  let repo: string | undefined;
  try {
    repo = parseSecretRepo(asked);
  } catch (error) {
    return refused(error);
  }
  if (isList) {
    return Response.json((await control.secretsFor(repo)).map(shown));
  }
  if (name === undefined || rest.length > 0) {
    return refused("not found", 404);
  }
  if (method === "PUT") {
    let change;
    try {
      change = parseSecretChange(name, repo, await request.json());
    } catch (error) {
      return refused(error);
    }
    const kept = await control.setSecret(change);
    return "error" in kept ? refused(kept.error) : Response.json(shown(kept.secret));
  }
  if (method === "DELETE") {
    return (await control.removeSecret(name, repo))
      ? Response.json({ deleted: name })
      : refused("no such secret", 404);
  }
  return refused("not found", 404);
}
