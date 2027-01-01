import type { GitHubCopies } from "./github-copies.ts";
import { shortened } from "./clip.ts";
import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject, parseJsonObject } from "./parse";
import type { RepositoryOption } from "./protocol";
import { parseAgentTarget } from "./runner-protocol";

/** The GitHub repository an agent starts in, as it was then. */
export type Project = {
  /** `owner/name` */
  repo: string;
  branch: string;
  /** Who its commits are by. */
  author: { name: string; login: string; email: string };
  agentsMd?: string;
  skills: Array<string>;
};

export type RepoRef = { repo: string; branch?: string };

const REPO =
  /^(?:https:\/\/github\.com\/|git@github\.com:)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?(?:@([\w./-]+))?$/;

/** `owner/name`, `owner/name@branch` or the repository's address. */
export function parseRepo(text: string): RepoRef | undefined {
  const [, repo, branch] = REPO.exec(text.trim()) ?? [];
  if (repo === undefined || repo.split("/").some((part) => /^\.+$/.test(part))) {
    return undefined;
  }
  return branch === undefined ? { repo } : { repo, branch };
}

/** Why an agent with this target can't start in a repository, which is cloned into a sandbox. */
export function repoRefusal(target: string | undefined): string | undefined {
  return parseAgentTarget(target).kind === "runner"
    ? "only an agent in a sandbox can start in a repository"
    : undefined;
}

const API = "https://api.github.com";
// agent-default (not a user rule): 2026-12-23
const GITHUB_TIMEOUT_MS = 10_000;
// agent-default (not a user rule): 2026-12-23
const MAX_AGENTS_MD = 50_000;

export type AskGitHub = (path: string, accept?: string) => Promise<Response>;

/** GitHub turned a request away for a while: a rate limit or a fault of its own, not an answer about the repository.
 * https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api#rate-limit-errors
 */
