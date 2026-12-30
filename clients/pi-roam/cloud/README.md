# Cloud agents

A Pi Roam plugin that fronts a [cloud-agents](../../../README.md) Worker: durable Pi agents on
Cloudflare. Open your Pi on your computer or from your phone (via remote access) and start, prompt, steer, stop and
approve cloud agents.

## What it adds

This plugin draws nothing in an app's layout. What it adds is said through what Pi already has, so every screen made
for Pi shows it: the coding app, a plugin's own inbox or grid, an app of yours.

- **Cloud agents** (kind `tmustier.cloud.connection`): one per Pi, at Global. It keeps the Worker's address, the API
  token in Pi's vault, and the last agent and approval lists. Its form is under **Settings**.
- **A machine called Cloud** among Pi's machines. A session started on it runs in its own agent on Cloudflare, in
  Pi's own chat, and keeps working while this Pi is off. A folder `/cloud/<owner>/<name>` starts it in one of your
  GitHub repositories, with a copy of its own. Where a session runs is settled when it first starts; choosing another
  machine later does not move it. Files, Changes and Terminals beside the chat show its sandbox, waking it if it
  sleeps. Models need a provider the Worker has a sign-in for.
- **Every agent as a Pi session**, wherever it was started. Pi connects to an agent while its session is open or the
  agent works, and lets go five minutes after, as it does with its own sessions; the list stays current from the
  Worker's list, read every minute. Archiving or restoring the session does the same to its agent and children. A
  busy family stays in the list. Deleting a session only removes the Pi copy; its agent can appear again on the next
  refresh. Agents that run on one of your own machines through a runner are not listed.
- **Pi's own requests:** what a cloud agent asks you and the calls that wait for your yes are requests of its
  session, with the forms that answer them. Answer in Pi's Inbox, in the chat, or from any plugin that draws Pi's
  requests; one settled on the web page or in Slack leaves the list. Email approvals show the recipients, subject,
  message and attachments. If the recipient list or text is missing, open the linked chat instead of approving in Pi.
- **The files agents send**, served from this Pi's own address to whoever may use the connection.
- **Read in Pi, read everywhere:** a plugin that shows a cloud session tells the Worker so with `seen`.
- **For agents** (`tmustier__cloud__connection`, behind code mode): a session's agents on this device or another of
  Pi's machines list the cloud agents with what each needs, start one on a task, message it, wait for its answer and
  stop it. Approving a cloud agent's gated call stays a person's.
- **For other plugins** (`tmustier-cloud/contract`, `/contract.web`, `/requests`): the agents with what each needs
  from its owner, their open questions, plans and topics, the approvals, the session that shows each agent, the calls
  that start, message, answer and stop agents, and what a page needs to find a session's agent and draw the calls
  that wait. [docs/extending.md](docs/extending.md) says how, with a whole example.

How cloud agents look in Pi's coding app is a plugin of its own, [Cloud agents in Coding](../cloud-coding/README.md),
built on that contract alone: cards for the agents' tools in the chat, likely replies, watches and schedules under
the message box, "Where it runs" on the start screen, a cloud before a session's name, the desktop and the archive.
Installed from this repository, both come together; switch that one off to keep cloud agents without it.

## Who may do what

| Role at the connection | Can |
| --- | --- |
| Viewer | see agents and approvals; refresh |
| Participant | also start, message and stop agents, answer questions, decide approvals, end watches and schedules, and use the desktop |
| Admin (people) | also set the Worker address and token |

A session's agents have the role their session gives them here, a Participant's at most. Their tools start, message
and stop agents; none decides an approval.

## Set up

1. Install into a running Pi: `pi-roam plugin install <path-to-cloud-agents>/clients/pi-roam`.
2. Open **Settings**, **Cloud agents**, then **Use the cloud-agents CLI's sign-in** (reads
   `~/.config/cloud-agents/config.json` on the Pi's machine) or type the Worker address and an API token.

## Develop

`@earendil-works/pi-roam` comes from npm, pinned to the version the Worker uses. After changing it, run
`npm install --ignore-scripts`, then try a session in Pi.

The commands run in `clients/pi-roam`, for both plugins and what they share:

```sh
npm run check   # tsc, Biome, pi-roam plugin check
npm test        # the connection against a stand-in Worker and vault; the agents' tools on a real Pi server
npm run test:page # approvals, Undo, the question form and likely replies in Chrome (both plugins' parts)
pi-roam apply   # load a change into the running Pi
```

After a change to `package.json`, its version included, Pi asks for an install and a restart. Removing the plugin
source and installing it again does the same without a restart; the connection stays.

Without your own Pi, or without the real agents: `npm run dev:pi` from the repository's root starts a Pi with this
plugin, signed in to a Worker on this machine whose model is a stand-in (the repository's README, "Local
development"). It prints the two things to press the first time. Run it again to load a change.

`../shared/timeline.ts` is a copy of the Worker's `src/timeline.ts`; change that one, then copy it there. From the repository's
root, `npm run check:clients` compares them and runs both commands above.

The Worker needs `GET /sessions/:id/connect`, `GET /repositories` and `POST /agents/:id/archive`, so deploy it before
updating this plugin.
