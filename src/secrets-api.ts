import type { Control } from "./control";
import { formatError, tryParseJsonObject } from "./parse";
import { describeUse, NO_REPO, parseSecretChange, parseSecretRepos } from "./secrets";
import type { SecretSummary } from "./secrets";

type SecretsControl = Pick<
  DurableObjectStub<Control>,
  "secrets" | "secretsFor" | "saveSecret" | "takeSecret"
>;

const shown = (secret: SecretSummary) => ({ ...secret, how: describeUse(secret.use) });

const refused = (error: unknown, status = 400) =>
  Response.json({ error: formatError(error) }, { status });

/**
 * The `/secrets` part of the API. `?repo=` says whose, and without it they are for every agent. One secret can be for
 * several repositories: PUT and DELETE take `repo` more than once.
 */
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
  let repos: Array<string> | undefined;
  try {
    repos = parseSecretRepos(asked);
  } catch (error) {
    return refused(error);
  }
  if (isList) {
    return repos?.length === 1
      ? Response.json((await control.secretsFor(repos[0])).map(shown))
      : refused("ask for the secrets of one repository at a time");
  }
  if (name === undefined || rest.length > 0) {
    return refused("not found", 404);
  }
  if (method === "PUT") {
    let change;
    try {
      change = parseSecretChange(name, repos, tryParseJsonObject(await request.text()));
    } catch (error) {
      return refused(error);
    }
    const kept = await control.saveSecret(change);
    return "error" in kept ? refused(kept.error) : Response.json(shown(kept.secret));
  }
  if (method === "DELETE") {
    return (await control.takeSecret(name, repos))
      ? Response.json({ deleted: name })
      : refused("no such secret", 404);
  }
  return refused("not found", 404);
}