export const isBusy = ({ status, headers }: Response): boolean =>
  status === 429 ||
  status >= 500 ||
  (status === 403 && (headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after")));

/** Why no agent could start in a repository just now, which goes away by itself. */
export class GitHubBusy extends Error {
  override name = "GitHubBusy";
  constructor(readonly status: number) {
    super(
      status >= 500
        ? `GitHub isn't answering (${status}).`
        : "GitHub's limit on requests is used up for now.",
    );
  }
}

export function askGitHub(token: string, copies?: GitHubCopies): AskGitHub {
  return (path, accept = "application/vnd.github+json") => {
    const ask = (tag?: string) =>
      fetch(`${API}${path}`, {
        headers: {
          authorization: `Bearer ${token}`,
          accept,
          "user-agent": "cloud-agents",
          ...(tag && { "if-none-match": tag }),
        },
        signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
      });
    return copies ? copies.read(token, path, accept, ask) : ask();
  };
}

async function objectOf(response: Response): Promise<JsonObject> {
  return parseJsonObject(await response.text());
}

async function listOf(response: Response): Promise<Array<JsonObject>> {
  const list: unknown = await response.json();
  return Array.isArray(list) ? list.filter(isJsonObject) : [];
}

/** Canonical repository name and checked branch, without reading the repository's files. */
export async function resolveRepository({ repo, branch }: RepoRef, ask: AskGitHub) {
  const [found, ref] = await Promise.all([
    ask(`/repos/${repo}`),
    branch === undefined ? undefined : ask(`/repos/${repo}/branches/${encodeURIComponent(branch)}`),
  ]);
  if (!found.ok) {
    if (isBusy(found)) {
      throw new GitHubBusy(found.status);
    }
    throw new Error(
      found.status === 404
        ? `Your GitHub login can't see a repository ${repo}.`
        : `GitHub answered ${found.status} about ${repo}.`,
    );
  }
  if (ref !== undefined && !ref.ok) {
    if (isBusy(ref)) {
      throw new GitHubBusy(ref.status);
    }
    throw new Error(`${repo} has no branch ${branch}.`);
  }
  const about = await objectOf(found);
  if (typeof about["full_name"] !== "string") {
    throw new Error(`GitHub returned no name for ${repo}.`);
  }
  return { repo: about["full_name"], branch: branch ?? String(about["default_branch"]) };
}

/** Throws what to tell whoever asked. */
export async function openProject(request: RepoRef, ask: AskGitHub): Promise<Project> {
  const [{ repo, branch }, user] = await Promise.all([
    resolveRepository(request, ask),
    ask("/user"),
  ]);
  if (!user.ok) {
    if (isBusy(user)) {
      throw new GitHubBusy(user.status);
    }
    throw new Error(`GitHub answered ${user.status} about ${repo}.`);
  }
  const ref = encodeURIComponent(branch);
  const [agentsMd, skills, me] = await Promise.all([
    ask(`/repos/${repo}/contents/AGENTS.md?ref=${ref}`, "application/vnd.github.raw"),
    ask(`/repos/${repo}/contents/.agents/skills?ref=${ref}`),
    objectOf(user),
  ]);
  const busy = [agentsMd, skills].find(isBusy);
  if (busy !== undefined) {
    throw new GitHubBusy(busy.status);
  }
  const login = String(me["login"]);
  const project: Project = {
    repo,
    branch,
    author: {
      login,
      name: typeof me["name"] === "string" ? me["name"] : login,
      email: `${String(me["id"])}+${login}@users.noreply.github.com`,
    },
    skills: skills.ok
      ? (await listOf(skills)).flatMap((entry) =>
          entry["type"] === "dir" || entry["type"] === "symlink" ? [String(entry["name"])] : [],
        )
      : [],
  };
  if (agentsMd.ok) {
    project.agentsMd = shortened(await agentsMd.text(), MAX_AGENTS_MD);
  }
  return project;
}

/** The repositories the owner can push to, last worked in first. */
export async function listRepositories(ask: AskGitHub): Promise<Array<RepositoryOption>> {
  const found: Array<RepositoryOption> = [];
  // GitHub's page size, which a last page falls short of.
  const size = 100;
  for (let page = 1; ; page++) {
    const response = await ask(`/user/repos?sort=pushed&per_page=${size}&page=${page}`);
    if (!response.ok) {
      throw new Error(`GitHub answered ${response.status} about your repositories.`);
    }
    const rows = await listOf(response);
    for (const row of rows) {
      const can = row["permissions"];
      if (row["archived"] !== true && isJsonObject(can) && can["push"] === true) {
        found.push({ repo: String(row["full_name"]), private: row["private"] === true });
      }
    }
    if (rows.length < size) {
      return found;
    }
  }
}

const FOLDER = "/run/project";
/** Sourced by every shell command of the agent's: puts what the setup script installed on its path. */
export const PROJECT_ENV = `${FOLDER}/env`;
const LOG = `${FOLDER}/log`;
const RESULT = `${FOLDER}/result`;
/** Holds the commit that was set up. Outside /run, as it is about what is installed on this machine. */
export const SET_UP = "/var/lib/project-set-up";
/** Says which project image a new agent's workspace started from, if any. In /run, as no snapshot of a machine has that. */
export const FROM = "/run/project-from";
/** There if the workspace came back as an image and the agent's layer, which leaves out packages it installed. */
export const RETURNED = "/run/project-returned";
/** Where the parts are that a workspace on a project image is put together from. */
export const LAYERS = "/var/lib/workspace";
const FRESH = "/var/tmp/project";
// agent-default (not a user rule): 2026-12-23
const SETUP_MINUTES = 30;
/** Holds the commit, and a file that the setup wrote outside the workspace if there is one, while the workspace, just prepared, waits to be kept for others. */
export const HELD = `${FOLDER}/held`;
const RELEASED = `${FOLDER}/released`;
// agent-default (not a user rule): 2026-12-26 — longest an agent waits for that, which takes well under a second.
export const HOLD_SECONDS = 30;
// agent-default (not a user rule): 2027-01-01 — a repository prepared faster than this needs no image.
const WORTH_AN_IMAGE_SECONDS = 5;

export const AWAIT_CODE = `while [ -d ${FOLDER} ] && [ ! -e ${FOLDER}/cloned ]; do sleep 0.2; done`;
/** Prints something if the code is not there. */
export const READ_CHECKOUT = `${AWAIT_CODE}; [ ! -e ${FOLDER}/cloned ] || cat ${FOLDER}/cloned`;
/** Waits for the scripts too. Prints why something failed, if it did. */
export const AWAIT_PROJECT = `while [ -d ${FOLDER} ] && [ ! -e ${RESULT} ]; do sleep 0.2; done; [ ! -e ${RESULT} ] || cat ${RESULT}`;

/** Prints what HELD has once the workspace was prepared from scratch; nothing if that failed or was quick. */
export const AWAIT_HELD = `while [ ! -e ${HELD} ] && [ ! -e ${RESULT} ]; do sleep 0.2; done; cat ${HELD} 2>/dev/null || true`;
/** Lets the machine go on. Prints "held" if it waited until now; it doesn't wait forever, and only one of the two moves. */
export const RELEASE = `mv ${HELD} ${RELEASED} 2>/dev/null && echo held || true`;

/**
 * Starts, unless this container has it already, what goes on by itself: the clone, then the repository's own scripts.
 * The clone runs without the owner's secrets, as one named like a variable of Git's or ours could change what is cloned.
 */
export function startProject(ready: string, worth = WORTH_AN_IMAGE_SECONDS): string {
  const work = `
export PROJECT_REPO=$1 PROJECT_BRANCH=$2 GIT_NAME=$3 GITHUB_NOREPLY_EMAIL=$4 GITHUB_ACTOR=$5
environment=$6 hold=$7
while [ ! -e ${ready} ]; do sleep 0.2; done
SECONDS=0
cd /workspace
git config --global user.name >/dev/null || git config --global user.name "$GIT_NAME"
git config --global user.email >/dev/null || git config --global user.email "$GITHUB_NOREPLY_EMAIL"
problem=
run() {
  echo "== $1"
  (
    set -- "$1" "$PROJECT_REPO" "$PROJECT_BRANCH"
    export BASH_ENV="$environment"
    [ ! -f "$BASH_ENV" ] || . "$BASH_ENV"
    export PROJECT_REPO="$2" PROJECT_BRANCH="$3"
    if [ -x "$1" ]; then timeout -k 10 ${SETUP_MINUTES}m "./$1"; else timeout -k 10 ${SETUP_MINUTES}m bash "$1"; fi
  )
  code=$?
  echo "== $1 ended with code $code"
  [ $code = 0 ] || problem="$1 failed with code $code"
}
rate_limited() {
  grep -qF 'The requested URL returned error: 429' ${LOG}
}
stale=
is_new=
if [ -e ${FROM} ]; then
  echo "== started from $(cat ${FROM})"
  update() {
    git fetch --prune origin || return
    # What the setup changed in the code belongs to it, so only a new commit replaces that.
    [ "$(cat ${SET_UP})" = "$(git rev-parse "origin/$PROJECT_BRANCH")" ] || git checkout --force -B "$PROJECT_BRANCH" "origin/$PROJECT_BRANCH"
  }
  git_clone_fresh() {
    echo "== could not update it, so cloning afresh"
    rm -rf ${FRESH}
    git clone --branch "$PROJECT_BRANCH" "https://github.com/$PROJECT_REPO.git" ${FRESH}
  }
  if ! update; then
    if ! rate_limited && git_clone_fresh; then
      find /workspace/ -mindepth 1 -delete
      cp -a ${FRESH}/. . && rm -rf ${FRESH}
      rm -f ${SET_UP}
      is_new=1
    else
      stale="$PROJECT_REPO could not be updated, so its code may be out of date"
    fi
  fi
fi
if [ ! -e .git ]; then
  is_new=1
  git clone --branch "$PROJECT_BRANCH" "https://github.com/$PROJECT_REPO.git" . ||
    problem="cloning $PROJECT_REPO failed, so you have only the secrets every agent gets"
fi
if [ -n "$problem$stale" ] && rate_limited; then
  reason="GitHub rate-limited Git (HTTP 429). Its REST API may still work"
  if [ -n "$problem" ]; then problem="$problem. $reason"; else stale="$stale. $reason"; fi
fi
printf %s "$problem" > ${FOLDER}/cloned.tmp
mv ${FOLDER}/cloned.tmp ${FOLDER}/cloned
problem=\${problem:-$stale}
if [ -z "$problem" ]; then
  commit=$(git rev-parse "origin/$PROJECT_BRANCH")
  needs_setup() {
    [ -e ${SET_UP} ] || return 0
    local previous current paths input
    local -a inputs
    previous=$(cat ${SET_UP}) || return 0
    if [ -e ${FROM} ]; then
      [ "$previous" != "$commit" ] || return 1
      current=$commit
      paths=$(git cat-file blob "$commit:.agents/setup-inputs") || return 0
    elif [ -e ${RETURNED} ]; then
      current=
      paths=$(cat .agents/setup-inputs) || return 0
    else
      return 1
    fi
    [ -f .agents/setup-inputs ] && [ ! -L .agents/setup-inputs ] || return 0
    [ -n "$paths" ] || return 0
    mapfile -t inputs <<< "\${paths//$'\\r'/}"
    if [ -z "$current" ]; then
      for input in "\${inputs[@]}"; do
        # Left out of the backup in a folder that was made anew, which hides the image's.
        [ -e "$input" ] || [ ! -e ${LAYERS}/image/"$input" ] || return 0
      done
    fi
    ! git --literal-pathspecs diff --quiet --no-ext-diff --no-textconv --no-renames "$previous" $current -- .agents/setup .agents/setup-inputs "\${inputs[@]}"
  }
  if [ -e .agents/setup ] && needs_setup; then
    is_new=1
    touch ${FOLDER}/begun
    run .agents/setup
    [ -n "$problem" ] || echo "$commit" > ${SET_UP}
  fi
  if [ "$hold" != 0 ] && [ -n "$is_new" ] && [ -z "$problem" ] && (( SECONDS >= ${worth} )); then
    cd /
    {
      echo "$commit"
      # Setup has to run on every machine if it puts more there than what an image has. Sailbox records commands in /state.
      [ ! -e ${FOLDER}/begun ] || find / -xdev \\( -path /workspace -o -path "$(readlink -f /workspace)" -o -path /proc -o -path /sys -o -path /dev -o -path /run -o -path /state -o -path /tmp -o -path /var/tmp -o -path /var/log -o -path ${LAYERS} -o -path ${SET_UP} -o -path "$HOME/.npm" -o -name __pycache__ \\) -prune -o -type f -cnewer ${FOLDER}/begun -print -quit 2>/dev/null
    } > ${HELD}.tmp
    mv ${HELD}.tmp ${HELD}
    for _ in $(seq $((hold * 20))); do [ -e ${HELD} ] || break; sleep 0.05; done
    mv ${HELD} ${FOLDER}/expired 2>/dev/null
    cd /workspace
  fi
  [ ! -e .agents/resume ] || run .agents/resume
fi
printf 'export PATH=%q\\n' "$HOME/.local/bin:$(bash -lic 'printf %s "$PATH"' 2>/dev/null)" > ${PROJECT_ENV}
printf %s "$problem" > ${RESULT}.tmp
mv ${RESULT}.tmp ${RESULT}
`;
  return `if [ -e ${FOLDER}/start ]; then
  [ ! -e ${RESULT} ] || echo reused
  exit 0
fi
rm -rf ${FOLDER} && mkdir -p ${FOLDER} && cat > ${FOLDER}/start <<'PROJECT_START'\n${work}\nPROJECT_START
{ setsid env -u BASH_ENV bash ${FOLDER}/start "$PROJECT_REPO" "$PROJECT_BRANCH" "$GIT_NAME" "$GITHUB_NOREPLY_EMAIL" "$GITHUB_ACTOR" "$BASH_ENV" "\${PROJECT_HOLD:-0}" < /dev/null > ${LOG} 2>&1 & }`;
}

export function projectEnv({ repo, branch, author }: Project) {
  return {
    PROJECT_REPO: repo,
    PROJECT_BRANCH: branch,
    GIT_NAME: author.name,
    // The names Amp's machines have, which setup scripts look for.
    GITHUB_NOREPLY_EMAIL: author.email,
    GITHUB_ACTOR: author.login,
  };
}

const PLATFORM_TAG =
  /<(?=\/?(?:agents_md|project|persistent_mode|added-connectors|skills|secrets|owner-instructions|shared|personal|senders?|mention|voice)[\s/>])/gi;
const quoted = (text: string) => text.replaceAll(PLATFORM_TAG, "&lt;");

export function projectText(
  { repo, branch, agentsMd, skills }: Project,
  problem: string | undefined,
): string {
  return [
    `Your project is the GitHub repository ${quoted(repo)}, branch ${quoted(branch)}. The sandbox prepares your working directory before your first command: it checks out the project, runs .agents/setup on a fresh checkout and .agents/resume on each start if present. The log is in ${LOG}. Commits are by your owner unless you set another author.`,
    problem === undefined
      ? ""
      : `Preparing the machine went wrong: ${quoted(problem)}. Read the log, and mention it to your owner if it matters to the task.`,
    skills.length === 0
      ? ""
      : `The repository has skills for some tasks in .agents/skills: ${skills.map(quoted).join(", ")}. Read a skill's SKILL.md before doing what it is about.`,
    agentsMd === undefined
      ? ""
      : `Its AGENTS.md, as it was when you started:\n<agents_md>\n${quoted(agentsMd.trim())}\n</agents_md>`,
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}
