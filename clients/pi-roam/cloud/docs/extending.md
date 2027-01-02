# Building on Cloud agents

How another plugin, or an agent writing one, shows and drives cloud agents: what this plugin's contract holds, how to
import it, a whole example, and what can't be done yet. Read this before changing how cloud agents look or work in Pi.

## Two ways to change what Pi shows of cloud agents

- **A plugin of your own beside this one** adds to Pi's pages (a group in the rail, a tile on Home, a pane in a
  session, an app) from this plugin's contract. Nothing here changes, and turning yours off undoes it. Start here.
- **The plugins themselves** are a folder source: `clients/pi-roam` of the cloud-agents repository on This device, with
  this plugin in `cloud/` and its look for Pi's coding app in `cloud-coding/`. That look is a plugin like yours: it
  imports only the contract described here, so read it as a second, larger example, and switch it off (`pi-roam plugin
  off tmustier.cloudcoding`) if yours takes its place. Edit `cloud/` for what no second plugin can reach: what a
  session's agent is, what is a request, what the contract holds. See "Changing this plugin" at the end.

## What the contract holds

`tmustier-cloud/contract` exports the kind `ConnectionKind` (`tmustier.cloud.connection`). Pi has one thing of it,
"Cloud agents", at Global. Its members:

| Member | What | Needs |
| --- | --- | --- |
| `agents` | every agent of the Worker, newest first, archived ones too (`AgentRow`, below) | Read |
| `approvals` | the tool calls that wait for a person's yes (`ApprovalRow`) | Read |
| `sessions` | which Pi session shows which agent: `{ session, agent }` | Read |
| `error`, `refreshedAt`, `url`, `hasToken` | why the last read failed, or `""`; when the lists were last read; the Worker | Read |
| `refresh()` | reads the lists again; a failure goes to `error` | Read |
| `list({})` | the same, answering `{ agents }` and throwing on a failure | Read |
| `start({ task, repo?, model?, name? })` | starts an agent; answers `{ agent, session, operation }` | Run agents |
| `send({ agent, text, steer? })` | a message, as the owner's; answers `{ operation }` | Run agents |
| `wait({ agent, operation })` | waits about 15 seconds; answers `{ status, text?, reason? }` (`Outcome`) | Run agents |
| `abort({ agent })` | stops the run under way | Run agents |
| `stop({ agent, tree? })` | stops the agent, its sandbox, schedules and watches | Run agents |
| `answer({ agent, answers })` | answers open questions (a row's `asks`), each `{ id, text }`; answers `{ operation }` | Run agents |
| `skip({ agent, ids })` | closes open questions without an answer | Run agents |
| `fileUrl({ workspace, agent, id, as? })` | an address at this Pi, for an hour, of a file the agent sent (the `fileId` of `send_file`); `as: "page"` frames a web page as a conversation shows it | Run agents |
| `seen({ agent, through })` | marks it read up to entry `through` (a row's `saidThrough`); 0 marks it unread | Run agents |
| `restore({ agent })` | restores an archived agent; answers `{ session }` | Run agents |
| `unwatch`, `unschedule`, `decide`, `agentOf`, `desktop` | what the plugin's own parts use | Run agents |

Read is a Viewer's, Run agents a Participant's. `configure` and `importFromCli` are an Admin's, people only.

A row of `agents`:

| Field | What |
| --- | --- |
| `id`, `name`, `task`, `model` | its id, its title, its first message, `provider/model` |
| `status` | `running`, `idle`, `waiting_approval`, `failed` or `stopped` |
| `activity` | what it does now, or one line on how its last run ended |
| `needsYou` | `question`, `failure` or `approval`; absent when it needs nothing from its owner |
| `replies` | up to three answers its owner is likely to give to its question |
| `asks` | its open questions: `{ id, question, why?, options: [{ label, about?, against?, effect? }], pick?, form? }`; `form` (`secret`, `connect`, `fill`) marks one that only the web page's card can answer |
| `plan` | `{ steps, done }`: what it is doing, the first `done` steps finished |
| `topics` | `{ list: [{ title, state, note? }], at }`: what its conversation is about; `state` is `yours`, `open`, `later` or `done` |
| `unread`, `saidThrough` | its last run ended after its owner last looked; that run's newest entry |
| `pendingApprovals` | how many of its tool calls wait for a yes |
| `repo` | the GitHub repository it started in, `owner/name` |
| `parentId` | the agent that started it |
| `watches`, `schedules` | what it waits for on GitHub or Cloudflare, and when it wakes itself |
| `usageCost` | dollars so far, at list price |
| `createdAt`, `updatedAt`, `archivedAt` | milliseconds since 1970; `updatedAt` is when it last did something |
| `pinned`, `target`, `requestId` | pinned on the web page; `runner:<id>` when it works on a paired machine; the call that started it |
| `owner`, `sharing`, `access` | whose it is; who besides its owner reaches it (`private`, `view`, `prompt`); on another member's agent, what the reader may do (`view`, `prompt`) |

An archived agent has `archivedAt` and usually no session. An agent on a runner has none either. The list is the connected
owner’s agents. The plugin does not request agents shared with that owner by other members.

## What waits for a person: Pi's own requests

A question a cloud agent asks (`ask_owner`) and a tool call that waits for a yes are **requests of the Pi session that
shows the agent**, raised by this plugin's server. So everything in Pi that knows requests has them, with no part of
this plugin on the page: the Inbox and its count, `RequestInbox.actionablePage`, `SessionRequests`, `useRequest`, and
any plugin that builds a list of what waits from those, as an inbox sidebar does.

| Request type | Input | Answer |
| --- | --- | --- |
| `tmustier.cloud.question` (`QuestionRequest`) | `{ agent, id, question, options, pick? }`; the reason is the request's `why` | `{ text }`: an option's label, or other words. A decline skips the question. |
| `tmustier.cloud.approval` (`ApprovalRequest`) | `{ agent, key, task, tool, arguments, createdAt, until }`; `arguments` is JSON | `{ allow, reason? }`. A decline refuses the call, with its `why` as the reason. |

Import them from `tmustier-cloud/requests`. A Participant of the session can answer.

- **Answering one tells the Worker**, through its own routes: at once while a page of Pi is open, and with the
  server's next read of the lists otherwise, a minute at most. Nothing else needs calling.
- **Settled elsewhere** (the web page, Slack, the command line): Pi lets only a person close a request, so an open
  page of theirs declines it with the reason `SETTLED_ELSEWHERE`, which tells the Worker nothing. Until a page is
  open, such a request stays in the list; answering it then is refused by the Worker and changes nothing.
- **Not raised:** questions with a `form`, and the questions and calls of an agent that no Pi session shows
  (an archived one, one on a runner, one started elsewhere in the last two minutes).
- **Your own look for one:** in a part of your own, `useRequest(request)` (`/v1/web`) gives its input, how it
  stands, and `renderForm()`; a held `Request` answers and declines (`held.can.respond`). This plugin's forms,
  which Pi's Inbox, sheet and cards use, are in `request-forms.tsx`.
- **Pi's row facts are not touched.** A session's `attention` is Pi's own (`working`, `failed`, `none`), written by
  its sessions plugin after each report; a `needs-you` written beside it would be overwritten. Derive "waits for me"
  from the requests instead.

What the default look adds on top, each a registration another plugin can make first or leave out by not drawing the
slot: cards for the agents' tools in the transcript (`toolCard`: `ask_owner`, `plan`, `where_it_stands`,
`send_file`, `agent_start`, `schedule`, `alert_owner`; `../cloud-coding/tool-cards.tsx`), likely replies as chips under the message
box (`../cloud-coding/reply-chips.tsx`), and the cloud before a session's name, coloured while its agent waits for the reader.

## What a page gets: `tmustier-cloud/contract.web`

- `Connection` holds this Pi's one connection with its lists, and `OfSession` the agent a session shows with its row;
  both take a function as children and `otherwise` for while there is none. `InCloud` finds a session's agent without
  holding the lists, for a part that only calls (`use.send`, `use.decide`).
- `useSeen(use, agent, row)` tells the Worker its owner has read an agent, and `useFreshList(read, true)` reads the
  lists every 5 seconds while your part shows. Pi's own message box does both under a cloud session; call them in a
  screen that shows sessions without it, such as a board of cards.
- `useWaiting()` is what waits for the reader now: each request of a cloud agent in their Inbox, with its session.
- `Approvals` is a component token: `<Approvals use={held.can.use} approvals={held.data.approvals} url={held.data.url} />`
  draws the calls that wait for a yes with their buttons, as this plugin's request form does. Replace it with
  `componentOf(Approvals, Yours, { replaces: true })` to draw them your way everywhere.
- `DesktopPane` names the side pane of a session's desktop, for whoever draws one and whoever opens it.

`tmustier-cloud/shared/*` has the Worker's own models, without Pi: `agent-row` (what a row says and whose move it is),
`agent-tree` (families), `chat-model` (a conversation's rows from its entries), `schedule-label`, `watch-label`.

## A plugin of your own

1. Make it: `pi__control__plugins__new({ folder, name, description })`, or `pi-roam plugin new` in a terminal
   (`pi:writing-plugins`).
2. In its `package.json`, add this plugin as a dependency by its folder, then install a copy of it:

   ```json
   "dependencies": { "tmustier-cloud": "file:/Users/you/projects/cloud-agents/clients/pi-roam" }
   ```

   ```sh
   npm install --ignore-scripts --install-links
   ```

   `--install-links` matters: without it npm makes a link, and Pi refuses a package that "resolves outside the
   node_modules its package.json installs to". Your plugin gets a copy of the contract; the kind is served by
   `tmustier.cloud`, which must be on (name it in your `plugin.json`'s `requires`). When this plugin's kind changes, a plugin with an older copy draws nothing and Pi's log
   says `contract_mismatch: tmustier.cloud.connection`: remove `node_modules/tmustier-cloud`, install again and apply.
3. Import from it, in any facet: `import { ConnectionKind } from "tmustier-cloud/contract";`
4. Apply (`pi__control__plugins__apply({})`). The page reloads with your part in it.

On the page, find the one connection, hold what you draw, and call through `held.can`:

```tsx
const connections = useThings(root, { kind: ConnectionKind }); // root: Pi's workspace
const row = connections.kind === "ready" ? connections.rows[0] : undefined;
const thing = row && idOf(ConnectionKind, row);
// in a component given `thing`:
const hold = useThing(ConnectionKind, root, thing, ["agents", "sessions"]);
const held = hold.kind === "ready" ? hold.held : undefined;
held?.data.agents; // the rows
held?.can.read?.refresh; // undefined without Read
held?.can.use?.send; // undefined without Run agents
```

- **Keep the list fresh while your part shows.** The lists are read from the Worker only when someone asks:
  call `refresh` on a timer, or `useFreshList`, which this plugin runs every 5 seconds while a cloud session shows. Each call asks the Worker.
- **Open an agent** through its session: find it in `sessions`, then
  `useLinks().open({ kind: "workspace", workspace: session })`.
- **In server code**, the thing's id is `OneThing { kind: ConnectionKind.name }` and its reference
  `ctx.get(ConnectionKind.contract, { workspace: pi, thing })`.

### Example: "Needs you" atop the coding rail

A whole web facet. It lists the agents that wait for their owner above Pi's own rows. A name opens the agent's
session, and each likely reply is a button that sends it. Checked with this plugin 0.21.0 on Pi Roam 1.11.0; it has
no styles of its own.

```tsx
// web.tsx
import { Button, Text } from "@earendil-works/elanor-react";
import { type Context, defineFacet, idOf, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ErrorLine, useAction, useLinks, useMessages, useThing, useThings } from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { useEffect } from "react";
import { type AgentRow, type ConnectionId, ConnectionKind } from "tmustier-cloud/contract";
import { messages } from "./messages.ts";
import { cloudInboxPlugin } from "./plugin.ts";

const READ = ["agents", "sessions"] as const;
const EVERY_MS = 5_000;

export default defineFacet((_host, self) => {
	self.contribute(CodingRailSections, [
		{ slot: "body", part: cloudInboxPlugin.id("needs-you"), order: 5, component: NeedsYou },
	]);
	self.contribute(Translations, messages.translations);
});

function NeedsYou({ root }: { readonly root: WorkspaceId }) {
	const connections = useThings(root, { kind: ConnectionKind });
	const row = connections.kind === "ready" ? connections.rows[0] : undefined;
	const thing = row && idOf(ConnectionKind, row);
	return thing === undefined ? null : <Waiting root={root} thing={thing} />;
}

function Waiting({ root, thing }: { readonly root: WorkspaceId; readonly thing: ConnectionId }) {
	const { t } = useMessages(messages);
	const hold = useThing(ConnectionKind, root, thing, READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const refresh = held?.can.read?.refresh;
	const { overlap } = useAction();
	useEffect(() => {
		if (refresh === undefined) return;
		const timer = setInterval(() => void overlap((ctx) => refresh(ctx)), EVERY_MS);
		return () => clearInterval(timer);
	}, [refresh, overlap]);
	const waiting = (held?.data.agents ?? []).filter((agent) => agent.needsYou !== undefined && !agent.archivedAt);
	if (held === undefined || waiting.length === 0) return null;
	const sessions = new Map(held.data.sessions.map(({ agent, session }) => [agent, session]));
	return (
		<nav>
			<Text>{t("needsYou")}</Text>
			{waiting.map((agent) => (
				<Agent key={agent.id} agent={agent} session={sessions.get(agent.id)} send={held.can.use?.send} />
			))}
		</nav>
	);
}

function Agent({
	agent,
	session,
	send,
}: {
	readonly agent: AgentRow;
	readonly session: WorkspaceId | undefined;
	/** Left out: this person may not run agents. */
	readonly send: ((of: { agent: string; text: string }, ctx: Context) => Promise<unknown>) | undefined;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const action = useAction();
	const line = agent.needsYou === "question" ? agent.activity : t(agent.needsYou ?? "failure");
	return (
		<div>
			<Button
				hierarchy="tertiary"
				disabled={session === undefined}
				onClick={() => session && links.open({ kind: "workspace", workspace: session })}
			>
				{agent.name}
			</Button>
			<Text>{line}</Text>
			{send !== undefined &&
				(agent.replies ?? []).map((reply) => (
					<Button
						key={reply}
						density="compact"
						disabled={action.pending}
						onClick={() => void action.run((ctx) => send({ agent: agent.id, text: reply }, ctx))}
					>
						{reply}
					</Button>
				))}
			<ErrorLine text={action.error} />
		</div>
	);
}
```

```ts
// messages.ts
export const messages = cloudInboxPlugin.messages({
	en: { needsYou: "Needs you", approval: "Waiting for your approval", failure: "Failed" },
});
```

The plugin has no kind, so no `contract.ts`, `server.ts` or tests of the starter's counter: delete them.

### Where a part can go

| You want | Use | Read |
| --- | --- | --- |
| a group or a button in the coding rail | `CodingRailSections` | `pi:recipes`, "I want my own group in the coding rail" |
| an item in a row's menu | `CodingRailActions` | `pi:recipes`, "I want a menu item on the coding rail's rows" |
| a header item or a side pane in a session | `SessionParts`, `sidePart` | `pi:recipes`, "I want a header item or a side pane in a session" |
| a button or chips at the message box | `composerPart` | `pi:recipes`, "I want a composer button" |
| a tile on Home, or a whole app (a board) | `homePart`, `appView` | `pi:recipes`, "I want an app for home", "I want an app" |
| a command in ⌘K | `command` | `pi:page`, "Commands and keys" |
| a card for one of the cloud agents' tools | `toolCard` | `pi:recipes`, "I want a card for my tool" |

Whether a session runs in the cloud: `held.can.use.agentOf({ session })` answers its agent, or `null`.
`pi:ui-extension-points` lists every place.

## For agents: the tools

A session's agents on This device or another machine of Pi's get `tmustier__cloud__connection`, behind code mode
(`api("tmustier__cloud__connection")` explains it). They need Run agents on the connection, which a Participant has.

- `agents({ connection, archived? })`: the agents, read now, each with `agent`, `name`, `status`, `activity`,
  `needsYou`, `replies`, `repo`, `parent`, the Pi `session` that shows it, `approvals`, `cost` and `updatedAt`.
- `start({ connection, task, repo?, model?, name? })`: answers `{ agent, session, operation }` at once.
- `wait({ connection, agent, operation })`: `done` with the answer in `text`, `unanswered` with `reason`, or
  `running` after about 15 seconds.
- `send({ connection, agent, text, steer? })`: a message as the owner's; answers `{ operation }`.
- `abort({ connection, agent })`, `stop({ connection, agent, tree? })`.

```ts
const [{ thing: connection }] = await tools.pi__things__workspace__things({ kind: "tmustier__cloud__connection" });
const { agent, operation } = await tools.tmustier__cloud__connection__start({
	connection,
	repo: "you/site",
	task: "Run the tests and say which fail.",
});
return await tools.tmustier__cloud__connection__wait({ connection, agent, operation });
```

There is no tool to approve a cloud agent's gated call or to answer its questions: those are requests for people
(above), answered in Pi's Inbox, in the chat or under the agent's message box.

## What can't be done yet

- **A cloud session's own agent gets none of Pi's tools for things**: no widgets, documents, canvas, and not the
  tools above. Its worker runs in the cloud and serves only the session, its transcript and mentions.
- **Cloud sessions' rows can't be styled through `CodingRailRows`**, which decides by kind, and theirs is Pi's own
  session kind. The look marks them with a style sheet (`../cloud-coding/cloud-mark.ts`), which matches nothing in a rail of
  another make.
- **A part of the start screen can't read or set where the new session will run.** The look's "Where it runs" reads
  it from Pi's own Change location command (`../cloud-coding/start-where.tsx`).
- **A file an agent sent shows only from this Pi's address** (`fileUrl`): Pi's page loads no frame, picture or
  recording from elsewhere, and a frame filled from text runs no script there. Files over 50 MB are not served.
- **Reading an agent on the phone does not mark its session read in Pi.** Reading it in Pi does tell the Worker.
- **All of this works only while this Pi runs.** The agents work on without it; the web page shows them then.

## Changing this plugin

Its code is `clients/pi-roam/cloud` in the cloud-agents repository, loaded from `clients/pi-roam` with the look beside
it. After an edit, apply. After a
change to `package.json`, run `npm install --ignore-scripts` there and restart Pi. `npm run check` and `npm test` in
that folder check it. From the repository's root, `npm run dev:pi` starts a second Pi with this plugin, signed in to
a Worker that runs on this machine with a stand-in model, to try a change without the real agents. Changes belong in
the repository: commit them there.

The kind `ConnectionKind` has so far changed in place, at version 1, which stops every plugin holding an older copy
of it until that plugin installs the contract again. `ConnectionKind.evolve` makes a next version that older holders
keep working with (`pi:recipes`, "I want to change a kind after it shipped").
