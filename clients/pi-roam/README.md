# Cloud agents

A Pi Roam plugin that fronts a [cloud-agents](https://github.com/tmustier/cloud-agents) Worker: durable Pi agents on
Cloudflare. Open your Pi on this Mac or from your phone (Radius remote access) and start, prompt, steer, stop and
approve cloud agents.

## What it adds

- **Cloud agents** (kind `tmustier.cloud.connection`): one per Pi, at Global. It keeps the Worker's address, the API
  token in Pi's vault, and the last agent and approval lists.
- **The Cloud agents app** (`?app=tmustier.cloud.agents`) and an **Agents** link in the title bar of every page.
- **The agents:** a sidebar beside the open agent on a wide window, the first screen on a phone. Agents stand under
  the agent that started them, and folding a parent keeps its children's approvals, runs and failures visible on it.
  Those that need you come first, then those at work, then the rest by the day they started. Search finds agents by
  name or task, archived ones too. Refreshed every 5 s while shown.
- **The Cloud machine** (kind `tmustier.cloud.machine`): in the coding app, choose **Choose a folder… → Cloud → Scratch
  folder** and the session runs in its own agent on Cloudflare, in Pi's own chat. It keeps working while this Pi is off.
  Where a session runs is settled when it first starts; choosing another machine later does not move it. Files,
  Changes and Terminals beside the chat show its sandbox, waking it if it sleeps. Archiving
  or restoring the session does the same to its agent. Models need a provider the Worker has a sign-in for.
- **New agent:** a message box for the task, and a model (those already in use are offered, or type one).
- **One agent:** a live chat. Answers appear as they are written. What the agent did between two answers is one
  line that opens to its tool calls, their output and diffs; a running command shows its latest output. Messages sent during a run queue or steer it. Stop ends the run
  from the message box, or the agent and the agents it started from the header's menu. Its approvals are in the chat.
- **Changes:** a button in the header counts the lines the agent changed in its workspace and opens their diffs,
  beside the chat or over it on a phone. They follow the agent while it works and stay readable while its sandbox sleeps.
- **Terminal:** a shell in the agent's sandbox, waking it if it sleeps, beside the chat or over it on a phone. It keeps
  running for 15 minutes after you leave, and shows in one window at a time. Needs Use.
- **Archive:** hides an agent and the agents it started, once none of them is running. They wait under **Archived** at
  the end of the list; Restore, or a new message, brings them back.
- **Watches:** what an agent waits for on GitHub, under its message box in Agents and in the coding app, each with a link
  and a cross that ends it. An eye in the list marks agents that wait.
- **Schedules:** what an agent does later or repeatedly, beside its watches. Press one for its script, its next run and
  how the last went; the cross ends it. A calendar in the list marks agents that have one.
- **Approvals:** gated tool calls with their arguments, Approve or Refuse; also under the box for a new agent.

## Who may do what

| Role at the connection | Can |
| --- | --- |
| Viewer | see agents, transcripts and approvals; refresh |
| Participant | also start, prompt, steer, abort, stop, archive and decide approvals |
| Admin (people) | also set the Worker address and token |

## Set up

1. Install into a running Pi: `pi-roam plugin install ~/projects/cloud-agents/clients/pi-roam`.
2. Open **Agents** in the title bar, then **Use the cloud-agents CLI's sign-in** (reads
   `~/.config/cloud-agents/config.json` on the Pi's machine) or type the Worker address and an API token.

## Develop

Pi Roam is not on npm yet: `package.json` points `@earendil-works/pi-roam` and its workspace packages at tarballs in
`pi-roam-release`, a folder beside this repository, packed from the installed Pi Roam
(`~/Library/Application Support/Pi/Install/current/node_modules/@earendil-works/*`). After a Pi Roam upgrade, pack
them again, `npm install --ignore-scripts`, then `pi-roam restart`.

```sh
npm run check   # tsc, Biome, pi-roam plugin check
npm test        # the connection against a stand-in Worker and vault
pi-roam apply   # load a change into the running Pi
```

After a change to `package.json`, its version included, Pi asks for an install and a restart. Removing the plugin
source and installing it again does the same without a restart; the connection stays.

`timeline.ts` is a copy of the Worker's `src/timeline.ts`; change that one, then copy it here. From the repository's
root, `npm run check:clients` compares them and runs both commands above.

The Worker needs `GET /agents/:id/stream`, `GET /agents/:id/entries`, `GET /agents/:id/changes`,
`GET /agents/:id/machine` and `POST /agents/:id/archive`, so deploy it before updating this plugin.
