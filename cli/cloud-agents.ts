#!/usr/bin/env node
import { randomBytes, randomUUID } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { JsonObject } from "@earendil-works/pi-durable";
import { ADDRESS_PARTS } from "../src/addresses.ts";
import { askLines, askView, isAskView } from "../src/ask-view.ts";
import { parseWorkspaceChanges } from "../src/changes.ts";
import { formatError, isJsonObject, isJsonValue } from "../src/parse.ts";
import type { JsonValue } from "../src/parse.ts";
import { moveLine, moveOf } from "../clients/pi-roam/shared/whose-move.ts";
import { formatFleetTree } from "../src/protocol.ts";
import { asTable, parseQueryResult, SESSIONS_SCHEMA } from "../src/session-query.ts";
import type { AgentRecord, AgentRunState } from "../src/protocol.ts";
import { normalizeRunnerId } from "../src/runner-protocol.ts";
import { isSandboxProvider } from "../src/sandbox-provider.ts";
import { isSandboxSize, NO_SUCH_SIZE } from "../src/sandbox-size.ts";
import type { SandboxSize } from "../src/sandbox-size.ts";
import type { SandboxProvider } from "../src/sandbox-provider.ts";
import { parseSharing } from "../src/sharing.ts";
import type { Sharing } from "../src/sharing.ts";
import { runOutboundRunner } from "./runner.ts";
import { runnerOptions } from "./runner-options.ts";
import { login } from "./login.ts";
import { runMcpInstall } from "./mcp-install.ts";
import { runMcpStdio } from "./mcp.ts";
import {
  runDeploy,
  runDoctor,
  runInit,
  runModels,
  validateKeyProvider,
  validateLoginProvider,
} from "./onboard.ts";
import { runPair, runSessions } from "./pair.ts";
import { readCard, readSecretFromStdin, readSecretValue } from "./secrets.ts";
import { runShell } from "./shell.ts";

function writeAtomicSecretFile(targetPath: string, content: string): void {
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (existsSync(targetPath) && lstatSync(targetPath).isSymbolicLink()) {
    throw new Error(`Refusing to write secret file through symlink: ${targetPath}`);
  }
  const tmpPath = join(
    dir,
    `.${basename(targetPath)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`,
  );
  const flags =
    fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let fd: number | undefined;
  try {
    fd = openSync(tmpPath, flags, 0o600);
    writeFileSync(fd, content, "utf8");
    closeSync(fd);
    fd = undefined;
    renameSync(tmpPath, targetPath);
  } catch (error: unknown) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Best-effort close on error.
      }
    }
    try {
      unlinkSync(tmpPath);
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw error;
  }
}

const configDir = () =>
  process.env["CLOUD_AGENTS_CONFIG_DIR"] || join(homedir(), ".config", "cloud-agents");
const configFile = () => join(configDir(), "config.json");
const runnersDir = () => join(configDir(), "runners");

type Config = { url: string; token: string };
type StartAgentPayload = {
  task: string;
  network?: string;
  profile?: string;
  name?: string;
  model?: string;
  speed?: string;
  thinking?: string;
  target?: string;
  sandboxProvider?: SandboxProvider;
  sandboxSize?: SandboxSize;
  cwd?: string;
  repo?: string;
  project?: string;
  allowedDomains?: Array<string>;
};
type RegisterRunnerPayload = {
  id: string;
  name?: string;
  defaultCwd?: string;
};
type CreateUserPayload = {
  owner: string;
  displayName?: string;
  email?: string;
  slackUserId?: string;
  role?: "admin" | "member";
};
type CreateTokenPayload = {
  owner?: string;
  label?: string;
};

const USAGE = `cloud-agents <command>

  doctor [--json]               Check Node, Docker, Wrangler, Cloudflare account, .env and CLI config
  init --account <id> --owner <handle> [--backup-profile-key <path>] [--subdomain <sub>] [--force]
                                Write .env, generate 0600 .secrets.local and save 0600 CLI config (prints no secrets)
  deploy [--first]              Run preflight checks, deploy with .secrets.local (deleted on success), and verify
  models [--json]               List configured model providers and available models
  config <url> [--token-file <path> | --token-stdin | --token-cmd "<cmd>"]
                                Save the Worker URL and API token (prompts hidden on a TTY; avoid passing raw tokens in argv)
  pair [--open] [--qr] [--label N] [--revoke-all]
                                Mint a 10-minute single-use browser/phone pairing link, 8-char code and QR
  sessions [ls] | revoke <id|--all>
                                List or revoke paired browser sessions
  whoami                        Show the authenticated owner, role, email and linked Slack ID
  users                         List users (admin only)
  users add <owner> [--name N] [--email E|""] [--slack U...|""] [--admin]
                                Create or update a user (admin only). Who signs in to the page with --email is
                                this user; Cloudflare Access must admit it too. "" clears the email or Slack ID
  workspace                     Show the members and how new agents are shared
  workspace sharing private|view|prompt
                                Choose how new agents are shared (admin only)
  projects                      List your projects: named groups of agents, with or without a repository
  projects add <name> [--repo owner/name] [--sharing private|view|prompt] [--sandbox-size auto|2gb|3gb|4gb|6gb|8gb|16gb]
                                Make a project. Agents started in it start in its repository
  projects set <name> [--name N] [--repo owner/name|none] [--sharing private|view|prompt|default] [--sandbox-size auto|2gb|3gb|4gb|6gb|8gb|16gb]
                                Change one. A sharing also shares the agents in it now; default lets new ones
                                follow the workspace again
  projects rm <name>            Remove one. Its agents stay as they are, in no project
  mv <agent> <project|none>     Put an agent, with the agents it started, in a project. They are then shared
                                as a new agent there would be
  users disable <owner>         Disable a user and revoke their tokens (admin only)
  tokens [--owner O]            List API tokens (hashes only, never raw secrets)
  tokens create [--owner O] [--label L]
                                Create a bearer token (raw token printed once)
  tokens revoke <id>            Revoke a bearer token
  login <provider> [--link]     Sign in to a model provider, such as anthropic (Claude), openai-codex (ChatGPT),
                                xai (Grok) or radius.
                                --link signs in to ChatGPT with a link when its codes are switched off
  creds                         List stored provider credentials (no secrets)
  creds push <provider> [--from <auth.json>]
                                Upload one provider's credential from a pi-ai auth.json
                                (default ~/.config/cloud-agents/auth.json, from \`pi-ai login\`)
  creds key <provider> [--value-cmd "<command>"] [--custom]
                                Store a key, such as anthropic or cloudflare-analytics; asks for it when no command prints it
  creds github                  Upload the GitHub token from \`gh auth token\`
  creds rm <provider>           Delete a stored provider credential
  secrets [--repo owner/name]   List your secrets, never their values (--repo: those its agents get)
  secrets set <NAME> [--repo owner/name]... --host <host[/path]>... [--header "<Header: {secret}>" | --basic <user>]
                                Agents can use it but not read it: it is added to their HTTPS requests to these
                                hosts, outside the sandbox (default header "Authorization: Bearer {secret}")
  secrets set <NAME> [--repo owner/name]... --env
                                WARNING: agents get the value itself, in the sandbox's environment. They, and all
                                they run, can read it and leak it. Prefer --host; use this only for a tool that
                                must hold the value
  secrets set <NAME> [--repo owner/name]... (--card [--billing <address name>] | --typed) [--approve | --no-approve]
                                For web forms. Agents can't read it: when typed into a page it is shown as dots and
                                kept out of what the agent reads. Payment cards ask for your approval by default
                                (--no-approve turns it off); text secrets default off (--approve turns it on). --card asks for number,
                                expiry, security code and name, or takes them as JSON; leave the number empty to keep
                                the card. --billing is one of your addresses (details), if not the default. --typed is
                                one line of text, such as a passport number
                                All: without --repo it is for every agent. With several, or another one later, those
                                repositories share it: a change to it is for all of them. The value is asked for, piped in
                                or printed by --value-cmd "<command>". Set again to change the value or the use
  secrets rm <NAME> [--repo owner/name]...
                                Delete a secret. Other repositories that share it keep it
  details                       Show your addresses, phone number and email address, which agents read for forms
  details phone <+44...>        Set your phone number, with its country code
  details email <address>       Set your email address
  details address <name> [--street S] [--unit U] [--city C] [--region R] [--postcode P] [--country C] [--default]
                                Add an address or change the parts given; the first one is the default
  details rm phone|email|<address name>
                                Take one away
  instructions                  Show what new agents are told besides their task
  instructions push <file>      Store your own part, such as an AGENTS.md (an empty file removes it)
  connectors                    List connectors, their state and tool counts
  connectors directory [words]  Services that connect with a sign-in
  connectors add <service> [--account name]
                                Add one of them, or another account there
  connectors add <id> <https://server/mcp> [--auth oauth|bearer] [--access read|write|open] [--description "…"]
                                Add an MCP server of your own. By default it signs in with OAuth, and agents
                                read it freely and ask before they change anything (write)
  approvals [--all]             Tool calls waiting for your approval
  approve <key>                 Let a waiting call run (copy key/agent/task, or a unique prefix)
  refuse <key> [reason...]      Refuse it; the agent sees the reason
  connector-tools               Tools agents are offered (after the read-only filter)
  connect <id> [--key-cmd "<command>"] [--app-id <id> --app-secret-cmd "<command>"]
                                Connect a connector. OAuth ones print a sign-in link;
                                bearer ones read their key from --key-cmd (e.g. a Keychain lookup);
                                Google's go through an app of yours, whose id and secret it takes once
  accounts <id> [add]           The accounts a connector reaches, such as each Gmail account in superhuman;
                                add prints the link to sign in to one more
  disconnect <id>               Remove a connector's sign-in tokens and stored key, and one you added altogether
  sandbox-provider [cloudflare|e2b|sailbox]
                                Show or change your default for new agents. Use creds key e2b or creds key sailbox.
                                E2B and Sailbox use a local HTTP(S) proxy, not direct network access. They support
                                GitHub repositories, domain lists, request and environment secrets, the knowledge
                                base, shell, files, Pi, terminal, backups and pause. Older offline agents stay offline.
                                Both include built-in skill files and instructions. Some document and browser
                                tools need installation or Cloudflare.
                                Use Cloudflare for desktop, Chrome profiles, previews, routing through paired
                                runners or Antigravity. A missing key or incompatible start falls back to
                                Cloudflare by default; an explicit choice fails instead.
  start [--name N] [--model provider/model] [--speed standard|fast|ultrafast] [--thinking level|persistent] [--project name] [--repo owner/name[@branch]] [--target sandbox|runner:<id>] [--sandbox-provider cloudflare|e2b|sailbox] [--sandbox-size auto|2gb|3gb|4gb|6gb|8gb|16gb] [--cwd dir] [--allow-domain host]... [--no-internet] [--network on|off|runner-id] [--profile name] [--wait] <task...>
                                Start an agent; prints its id. In a project it starts in the project's repository
  profiles [create|delete <name>] List, create or delete saved Chrome profiles
  profile <agent> [name|--none] Show or choose a profile while the sandbox is stopped
  network <agent> [on|off|runner-id] Show or change web routing for a sandbox
  runners                       List your paired outbound runners (online/offline)
  runners add <id> [--name N] [--cwd dir] [--save | --print-token]
                                Register a paired runner and save its 0600 credentials locally (pass --print-token to echo it instead)
  runners revoke <id>           Revoke a runner and sever its connection
  runner start <id> [--token rnr_...] [--cwd dir] [--share-network]
                                Run the outbound Mac/Rex runner daemon on this machine
  jobs                          List scheduled jobs: their last run, next run and hours this month
  jobs push <file.json>         Create or update the jobs in a file ({ "<name>": { ... } }); leaves others alone
  jobs show <name>              A job's settings and its recent runs
  jobs run|stop <name>          Start a run now, or stop the one that is running
  jobs log <name> [runId]       A run's log (default: the one running, or the last)
  jobs rm <name>                Delete a job and its history, leaving any watch in place
  jobs watch <file.json>        Watch the enabled jobs in a file without changing or starting them
  jobs unwatch <name>           Retire a watch, leaving the job alone
  jobs watches                  Show the last check and any outstanding alerts
  setups                        Repositories whose setup is kept for new agents, and since when
  setups rm <owner/name>        Forget one, so that the next agent sets it up on a clean machine
  egress [agentId] [--limit N]  Show sandbox HTTP/HTTPS and CONNECT egress log, at least its newest 2000
                                entries. Requests that went through to package registries, agents' own test
                                copies or Chrome's background services, and GETs of images, scripts, styles,
                                fonts and map tiles, are left out
  ls [--all] [--shared]         List agents as a fleet tree (--all includes archived ones, --shared those other
                                members shared with the workspace)
  share <id> private|view|prompt
                                Share an agent and those it started with the workspace: to read it, or to send
                                it messages too, which it then works on as you and at your cost
  status <id>                   Busy state, sandbox, failures and spend
  log <id>                      The transcript
  diff <id>                     What the agent changed in its workspace; never wakes its sandbox
  sql "<query>"                 Query every transcript of your agents with SQLite SQL; without a query, the tables
  shell <id>                    Open a terminal in the agent's sandbox, waking it
  send [--queue] [--wait] [--request-id ID] <id> <text...>
                                Steer by default; --queue waits until the run ends. Use - for stdin.
                                Repeat --request-id for a retry of the same message.
                                For send and start put options first; -- ends options.
  wait <id> <operationId>       Wait for one operation to settle
  abort <id>                    Interrupt this run; keep schedules, watches and sandbox
  stop [--tree] <id>            Abort, end schedules and watches, close portals and stop the sandbox (--tree includes children)
  watches <id> [--stop <url>]   What wakes the agent on GitHub, or end one of these
  schedules <id> [--stop|--run|--pause|--resume <schedule>]
                                What the agent does later or repeatedly; end one, have it run now, or let it rest and go on
  archive <id>                  Hide an agent and its children; a new message brings one back, without its files after a week
  restore <id>                  Bring an archived agent and its children back
  checkpoint-sandbox <id>       Save the agent's /workspace to R2 and container snapshot now
  test-copy-login <worker>      Give a test copy made by scripts/test-copy.sh the model sign-in, from its folder
  use-previous-backup <id>      Start the agent's next container from the backup before the latest (again: undo)
  stop-sandbox <id>             Save and stop the agent's container now
  files                         List files stored in R2
  download <fileId> [outPath]   Download a file from R2 (prints to stdout if outPath omitted)
  slack-config [--bot-token-cmd "<cmd>"] [--signing-secret-cmd "<cmd>"]
                                Store Slack Bot token & signing secret (prompts hidden on a TTY; --bot-token / --signing-secret still accepted)
  mcp [--read-only] [--no-approvals] [--repo <dir>]
                                Run the local stdio MCP server for coding agents
  mcp install [--detect] [--client claude|codex|cursor|pi|antigravity] [--dry-run]
                                Configure local MCP clients (writes zero tokens)
`;

export async function main(argv: Array<string>): Promise<void> {
  const [command, ...rest] = argv;
  switch (command) {
    case "mcp": {
      if (rest[0] === "install") {
        runMcpInstall(rest.slice(1), join(import.meta.dirname, ".."));
        return;
      }
      await runMcpStdio(rest);
      return;
    }
    case "doctor": {
      const report = await runDoctor(rest);
      if (!report.ok) {
        process.exitCode = 1;
      }
      return;
    }
    case "init": {
      await runInit(rest);
      return;
    }
    case "deploy": {
      await runDeploy(rest);
      return;
    }
    case "models": {
      await runModels(rest, apiObject);
      return;
    }
    case "config": {
      const tokenFile = option(rest, "--token-file");
      const tokenCmd = option(rest, "--token-cmd");
      const tokenStdin = flag(rest, "--token-stdin");
      checkArgs(rest, 2);
      const [url, positionalToken] = rest;
      if (!url) {
        throw new Error(
          'usage: cloud-agents config <url> [--token-file <path> | --token-stdin | --token-cmd "<command>"]',
        );
      }
      const sources = [
        positionalToken !== undefined,
        tokenFile !== undefined,
        tokenCmd !== undefined,
        tokenStdin,
      ].filter(Boolean).length;
      if (sources > 1) {
        throw new Error(
          "Provide the token via one method: --token-file, --token-stdin, --token-cmd, hidden prompt, or positional <token>.",
        );
      }
      let token: string | undefined;
      if (positionalToken !== undefined) {
        token = positionalToken;
      } else if (tokenFile !== undefined) {
        token = readFileSync(tokenFile, "utf8").replace(/[\r\n]+$/, "");
      } else if (tokenStdin) {
        token = await readSecretFromStdin();
      } else {
        token = await readSecretValue("API_TOKEN", tokenCmd);
      }
      if (!token) {
        throw new Error("No API token provided.");
      }
      const file = configFile();
      writeAtomicSecretFile(file, JSON.stringify({ url: url.replace(/\/$/, ""), token }, null, 2));
      console.log(`Saved ${file}`);
      return;
    }
    case "pair": {
      await runPair(rest, { apiObject });
      return;
    }
    case "sessions": {
      await runSessions(rest, { apiObject, apiArray });
      return;
    }
    case "whoami": {
      checkArgs(rest);
      const me = await apiObject("GET", "/whoami");
      console.log(
        `${String(me["owner"])}\trole=${String(me["role"])}\tname=${String(me["displayName"])}\temail=${String(me["email"] ?? "-")}\tslack=${String(me["slackUserId"] ?? "-")}`,
      );
      return;
    }
    case "workspace": {
      checkArgs(rest, 2);
      if (rest[0] === "sharing") {
        await api("PUT", "/workspace", { sharing: sharingOf(rest[1]) });
      } else if (rest[0] !== undefined) {
        throw new Error(USAGE);
      }
      const workspace = await apiObject("GET", "/workspace");
      console.log(`New agents: ${String(workspace["sharing"])}`);
      const members = Array.isArray(workspace["members"]) ? workspace["members"] : [];
      for (const member of members.filter(isJsonObject)) {
        if (member["role"] === undefined) {
          console.log(String(member["displayName"]));
          continue;
        }
        console.log(
          `${String(member["owner"])}\t[${member["disabled"] === true ? "disabled" : "active"} ${String(member["role"])}]\t${String(member["displayName"])}\temail=${String(member["email"] ?? "-")}`,
        );
      }
      return;
    }
    case "projects": {
      const verb = rest[0];
      if (verb === undefined) {
        for (const project of await projects()) {
          console.log(
            `${String(project["name"])}\t${String(project["repo"] ?? "-")}\t${String(project["sharing"] ?? "as the workspace")}\t${String(project["agents"])} ${project["agents"] === 1 ? "agent" : "agents"}${typeof project["sandboxSize"] === "string" ? `\t${project["sandboxSize"]} sandboxes` : ""}`,
          );
        }
        return;
      }
      if (verb === "rm") {
        const name = single(rest.slice(1));
        await api("DELETE", `/projects/${await projectId(name)}`);
        console.log(`removed ${name}`);
        return;
      }
      if (verb !== "add" && verb !== "set") {
        throw new Error(USAGE);
      }
      const repo = option(rest, "--repo");
      const sharing = option(rest, "--sharing");
      const sandboxSize = option(rest, "--sandbox-size");
      const newName = verb === "set" ? option(rest, "--name") : undefined;
      const name = single(rest.slice(1));
      const change = {
        ...(verb === "add" && { name }),
        ...(verb === "set" && newName !== undefined && { name: newName }),
        ...(repo !== undefined && { repo: repo === "none" ? null : repo }),
        ...(sharing !== undefined && {
          sharing: sharing === "default" ? null : sharingOf(sharing),
        }),
        ...(sandboxSize !== undefined && {
          sandboxSize: sandboxSize === "auto" ? null : sandboxSize,
        }),
      };
      const project =
        verb === "add"
          ? await apiObject("POST", "/projects", change)
          : await apiObject("PUT", `/projects/${await projectId(name)}`, change);
      const changed = Array.isArray(project["changedAgents"]) ? project["changedAgents"].length : 0;
      console.log(
        `${String(project["name"])}\t${String(project["repo"] ?? "-")}\t${String(project["sharing"] ?? "as the workspace")}${changed > 0 ? `\t${changed} agent${changed === 1 ? "" : "s"} shared so now` : ""}`,
      );
      return;
    }
    case "mv": {
      checkArgs(rest, 2);
      const to = need(rest[1]);
      const destination = to === "none" ? undefined : await findProject(to);
      const moved = await apiObject("POST", `/agents/${need(rest[0])}/project`, {
        project: destination?.["id"] ?? null,
      });
      const count = Array.isArray(moved["agents"]) ? moved["agents"].length : 1;
      console.log(
        `${count} agent${count === 1 ? "" : "s"} in ${String(destination?.["name"] ?? "none")}, ${String(moved["sharing"])}`,
      );
      return;
    }
    case "share": {
      checkArgs(rest, 2);
      const id = need(rest[0]);
      const shared = await apiObject("POST", `/agents/${id}/sharing`, {
        sharing: sharingOf(rest[1]),
      });
      const count = Array.isArray(shared["agents"]) ? shared["agents"].length : 1;
      console.log(`${String(shared["sharing"])}: ${count} agent${count === 1 ? "" : "s"}`);
      return;
    }
    case "users": {
      if (rest[0] === "add") {
        const name = option(rest, "--name");
        const email = option(rest, "--email");
        const slackUserId = option(rest, "--slack");
        const admin = flag(rest, "--admin");
        const owner = single(rest.slice(1));
        const payload: CreateUserPayload = { owner };
        if (name) {
          payload.displayName = name;
        }
        if (email !== undefined) {
          payload.email = email;
        }
        if (slackUserId !== undefined) {
          payload.slackUserId = slackUserId;
        }
        if (admin) {
          payload.role = "admin";
        }
        const created = await apiObject("POST", "/users", payload);
        console.log(
          `${String(created["owner"])}\t${String(created["role"])}\t${String(created["displayName"])}\temail=${String(created["email"] ?? "-")}\tslack=${String(created["slackUserId"] ?? "-")}`,
        );
        return;
      }
      if (rest[0] === "disable") {
        const owner = single(rest.slice(1));
        const updated = await apiObject("DELETE", `/users/${encodeURIComponent(owner)}`);
        console.log(`Disabled ${String(updated["owner"])}`);
        return;
      }
      checkArgs(rest);
      for (const u of await apiArray("GET", "/users")) {
        const state = typeof u["disabledAt"] === "number" ? "disabled" : "active";
        console.log(
          `${String(u["owner"])}\t[${state} ${String(u["role"])}]\t${String(u["displayName"])}\temail=${String(u["email"] ?? "-")}\tslack=${String(u["slackUserId"] ?? "-")}`,
        );
      }
      return;
    }
    case "tokens": {
      if (rest[0] === "create") {
        const owner = option(rest, "--owner");
        const label = option(rest, "--label");
        checkArgs(rest, 1);
        const payload: CreateTokenPayload = {};
        if (owner) {
          payload.owner = owner;
        }
        if (label) {
          payload.label = label;
        }
        const created = await apiObject("POST", "/tokens", payload);
        const rec = isJsonObject(created["record"]) ? created["record"] : {};
        console.log(
          `id=${String(rec["id"])}\towner=${String(rec["owner"])}\tlabel=${String(rec["label"])}`,
        );
        console.log(`token=${String(created["token"])}`);
        console.log("(save this token now; it will not be shown again)");
        return;
      }
      if (rest[0] === "revoke") {
        const id = single(rest.slice(1));
        await apiObject("DELETE", `/tokens/${encodeURIComponent(id)}`);
        console.log(`Revoked token ${id}`);
        return;
      }
      const owner = option(rest, "--owner");
      checkArgs(rest);
      const query = owner ? `?owner=${encodeURIComponent(owner)}` : "";
      for (const t of await apiArray("GET", `/tokens${query}`)) {
        const state = typeof t["revokedAt"] === "number" ? "revoked" : "active";
        const lastUsed =
          typeof t["lastUsedAt"] === "number"
            ? new Date(t["lastUsedAt"]).toISOString().slice(0, 16)
            : "never";
        console.log(
          `${String(t["id"])}\t[${state}]\towner=${String(t["owner"])}\tlabel=${String(t["label"])}\tlastUsed=${lastUsed}`,
        );
      }
      return;
    }
    case "login": {
      const link = flag(rest, "--link");
      const provider = validateLoginProvider(single(rest));
      await login(apiObject, provider, link ? "browser" : undefined);
      return;
    }
    case "creds": {
      if (rest[0] === "push") {
        const from = option(rest, "--from") ?? join(configDir(), "auth.json");
        const provider = single(rest.slice(1));
        const parsed: unknown = JSON.parse(readFileSync(from, "utf8"));
        if (!isJsonObject(parsed)) {
          throw new Error(`Invalid auth file ${from}`);
        }
        const credential = parsed[provider];
        if (!isJsonObject(credential)) {
          throw new Error(`No ${provider} credential in ${from}`);
        }
        await api("PUT", `/credentials/${provider}`, credential);
        console.log(`Uploaded ${provider} (${String(credential["type"])})`);
        return;
      }
      if (rest[0] === "rm") {
        const provider = single(rest.slice(1));
        await api("DELETE", `/credentials/${provider}`);
        console.log(`Deleted ${provider}`);
        return;
      }
      if (rest[0] === "key") {
        const command = option(rest, "--value-cmd");
        const custom = flag(rest, "--custom");
        const provider = validateKeyProvider(single(rest.slice(1)), { custom });
        const key = await readSecretValue(provider, command);
        if (key === undefined) {
          throw new Error(`No value given for ${provider}`);
        }
        await api("PUT", `/credentials/${provider}`, { type: "api_key", key });
        console.log(`Uploaded ${provider} (api_key)`);
        return;
      }
      if (rest[0] === "github") {
        checkArgs(rest, 1);
        const { execFileSync } = await import("node:child_process");
        const key = execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
        await api("PUT", "/credentials/github", { type: "api_key", key });
        console.log("Uploaded github (api_key)");
        return;
      }
      checkArgs(rest);
      const rows = await apiArray("GET", "/credentials");
      for (const c of rows) {
        const expiry =
          typeof c["expires"] === "number"
            ? `, expires ${new Date(c["expires"]).toISOString()}`
            : "";
        console.log(`${String(c["provider"])}\t${String(c["type"])}${expiry}`);
      }
      return;
    }
    case "details":
      await detailsCommand(rest);
      return;
    case "secrets":
      await secretsCommand(rest);
      return;
    case "instructions": {
      if (rest[0] === "push") {
        const file = single(rest.slice(1));
        await api("PUT", "/instructions", { text: readFileSync(file, "utf8") });
        console.log(`${new Date().toISOString()} Stored ${file}`);
        return;
      }
      checkArgs(rest);
      const kept = await apiObject("GET", "/instructions");
      for (const part of ["shared", "personal"]) {
        console.log(`--- ${part}\n${String(kept[part] ?? "(none)").trim()}\n`);
      }
      return;
    }
    case "connectors": {
      if (rest[0] === "directory") {
        const { services, closed } = await apiObject("GET", "/connectors/directory");
        const words = rest.slice(1).join(" ").toLowerCase();
        for (const one of [services, closed].flat()) {
          const line = isJsonObject(one)
            ? `${String(one["id"] ?? "-")}\t${String(one["name"])}\t${String(one["about"] ?? one["why"])}`
            : "";
          if (line.toLowerCase().includes(words)) {
            console.log(line);
          }
        }
        return;
      }
      if (rest[0] === "add" && !(rest[2] ?? "").startsWith("https:")) {
        const account = option(rest, "--account");
        const service = single(rest.slice(1));
        const slug = account?.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-");
        const id = slug === undefined ? service : `${service}-${slug}`;
        await apiObject("PUT", `/connectors/${id}`, { service, ...optional("account", account) });
        console.log(`Added ${id}. Connect it: cloud-agents connect ${id}`);
        return;
      }
      if (rest[0] === "add") {
        const auth = option(rest, "--auth");
        const access = option(rest, "--access");
        const description = option(rest, "--description");
        checkArgs(rest, 3);
        const added = await apiObject("PUT", `/connectors/${need(rest[1])}`, {
          url: need(rest[2]),
          ...optional("auth", auth),
          ...optional("access", access),
          ...optional("description", description),
        });
        console.log(
          `Added ${String(added["id"])} (${String(added["access"])}). Connect it: cloud-agents connect ${String(added["id"])}`,
        );
        return;
      }
      checkArgs(rest);
      for (const c of await apiArray("GET", "/connectors")) {
        const failure = typeof c["error"] === "string" ? `\t${c["error"]}` : "";
        const authSuffix = typeof c["authUrl"] === "string" ? `\tsign in: ${c["authUrl"]}` : "";
        console.log(
          `${String(c["id"])}\t${String(c["state"])}\t${String(c["offered"])}/${String(c["tools"])} tools offered, ${String(c["approval"])} need approval${failure}${authSuffix}`,
        );
      }
      return;
    }
    case "approvals": {
      const all = flag(rest, "--all");
      checkArgs(rest);
      const rows = await apiArray("GET", `/approvals${all ? "?all=1" : ""}`);
      if (rows.length === 0) {
        console.log("Nothing waiting.");
      }
      for (const a of rows) {
        const decision = isJsonObject(a["decision"]) ? a["decision"] : undefined;
        const until =
          typeof a["until"] === "number" ? new Date(a["until"]).toISOString() : "unknown";
        const view = isAskView(a["view"])
          ? a["view"]
          : askView(
              String(a["tool"]),
              isJsonObject(a["arguments"]) ? a["arguments"] : {},
              isJsonObject(a["draft"]) ? a["draft"] : undefined,
            );
        const state =
          typeof a["withdrawnAt"] === "number"
            ? "withdrawn"
            : decision
              ? (decision["allow"] === true ? "approved" : "refused") +
                (typeof a["deliveredAt"] === "number" ? "" : ", not yet delivered")
              : typeof a["until"] === "number" && a["until"] <= Date.now()
                ? "expired"
                : `waiting until ${until}`;
        const call = `${String(a["key"]).slice(0, 8)}/${String(a["agentId"])}/${String(a["taskId"])}`;
        const why = view.why === undefined ? "" : `${view.why}\n`;
        console.log(`${call}\t${view.title}\t${state}\n${why}${askLines(view)}\n`);
      }
      return;
    }
    case "approve":
    case "refuse": {
      const [call, ...reason] = rest;
      checkArgs(command === "approve" ? rest : rest.slice(0, 1), 1);
      const [key, agentId, taskId, ...extra] = need(call).split("/");
      if (extra.length || (agentId !== undefined && (!agentId || !taskId))) {
        throw new Error("Copy key/agent/task from cloud-agents approvals");
      }
      const result = await apiObject("POST", `/approvals/${encodeURIComponent(need(key))}`, {
        agentId,
        taskId,
        allow: command === "approve",
        reason: reason.join(" "),
      });
      console.log(
        `${String(result["tool"])}: ${command === "approve" ? "approved" : "refused"} (${String(result["delivered"])})`,
      );
      return;
    }
    case "connector-tools": {
      checkArgs(rest);
      const tools = await api("GET", "/connectors/tools");
      if (Array.isArray(tools)) {
        for (const t of tools) {
          console.log(String(t));
        }
      }
      return;
    }
    case "connect": {
      const keyCommand = option(rest, "--key-cmd");
      const appId = option(rest, "--app-id");
      const appSecret = option(rest, "--app-secret-cmd");
      const id = single(rest);
      if (Boolean(appId) !== Boolean(appSecret)) {
        throw new Error("Use --app-id and --app-secret-cmd together");
      }
      const result = await apiObject("POST", `/connectors/${id}`, {
        ...(keyCommand && { key: await printed(keyCommand) }),
        ...(appId && {
          app: { id: appId, secret: await printed(need(appSecret)) },
        }),
      });
      if (isJsonObject(result["needsApp"])) {
        const { name, setup, redirectUri } = result["needsApp"];
        console.log(
          `${String(name)} needs an app of yours. Make it at ${String(setup)}\nwith the redirect URI ${String(redirectUri)}, then run this again with --app-id and --app-secret-cmd.`,
        );
        return;
      }
      const errorSuffix = typeof result["error"] === "string" ? ` (${result["error"]})` : "";
      console.log(`${id}: ${String(result["state"])}${errorSuffix}`);
      if (typeof result["authUrl"] === "string") {
        console.log(`Sign in: ${result["authUrl"]}`);
      }
      return;
    }
    case "accounts": {
      checkArgs(rest, rest[1] === "add" ? 2 : 1);
      const path = `/connectors/${need(rest[0])}/accounts`;
      if (rest[1] === "add") {
        console.log(`Sign in: ${String((await apiObject("POST", path))["authUrl"])}`);
        return;
      }
      for (const account of await apiArray("GET", path)) {
        console.log(
          `${String(account["email"])}${account["isDefault"] === true ? "\t(default)" : ""}`,
        );
      }
      return;
    }
    case "disconnect": {
      const id = single(rest);
      const result = await apiObject("DELETE", `/connectors/${id}`);
      console.log(`${id}: ${result["removed"] === true ? "removed" : "was not connected"}`);
      return;
    }
    case "sandbox-provider": {
      const provider = rest[0];
      if (rest.length > 1 || (provider !== undefined && !isSandboxProvider(provider))) {
        throw new Error("usage: cloud-agents sandbox-provider [cloudflare|e2b|sailbox]");
      }
      const settings = await (provider === undefined
        ? apiObject("GET", "/sandbox-provider")
        : apiObject("PUT", "/sandbox-provider", { provider }));
      console.log(
        `${String(settings["provider"])}\tE2B key: ${settings["hasKey"] === true ? "configured" : "missing"}\tSailbox key: ${settings["hasSailboxKey"] === true ? "configured" : "missing"}`,
      );
      return;
    }
    case "start": {
      const { options, words } = messageArgs(rest, ["--no-internet", "--wait"]);
      const name = option(options, "--name");
      const model = option(options, "--model");
      const speed = option(options, "--speed");
      const thinking = option(options, "--thinking");
      const target = option(options, "--target");
      const sandboxProvider = option(options, "--sandbox-provider");
      const sandboxSize = option(options, "--sandbox-size");
      const cwd = option(options, "--cwd");
      const repo = option(options, "--repo");
      const project = option(options, "--project");
      const allowDomains = repeatedOption(options, "--allow-domain");
      const profile = option(options, "--profile");
      const network = option(options, "--network");
      const noInternet = flag(options, "--no-internet");
      const wait = flag(options, "--wait");
      checkOptions(options);
      const task = words.join(" ");
      if (task.trim() === "") {
        throw new Error(
          "usage: cloud-agents start [--name N] [--model M] [--speed standard|fast|ultrafast] [--thinking level|persistent] [--project name] [--repo owner/name[@branch]] [--target sandbox|runner:<id>] [--sandbox-provider cloudflare|e2b|sailbox] [--sandbox-size auto|2gb|3gb|4gb|6gb|8gb|16gb] [--cwd dir] [--allow-domain host]... [--no-internet] [--network on|off|runner-id] [--profile name] [--wait] <task...>",
        );
      }
      const payload: StartAgentPayload = { task, network, profile, speed, thinking };
      if (name) {
        payload.name = name;
      }
      if (model) {
        const { models } = await apiObject("GET", "/models");
        if (!Array.isArray(models) || !models.some((m) => isJsonObject(m) && m["id"] === model)) {
          throw new Error(`No such model available: ${model}`);
        }
        payload.model = model;
      }
      if (sandboxProvider !== undefined) {
        if (!isSandboxProvider(sandboxProvider)) {
          throw new Error("--sandbox-provider must be cloudflare, e2b or sailbox");
        }
        payload.sandboxProvider = sandboxProvider;
      }
      if (sandboxSize !== undefined) {
        if (!isSandboxSize(sandboxSize)) {
          throw new Error(NO_SUCH_SIZE);
        }
        payload.sandboxSize = sandboxSize;
      }
      if (target) {
        payload.target = target;
      }
      if (cwd) {
        payload.cwd = cwd;
      }
      if (repo) {
        payload.repo = repo;
      }
      if (project) {
        payload.project = await projectId(project);
      }
      if (noInternet) {
        payload.allowedDomains = [];
      } else if (allowDomains.length > 0) {
        payload.allowedDomains = allowDomains;
      }
      const agent = await apiObject("POST", "/agents", payload);
      const id = String(agent["id"]);
      console.log(`${id}\t${String(agent["name"])}\t${String(agent["model"])}`);
      if (wait) {
        await waitFor(id, String(agent["operationId"]));
      }
      return;
    }
    case "profiles": {
      checkArgs(rest, rest[0] === "list" ? 1 : 2);
      if (rest[0] === "create") {
        console.log((await apiObject("POST", "/profiles", { name: need(rest[1]) }))["name"]);
      } else if (rest[0] === "delete") {
        console.log(
          (await apiObject("DELETE", `/profiles/${encodeURIComponent(need(rest[1]))}`))["deleted"],
        );
      } else if (!rest.length || rest[0] === "list") {
        for (const row of await apiArray("GET", "/profiles")) {
          console.log(row["name"]);
        }
      } else {
        throw new Error("usage: cloud-agents profiles [create|delete <name>]");
      }
      return;
    }
    case "profile": {
      const none = flag(rest, "--none");
      checkArgs(rest, none ? 1 : 2);
      const path = `/agents/${encodeURIComponent(need(rest[0]))}/profile`;
      const profile = none ? null : rest[1];
      const current = await (profile === undefined
        ? apiObject("GET", path)
        : apiObject("PUT", path, { profile }));
      console.log(current["profile"] ?? "No profile");
      return;
    }
    case "network": {
      checkArgs(rest, 2);
      const path = `/agents/${encodeURIComponent(need(rest[0]))}/network`;
      const route = rest[1];
      console.log(
        JSON.stringify(
          await (route === undefined ? apiObject("GET", path) : apiObject("PUT", path, { route })),
        ),
      );
      return;
    }
    case "runners": {
      if (rest[0] === "add") {
        const name = option(rest, "--name");
        const cwd = option(rest, "--cwd");
        const save = flag(rest, "--save");
        const printToken = flag(rest, "--print-token");
        if (save && printToken) {
          throw new Error("Choose either --save (default) or --print-token, not both");
        }
        const id = normalizeRunnerId(single(rest.slice(1)));
        const payload: RegisterRunnerPayload = { id };
        if (name) {
          payload.name = name;
        }
        if (cwd) {
          payload.defaultCwd = cwd;
        }
        const cfg = loadConfig();
        const res = await apiObject("POST", "/runners", payload, cfg);
        const { runner, token } = res;
        if (!isJsonObject(runner) || runner["id"] !== id || typeof token !== "string" || !token) {
          throw new Error("Invalid runner registration from the Worker");
        }
        if (printToken) {
          console.log(`id=${id}\tname=${String(runner["name"] ?? id)}`);
          console.log(`token=${token}`);
          console.log(
            "(save this token now; omit --print-token to store in ~/.config/cloud-agents/runners/)",
          );
        } else {
          const runners = runnersDir();
          const runnerFile = join(runners, `${id}.json`);
          writeAtomicSecretFile(
            runnerFile,
            JSON.stringify({ url: cfg.url, id, token, cwd: cwd ?? process.cwd() }, null, 2),
          );
          console.log(`Registered runner ${id} and saved credentials to ${runnerFile}`);
        }
        return;
      }
      if (rest[0] === "revoke") {
        const id = normalizeRunnerId(single(rest.slice(1)));
        await apiObject("DELETE", `/runners/${encodeURIComponent(id)}`);
        console.log(`Revoked runner ${id}`);
        return;
      }
      checkArgs(rest);
      const rows = await apiArray("GET", "/runners");
      if (rows.length === 0) {
        console.log("No runners paired.");
        return;
      }
      for (const r of rows) {
        const state =
          typeof r["revokedAt"] === "number"
            ? "revoked"
            : r["online"] === true
              ? "online"
              : typeof r["problem"] === "string"
                ? `not working: ${r["problem"]}`
                : "offline";
        const host = typeof r["hostname"] === "string" ? r["hostname"] : "-";
        const platform = typeof r["platform"] === "string" ? r["platform"] : "-";
        const caps = Array.isArray(r["capabilities"]) ? r["capabilities"].join(",") : "";
        console.log(
          `${String(r["id"])}\t[${state}]\t${host}\t${platform}${caps ? `\t(${caps})` : ""}\t${String(r["name"])}`,
        );
      }
      return;
    }
    case "runner": {
      if (rest[0] !== "start") {
        throw new Error(
          "usage: cloud-agents runner start <id> [--token rnr_...] [--cwd dir] [--share-network]",
        );
      }
      const token = option(rest, "--token");
      const cwd = option(rest, "--cwd");
      const shareNetwork = flag(rest, "--share-network");
      const id = normalizeRunnerId(single(rest.slice(1)));
      await runOutboundRunner(
        runnerOptions(configDir(), { id, token, cwd, shareNetwork }, () => loadConfig().url),
      );
      return;
    }
    case "jobs":
      await jobsCommand(rest);
      return;
    case "ls": {
      const asked = [
        ...(flag(rest, "--all") ? ["all=1"] : []),
        ...(flag(rest, "--shared") ? ["shared=1"] : []),
      ];
      checkArgs(rest);
      const rows = (
        await apiArray("GET", `/agents${asked.length > 0 ? "?" : ""}${asked.join("&")}`)
      ).map(toCliAgentRecord);
      for (const { agent: a, depth } of formatFleetTree(rows)) {
        const indent = "  ".repeat(depth);
        const created = new Date(a.createdAt).toISOString().slice(0, 16);
        const facts = [
          a.archivedAt === undefined ? "" : " archived",
          a.sandbox ? " sandbox" : "",
          a.usageCost > 0 ? ` $${a.usageCost.toFixed(2)} at API prices` : "",
        ].join("");
        const shared =
          a.access !== undefined
            ? ` ${a.owner}'s, to ${a.access}`
            : a.sharing !== undefined
              ? ` shared to ${a.sharing}`
              : "";
        console.log(
          `${indent}${a.id}\t[${a.status}${facts}${shared}]\t${created}\t${a.model}\t${a.name}\n${indent}  ${moveLine(moveOf(a))}`,
        );
      }
      return;
    }
    case "status":
      console.log(JSON.stringify(await api("GET", `/agents/${single(rest)}`), null, 2));
      return;
    case "log": {
      for (const line of await apiArray("GET", `/agents/${single(rest)}/transcript`)) {
        const at = typeof line["at"] === "number" ? ` ${new Date(line["at"]).toISOString()}` : "";
        console.log(`\n[${String(line["role"])}${at}]\n${String(line["text"])}`);
      }
      return;
    }
    case "shell": {
      const { url, token } = loadConfig();
      return process.exit(await runShell(url, token, single(rest)));
    }
    case "sql": {
      const query = rest.join(" ");
      if (query.trim() === "") {
        console.log(SESSIONS_SCHEMA);
        return;
      }
      const result = await apiObject("POST", "/sessions/sql", { query });
      console.log(asTable(parseQueryResult(result)));
      const notCopied = result["notCopied"];
      if (Array.isArray(notCopied) && notCopied.length > 0) {
        console.error(`Could not copy the newest entries of: ${notCopied.join(", ")}`);
      }
      return;
    }
    case "diff": {
      const changes = await apiObject("GET", `/agents/${single(rest)}/changes`);
      if (changes["state"] === "none" || changes["state"] === "runner") {
        console.log(
          changes["state"] === "none"
            ? "Nothing recorded yet."
            : "This agent works on a runner; look at its files there.",
        );
        return;
      }
      const { repos, more } = parseWorkspaceChanges(JSON.stringify(changes), 0);
      for (const repo of repos) {
        for (const file of repo.files) {
          const path = repo.path === "" ? file.path : `${repo.path}/${file.path}`;
          console.log(`\n${file.status} ${path}  +${file.additions} -${file.deletions}`);
          console.log(
            file.patch ??
              (file.binary
                ? "(binary)"
                : file.omitted
                  ? "(too long to show)"
                  : "(no text changes)"),
          );
        }
      }
      if (more > 0) {
        console.log(`\n${more} more changed files are not listed.`);
      }
      return;
    }
    case "send": {
      const {
        options,
        words: [id, ...words],
      } = messageArgs(rest, ["--queue", "--wait", "--steer"], ["--request-id"]);
      const requestId = option(options, "--request-id") ?? randomUUID();
      const queue = flag(options, "--queue");
      if (flag(options, "--steer") && queue) {
        throw new Error("Choose --queue or --steer");
      }
      const steer = !queue;
      const wait = flag(options, "--wait");
      checkOptions(options);
      const agentId = need(id);
      const text =
        words.length === 1 && words[0] === "-" ? readFileSync(0, "utf8") : words.join(" ");
      if (!text.trim()) {
        throw new Error("Give a message or use - to read it from stdin");
      }
      const result = await apiObject("POST", `/agents/${agentId}/messages`, {
        text,
        steer,
        id: `cli:${requestId}`,
      }).catch((error: unknown) => {
        throw new Error(
          `${formatError(error)}. To retry this message, use send --request-id ${requestId} with the same options, agent and text.`,
        );
      });
      const operationId = String(result["operationId"]);
      console.log(operationId);
      if (wait) {
        await waitFor(agentId, operationId);
      }
      return;
    }
    case "wait":
      checkArgs(rest, 2);
      await waitFor(need(rest[0]), need(rest[1]));
      return;
    case "abort":
      console.log(JSON.stringify(await api("POST", `/agents/${single(rest)}/abort`)));
      return;
    case "stop": {
      const tree = flag(rest, "--tree");
      console.log(JSON.stringify(await api("POST", `/agents/${single(rest)}/stop`, { tree })));
      return;
    }
    case "watches": {
      const stop = option(rest, "--stop");
      const path = `/agents/${single(rest)}/watches`;
      if (stop !== undefined) {
        console.log(JSON.stringify(await api("POST", path, { stop })));
        return;
      }
      for (const watch of await apiArray("GET", path)) {
        console.log(isJsonObject(watch) ? watch["url"] : watch);
      }
      return;
    }
    case "schedules": {
      const asked = ["stop", "run", "pause", "resume"].flatMap((name) => {
        const schedule = option(rest, `--${name}`);
        return schedule === undefined ? [] : [[name, schedule] as const];
      });
      if (asked.length > 1) {
        throw new Error("Choose one of --stop, --run, --pause or --resume");
      }
      const path = `/agents/${single(rest)}/schedules`;
      const answer =
        asked.length === 0
          ? await api("GET", path)
          : await api("POST", path, Object.fromEntries(asked));
      console.log(JSON.stringify(answer, null, 2));
      return;
    }
    case "setups": {
      checkArgs(rest, rest[0] === "rm" ? 2 : 0);
      const answer =
        rest[0] === "rm"
          ? await api("DELETE", `/setups/${need(rest[1])}`)
          : await api("GET", "/setups");
      console.log(JSON.stringify(answer, null, 2));
      return;
    }
    case "archive":
    case "restore":
      console.log(JSON.stringify(await api("POST", `/agents/${single(rest)}/${command}`)));
      return;
    case "checkpoint-sandbox":
      console.log(
        JSON.stringify(await api("POST", `/agents/${single(rest)}/checkpoint-sandbox`), null, 2),
      );
      return;
    case "test-copy-login": {
      const worker = single(rest);
      const file = `.test-copy-${worker.replace(/^cloud-agents-test-/, "")}.env`;
      const token = /^API_TOKEN=(.+)$/m.exec(readFileSync(file, "utf8"))?.[1];
      console.log(
        JSON.stringify(await api("POST", `/test-copies/${worker}/model-login`, { token })),
      );
      return;
    }
    case "use-previous-backup":
      console.log(
        JSON.stringify(await api("POST", `/agents/${single(rest)}/use-previous-backup`), null, 2),
      );
      return;
    case "stop-sandbox":
      console.log(JSON.stringify(await api("POST", `/agents/${single(rest)}/stop-sandbox`)));
      return;
    case "egress": {
      const limit = option(rest, "--limit") ?? "100";
      checkArgs(rest, 1);
      const [agentId] = rest;
      const path =
        agentId !== undefined
          ? `/agents/${agentId}/egress?limit=${encodeURIComponent(limit)}`
          : `/egress?limit=${encodeURIComponent(limit)}`;
      const rows = await apiArray("GET", path);
      if (rows.length === 0) {
        console.log("No egress events logged.");
        return;
      }
      for (const e of rows) {
        const ts =
          typeof e["ts"] === "number" ? new Date(e["ts"]).toISOString().slice(11, 19) : "??:??:??";
        const verdict = e["allowed"] === true ? "ALLOW" : "BLOCK";
        const bytes = typeof e["bytes"] === "number" ? ` ${String(e["bytes"])} bytes` : "";
        const cred = typeof e["credential"] === "string" ? ` [auth:${e["credential"]}]` : "";
        console.log(
          `${ts}\t${verdict}\t${String(e["status"])}\t${String(e["method"])}\t${String(e["scheme"])}://${String(e["host"])}${String(e["path"])}${cred}${bytes}\t(${String(e["durationMs"])}ms)\tagent:${String(e["agentId"]).slice(0, 8)}`,
        );
      }
      return;
    }
    case "slack-config": {
      const botTokenArg = option(rest, "--bot-token");
      const botTokenCmd = option(rest, "--bot-token-cmd");
      const signingSecretArg = option(rest, "--signing-secret");
      const signingSecretCmd = option(rest, "--signing-secret-cmd");
      checkArgs(rest);
      if (botTokenArg !== undefined && botTokenCmd !== undefined) {
        throw new Error("Use either --bot-token or --bot-token-cmd, not both");
      }
      if (signingSecretArg !== undefined && signingSecretCmd !== undefined) {
        throw new Error("Use either --signing-secret or --signing-secret-cmd, not both");
      }
      let botToken =
        botTokenArg ??
        (botTokenCmd !== undefined ? await readSecretValue("slack-bot", botTokenCmd) : undefined);
      let signingSecret =
        signingSecretArg ??
        (signingSecretCmd !== undefined
          ? await readSecretValue("slack-signing-secret", signingSecretCmd)
          : undefined);
      if (
        botTokenArg === undefined &&
        botTokenCmd === undefined &&
        signingSecretArg === undefined &&
        signingSecretCmd === undefined
      ) {
        if (!process.stdin.isTTY) {
          throw new Error(
            'usage: cloud-agents slack-config [--bot-token-cmd "<command>"] [--signing-secret-cmd "<command>"] (or run in a terminal for hidden prompts)',
          );
        }
        botToken = await readSecretValue("slack-bot", undefined);
        signingSecret = await readSecretValue("slack-signing-secret", undefined);
      }
      if (!botToken && !signingSecret) {
        throw new Error("No Slack bot token or signing secret given.");
      }
      if (botToken) {
        await api("PUT", "/credentials/slack-bot", { type: "api_key", key: botToken });
        console.log("Uploaded slack-bot token");
      }
      if (signingSecret) {
        await api("PUT", "/credentials/slack-signing-secret", {
          type: "api_key",
          key: signingSecret,
        });
        console.log("Uploaded slack-signing-secret");
      }
      return;
    }
    case "files": {
      checkArgs(rest);
      const rows = await apiArray("GET", "/files");
      if (rows.length === 0) {
        console.log("No files.");
        return;
      }
      for (const f of rows) {
        const created =
          typeof f["createdAt"] === "number"
            ? new Date(f["createdAt"]).toISOString().slice(0, 16)
            : "unknown";
        console.log(
          `${String(f["id"])}\t${created}\t${String(f["size"])}B\t${String(f["name"])}\tfrom ${String(f["agentId"])}`,
        );
      }
      return;
    }
    case "download": {
      checkArgs(rest, 2);
      const [fileId, outPath] = rest;
      const config = loadConfig();
      const response = await fetch(`${config.url}/files/${need(fileId)}`, {
        headers: { authorization: `Bearer ${config.token}` },
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) {
        throw new Error(`GET /files/${fileId}: ${response.status} ${await response.text()}`);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (outPath) {
        writeFileSync(outPath, bytes);
        console.log(`Saved ${bytes.byteLength} bytes to ${outPath}`);
      } else {
        process.stdout.write(bytes);
      }
      return;
    }
    default:
      process.stdout.write(USAGE);
      if (command !== undefined && command !== "help" && command !== "--help") {
        process.exitCode = 1;
      }
  }
}

/** The stored addresses as the API gives them. */
async function savedAddresses(): Promise<Array<JsonObject>> {
  const { addresses } = await apiObject("GET", "/details");
  return Array.isArray(addresses) ? addresses.filter(isJsonObject) : [];
}

const isNamed = (name: string) => (one: JsonObject) =>
  String(one["name"]).toLowerCase() === name.toLowerCase();

async function addressNamed(name: string): Promise<string> {
  const found = (await savedAddresses()).find(isNamed(name));
  if (found === undefined) {
    throw new Error(`You have no address ${name}. See: cloud-agents details`);
  }
  return String(found["id"]);
}

async function detailsCommand(args: Array<string>): Promise<void> {
  const isAddress = args[0] === "address";
  const isDefault = isAddress && flag(args, "--default");
  const parts: Record<string, string> = {};
  if (isAddress) {
    for (const part of Object.keys(ADDRESS_PARTS)) {
      const value = option(args, `--${part}`);
      if (value !== undefined) {
        parts[part] = value;
      }
    }
  }
  checkArgs(args, 2);
  const [action, name] = args;
  let change: JsonObject | undefined;
  if (action === "phone" || action === "email") {
    change = { [action]: need(name) };
  } else if (action === "rm" && (name === "phone" || name === "email")) {
    change = { [name]: "" };
  } else if (action === "rm" || action === "address") {
    const addresses = await savedAddresses();
    const found = addresses.find(isNamed(need(name)));
    const rest = addresses.filter((one) => one !== found);
    if (action === "rm") {
      if (found === undefined) {
        throw new Error(`You have no address ${name}. See: cloud-agents details`);
      }
      change = { addresses: rest };
    } else {
      const before = isJsonObject(found?.["address"]) ? found["address"] : {};
      const saved: JsonObject = {
        id: found?.["id"] ?? randomUUID(),
        name: found?.["name"] ?? need(name),
        address: { ...before, ...parts },
      };
      change = {
        addresses: isDefault
          ? [saved, ...rest]
          : found === undefined
            ? [...addresses, saved]
            : addresses.map((one) => (one === found ? saved : one)),
      };
    }
  } else if (action !== undefined) {
    throw new Error("usage: cloud-agents details [phone|email|address|rm ...]");
  }
  const details =
    change === undefined
      ? await apiObject("GET", "/details")
      : await apiObject("PUT", "/details", change);
  const { addresses, phone, email } = details;
  console.log(`phone\t${isJsonObject(phone) ? String(phone["international"]) : "-"}`);
  console.log(`email\t${typeof email === "string" ? email : "-"}`);
  for (const [at, one] of (Array.isArray(addresses) ? addresses : []).entries()) {
    if (isJsonObject(one) && isJsonObject(one["address"])) {
      const line = Object.values(one["address"]).map(String).join(", ");
      console.log(`${String(one["name"])}${at === 0 ? " (default)" : ""}\t${line}`);
    }
  }
}

async function secretsCommand(args: Array<string>): Promise<void> {
  const repos = repeatedOption(args, "--repo");
  if (repos.some((repo) => repo.trim() === "")) {
    throw new Error("--repo is empty. Leave it out for a secret every agent gets.");
  }
  const action = args[0];
  const query =
    repos.length === 0
      ? ""
      : `?${new URLSearchParams(repos.map((repo) => ["repo", repo])).toString()}`;
  if (action === undefined) {
    const secrets = await apiArray("GET", `/secrets${query}`);
    if (secrets.length === 0) {
      console.log("No secrets.");
    }
    for (const secret of secrets) {
      console.log(describeSecret(secret));
    }
    return;
  }
  if (action === "rm") {
    const name = single(args.slice(1));
    await api("DELETE", `/secrets/${encodeURIComponent(name)}${query}`);
    console.log(`Deleted ${name}`);
    return;
  }
  const command = option(args, "--value-cmd");
  const hosts = repeatedOption(args, "--host");
  const header = option(args, "--header");
  const basicUser = option(args, "--basic");
  const isEnv = flag(args, "--env");
  const isCard = flag(args, "--card");
  const isText = flag(args, "--typed");
  const isApprove = flag(args, "--approve");
  const isNoApprove = flag(args, "--no-approve");
  const billing = option(args, "--billing");
  const name = single(args.slice(1));
  const isProxy = hosts.length > 0;
  const isTyped = isCard || isText;
  if (
    action !== "set" ||
    (header !== undefined && basicUser !== undefined) ||
    [isEnv, isProxy, isCard, isText].filter(Boolean).length > 1 ||
    (!isProxy && (header !== undefined || basicUser !== undefined)) ||
    (!isCard && billing !== undefined) ||
    (isApprove && isNoApprove) ||
    (!isTyped && (isApprove || isNoApprove))
  ) {
    throw new Error(
      'usage: cloud-agents secrets set <NAME> [--repo owner/name]... (--host <host[/path]>... [--header "<Header: {secret}>" | --basic <user>] | --env | --card [--billing <address name>] | --typed) [--approve | --no-approve] [--value-cmd "<command>"]',
    );
  }
  const approve = isApprove ? true : isNoApprove ? false : undefined;
  const secret = await apiObject("PUT", `/secrets/${encodeURIComponent(name)}${query}`, {
    value: isCard ? await readCard(name, command) : await readSecretValue(name, command),
    use: isEnv
      ? { kind: "env" }
      : isCard
        ? {
            kind: "typed",
            form: "card",
            billing: billing && (await addressNamed(billing)),
            ...(approve !== undefined && { approve }),
          }
        : isText
          ? { kind: "typed", form: "text", ...(approve !== undefined && { approve }) }
          : isProxy
            ? { kind: "proxy", hosts, header, basicUser }
            : undefined,
  });
  console.log(`Saved\t${describeSecret(secret)}`);
}

function describeSecret(secret: JsonObject): string {
  const { repos } = secret;
  return [
    String(secret["name"]),
    Array.isArray(repos) ? repos.join(", ") : "every agent",
    String(secret["how"]),
    minuteOf(secret["updatedAt"]),
  ].join("\t");
}

async function jobsCommand(args: Array<string>): Promise<void> {
  const [action, target, runId] = args;
  checkArgs(args, action === "log" ? 3 : action === "watches" ? 1 : 2);
  if (action === undefined) {
    for (const job of await apiArray("GET", "/jobs")) {
      console.log(describeJob(job));
    }
    return;
  }
  if (action === "watches" || action === "unwatch") {
    const watches =
      action === "watches"
        ? await api("GET", "/job-watches")
        : await api("DELETE", `/job-watches/${encodeURIComponent(need(target))}`);
    console.log(JSON.stringify(watches, null, 2));
    return;
  }
  if (action === "push" || action === "watch") {
    const parsed: unknown = JSON.parse(readFileSync(need(target), "utf8"));
    if (!isJsonObject(parsed)) {
      throw new Error("The file must hold a JSON object of jobs by name");
    }
    if (action === "watch") {
      const names = Object.entries(parsed).flatMap(([name, spec]) => {
        if (
          !isJsonObject(spec) ||
          (spec["enabled"] !== undefined && typeof spec["enabled"] !== "boolean")
        ) {
          throw new Error(`${name}: invalid job or enabled flag`);
        }
        return spec["enabled"] === true ? [name] : [];
      });
      for (const name of names) {
        await api("PUT", `/job-watches/${encodeURIComponent(name)}`);
        console.log(`Watching ${name}`);
      }
      return;
    }
    for (const [name, spec] of Object.entries(parsed)) {
      console.log(describeJob(await apiObject("PUT", `/jobs/${encodeURIComponent(name)}`, spec)));
    }
    return;
  }
  const path = `/jobs/${encodeURIComponent(need(target))}`;
  switch (action) {
    case "show":
      console.log(JSON.stringify(await api("GET", path), null, 2));
      return;
    case "run":
    case "stop":
      console.log(JSON.stringify(await api("POST", `${path}/${action}`)));
      return;
    case "rm":
      console.log(JSON.stringify(await api("DELETE", path)));
      return;
    case "log": {
      const { url, token } = loadConfig();
      const query = runId === undefined ? "" : `?run=${encodeURIComponent(runId)}`;
      const response = await fetch(`${url}${path}/log${query}`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) {
        throw new Error(`GET ${path}/log: ${response.status} ${await response.text()}`);
      }
      process.stdout.write(new Uint8Array(await response.arrayBuffer()));
      return;
    }
    default:
      throw new Error(
        "usage: cloud-agents jobs [push|show|run|stop|log|rm|watch|unwatch|watches] ...",
      );
  }
}

function minuteOf(value: unknown): string {
  return typeof value === "number" ? new Date(value).toISOString().slice(0, 16) : "-";
}

function describeJob(job: JsonObject): string {
  const spec = isJsonObject(job["spec"]) ? job["spec"] : {};
  const [last] = Array.isArray(job["runs"]) ? job["runs"].filter(isJsonObject) : [];
  const minutes =
    typeof last?.["endedAt"] === "number" && typeof last["startedAt"] === "number"
      ? ` in ${((last["endedAt"] - last["startedAt"]) / 60_000).toFixed(0)}m`
      : "";
  return [
    String(spec["name"]),
    job["deleting"] === true
      ? "deleting"
      : isJsonObject(job["running"])
        ? "running"
        : spec["enabled"] === true
          ? "on"
          : "off",
    last === undefined
      ? "never ran"
      : `last ${String(last["outcome"])} ${minuteOf(last["startedAt"])}${minutes}`,
    `next ${minuteOf(job["nextRunAt"])}`,
    `${Number(job["hoursThisMonth"]).toFixed(1)}/${String(spec["maxHoursPerMonth"])}h this month`,
  ].join("\t");
}

async function waitFor(id: string, operationId: string): Promise<void> {
  let last = "";
  for (;;) {
    const poll = () =>
      apiObject("GET", `/agents/${id}/wait/${encodeURIComponent(operationId)}?timeout=25000`);
    // agent-default (not a user rule): 2026-12-28 — a second long poll after a broken connection.
    const result = await poll().catch((error: unknown) => {
      if (!(
        error instanceof TypeError ||
        (error instanceof DOMException && error.name === "TimeoutError")
      )) {
        throw error;
      }
      console.error(`Lost the connection. Retrying wait ${id} ${operationId}.`);
      return poll();
    });
    if (result["status"] === "running") {
      const progress = await apiObject("GET", `/agents/${id}`)
        .then((status) =>
          status["pendingApprovals"]
            ? "Waiting for approval. See cloud-agents approvals."
            : `Still waiting: ${String(status["status"] ?? "running")}`,
        )
        .catch((error: unknown) => `Still waiting. Status unavailable: ${formatError(error)}`);
      if (last !== progress) {
        console.error(progress);
        last = progress;
      }
      continue;
    }
    if (result["status"] === "done") {
      console.log(`\n${typeof result["text"] === "string" ? result["text"] : ""}`);
    } else {
      process.exitCode = 1;
      console.error(
        `\nunanswered: ${String(result["reason"] ?? "unknown")} (see \`cloud-agents status ${id}\`)`,
      );
    }
    return;
  }
}

async function api(
  method: string,
  path: string,
  body?: unknown,
  config = loadConfig(),
): Promise<JsonValue | undefined> {
  const headers = new Headers({ authorization: `Bearer ${config.token}` });
  const init: RequestInit = { method, headers, signal: AbortSignal.timeout(60_000) };
  if (body !== undefined) {
    headers.set("content-type", "application/json");
    init.body = JSON.stringify(body);
  }
  const response = await fetch(`${config.url}${path}`, init);
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = text === "" ? undefined : JSON.parse(text);
  } catch {
    throw new Error(
      `${method} ${path}: HTTP ${response.status}, expected JSON from the Worker. Check the configured URL and sign-in.`,
    );
  }
  if (!response.ok && response.status !== 202) {
    const errorText =
      isJsonObject(parsed) && typeof parsed["error"] === "string" ? parsed["error"] : text;
    throw new Error(`${method} ${path}: ${response.status} ${errorText}`);
  }
  if (parsed === undefined) {
    return undefined;
  }
  if (!isJsonValue(parsed)) {
    throw new Error(`${method} ${path}: invalid JSON response`);
  }
  return parsed;
}

async function apiObject(
  method: string,
  path: string,
  body?: unknown,
  config?: Config,
): Promise<JsonObject> {
  const value = await api(method, path, body, config);
  if (!isJsonObject(value)) {
    throw new Error(`${method} ${path}: expected JSON object`);
  }
  return value;
}

async function apiArray(method: string, path: string): Promise<Array<JsonObject>> {
  const value = await api(method, path);
  if (!Array.isArray(value)) {
    throw new Error(`${method} ${path}: expected JSON array`);
  }
  return value.filter(isJsonObject);
}

function loadConfig(): Config {
  const url = process.env["CLOUD_AGENTS_URL"];
  const token = process.env["CLOUD_AGENTS_TOKEN"];
  if (url && token) {
    return { url: url.replace(/\/$/, ""), token };
  }
  if (url !== undefined || token !== undefined) {
    throw new Error(
      "Set both CLOUD_AGENTS_URL and CLOUD_AGENTS_TOKEN, or unset both to use the saved config",
    );
  }
  const file = configFile();
  if (!existsSync(file)) {
    throw new Error("Not configured: run `cloud-agents config <url>`");
  }
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (
    !isJsonObject(parsed) ||
    typeof parsed["url"] !== "string" ||
    typeof parsed["token"] !== "string"
  ) {
    throw new Error(`Invalid config in ${file}`);
  }
  return { url: parsed["url"], token: parsed["token"] };
}

function messageArgs(args: Array<string>, flags: Array<string>, sendOptions?: Array<string>) {
  let at = 0;
  while (args[at]?.startsWith("--")) {
    const name = need(args[at]);
    if (name === "--") {
      return { options: args.slice(0, at), words: args.slice(at + 1) };
    }
    if (flags.includes(name)) {
      at++;
    } else {
      if (!args[at + 1] || args[at + 1]?.startsWith("--")) {
        throw new Error(`${name} needs a value`);
      }
      at += 2;
    }
  }
  const words = args.slice(at);
  if (sendOptions !== undefined) {
    const misplaced = words.find((word) => flags.includes(word) || sendOptions.includes(word));
    if (misplaced !== undefined) {
      throw new Error(
        `Put ${misplaced} before the agent id, or put -- before the agent id to send it as text.`,
      );
    }
  }
  return { options: args.slice(0, at), words };
}

function checkOptions(options: Array<string>) {
  if (options.length) {
    throw new Error(`Unknown or repeated option ${options[0]}`);
  }
}

function option(args: Array<string>, name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) {
    return undefined;
  }
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${name} needs a value`);
  }
  args.splice(index, 2);
  return value;
}

function repeatedOption(args: Array<string>, name: string): Array<string> {
  const values: Array<string> = [];
  for (;;) {
    const value = option(args, name);
    if (value === undefined) {
      return values;
    }
    values.push(value);
  }
}

function flag(args: Array<string>, name: string): boolean {
  const index = args.indexOf(name);
  if (index === -1) {
    return false;
  }
  args.splice(index, 1);
  return true;
}

function checkArgs(args: Array<string>, max = 0): void {
  checkOptions(args.filter((arg) => arg.startsWith("--")));
  if (args.length > max) {
    throw new Error("Unexpected argument. Put quotes around a value with spaces.");
  }
}

function single(args: Array<string>): string {
  checkArgs(args, 1);
  return need(args[0]);
}

function toCliAgentRecord(row: JsonObject): AgentRecord {
  const status = row["status"];
  const parsedStatus: AgentRunState =
    status === "running" ||
    status === "waiting_approval" ||
    status === "idle" ||
    status === "failed" ||
    status === "stopped"
      ? status
      : "idle";
  const record: AgentRecord = {
    id: String(row["id"] ?? ""),
    owner: String(row["owner"] ?? ""),
    requester: String(row["requester"] ?? row["owner"] ?? ""),
    name: String(row["name"] ?? ""),
    task: String(row["task"] ?? ""),
    model: String(row["model"] ?? ""),
    createdAt: typeof row["createdAt"] === "number" ? row["createdAt"] : 0,
    status: parsedStatus,
    sandbox: row["sandbox"] === true,
    pendingApprovals: typeof row["pendingApprovals"] === "number" ? row["pendingApprovals"] : 0,
    usageInput: typeof row["usageInput"] === "number" ? row["usageInput"] : 0,
    usageOutput: typeof row["usageOutput"] === "number" ? row["usageOutput"] : 0,
    usageCost: typeof row["usageCost"] === "number" ? row["usageCost"] : 0,
    updatedAt: typeof row["updatedAt"] === "number" ? row["updatedAt"] : 0,
  };
  if (typeof row["parentId"] === "string") {
    record.parentId = row["parentId"];
  }
  const need = row["needsYou"];
  if (need === "approval" || need === "question" || need === "failure") {
    record.needsYou = need;
  }
  if (typeof row["activity"] === "string") {
    record.activity = row["activity"];
  }
  if (typeof row["archivedAt"] === "number") {
    record.archivedAt = row["archivedAt"];
  }
  const sharing = parseSharing(row["sharing"]);
  if (sharing !== undefined && sharing !== "private") {
    record.sharing = sharing;
  }
  if (row["access"] === "view" || row["access"] === "prompt") {
    record.access = row["access"];
  }
  return record;
}

/** `{ [name]: value }` when there is a value, to spread into a request. */
function optional(name: string, value: string | undefined): Record<string, string> {
  return value === undefined ? {} : { [name]: value };
}

async function projects(): Promise<Array<JsonObject>> {
  const listed = (await apiObject("GET", "/projects"))["projects"];
  return Array.isArray(listed) ? listed.filter(isJsonObject) : [];
}

/** The id of the project with this name, however it is written, or with this id. */
async function projectId(name: string): Promise<string> {
  return String((await findProject(name))["id"]);
}

async function findProject(name: string): Promise<JsonObject> {
  const found = (await projects()).find(
    (project) =>
      project["id"] === name || String(project["name"]).toLowerCase() === name.toLowerCase(),
  );
  if (found === undefined) {
    throw new Error(`You have no project ${name}. See them with: cloud-agents projects`);
  }
  return found;
}

function sharingOf(value: string | undefined): Sharing {
  const sharing = parseSharing(value);
  if (sharing === undefined) {
    throw new Error("Say how to share: private, view or prompt");
  }
  return sharing;
}

function need(value: string | undefined): string {
  if (!value) {
    throw new Error("missing argument");
  }
  return value;
}

async function printed(shellCommand: string): Promise<string> {
  const { execSync } = await import("node:child_process");
  return execSync(shellCommand, { encoding: "utf8" }).trim();
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
    if (process.argv[2] === "runner") {
      // The socket of a dead connection would keep the process.
      process.exit();
    }
  } catch (error: unknown) {
    console.error(formatError(error));
    process.exit(1);
  }
}
