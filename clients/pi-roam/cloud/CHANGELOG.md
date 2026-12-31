## [Unreleased]

- A question's option shows what speaks against it (`against`) on a line of its own, where the agent said so.

## [0.23.0]

### Changed

- **Two plugins in place of one.** This one, `tmustier.cloud`, keeps what needs no screen of its own: the connection,
  the Cloud machine, every agent as a Pi session, their questions and approvals as Pi's requests with the forms that
  answer them, the files they send, and the tools for Pi's agents. How cloud agents look in Pi's coding app moved to
  `tmustier.cloudcoding` (`../cloud-coding`), which is on unless you switch it off. Installed from this repository,
  both come together.
- **An agent started outside Pi has its session at once**, as soon as Pi next reads the Worker's list: within 5
  seconds while a page shows a cloud session, within a minute otherwise. It used to wait until the agent was two
  minutes old, so that an agent Pi was having made for a session of its own got no second session; Pi now knows which
  those are.
- **Reading a cloud session tells the Worker so in every screen** that draws Pi's message box under it, and keeps the
  lists fresh while it shows. Both were the look's.
- For other plugins: `tmustier-cloud/contract.web` now has what a page needs to draw cloud agents its own way:
  `Connection`, `OfSession` and `InCloud` find the connection and a session's agent, `useWaiting` reads what waits for
  the reader, `useSeen` and `useFreshList` are for a screen that shows sessions without Pi's message box, and the
  `Approvals` token draws the calls that wait for a yes, which a plugin can also replace. The
  look uses nothing else of this plugin. `tmustier-cloud/shared/*` has what the Worker's own page is made of, without
  Pi: an agent's row, its tree, the chat's model.

## [0.22.0]

- Email approvals show the letter and use the page’s wording. An incomplete draft links to the chat instead of offering Approve.

### Added

- **Pi knows when a cloud agent needs you.** Its questions and the calls that wait for your yes are requests of the
  session that shows it: they count in Pi's Inbox and are answered there, in the chat, or by whatever another plugin
  makes of Pi's requests. The Worker is told through its own routes; a question answered elsewhere leaves Pi's list.
  A session whose agent waits for you has its cloud coloured.
- **Cards in the chat** for what an agent asks, its plan, where its topics stand, the files it sends (pictures and
  recordings shown, web pages live, with a Send for the answer a page offers), the agents it starts (with a link to
  their session), what it schedules and what it alerts you of.
- **Likely replies** under the message box: Yes and No send at once, others go into the box to change.
- **Read in Pi, read everywhere:** showing a cloud session in a page you look at tells the Worker you have seen it.
- For other plugins: a row's `asks`, `plan` and `topics`, the calls `answer`, `skip` and `fileUrl`, and the request
  types in `tmustier-cloud/requests`. The connection's kind changed in place: a plugin with an older copy of the
  contract installs it again ([docs/extending.md](docs/extending.md)).

- Each approval shows its deadline, accepts an optional reason for refusing and stays usable while another is being decided.
- Press the cross on a watch or schedule to stop it. The chip offers Undo for five seconds.
- An agent that answers with one emoji and nothing else reacts to your message: the emoji is on it, not below it.

### Changed

- Pi stays connected to a cloud agent only while its session is open, the agent works or waits for a yes, and for
  five minutes after, as with Pi's own sessions. It no longer holds a connection to every listed agent, which kept each
  awake on Cloudflare and billed. An agent that worked elsewhere is looked at once on the next refresh, so Pi's list
  shows when it last worked. Needs the Worker from the same commit or later.
- On a phone, the Desktop clicks where you tap and asks for the keyboard on recognised Chrome text fields.
  Paste sends text directly, without putting it on the sandbox clipboard.
- News that ends a watch on GitHub says what happened, and no longer "You are no longer watching it", which was meant
  for the agent.

## [0.21.0]

### Added

- Agents in Pi's own sessions list the cloud agents with what each needs from you, start one on a task, message it,
  wait for its answer and stop it (`tmustier__cloud__connection`). None of their tools decides an approval.
- Other plugins get the same through `tmustier-cloud/contract`: `start`, `send`, `wait`, `abort`, `stop`, `seen` and
  `list` beside the lists, and in each agent's row what it needs from you, the likely replies, whether it is unread,
  and its repository. [docs/extending.md](docs/extending.md) says how to build on it, with an example that puts
  "Needs you" atop the coding rail.
- `tmustier-cloud/contract.web`, with the Desktop pane's token.

## [0.20.0]

### Changed

- Approving or refusing decides the very call shown, also when another agent asks for the same.
- News from GitHub or Cloudflare and a schedule's wake-up are a line of their own in a cloud session, not a message.

## [0.19.0]

### Added

- Pi's **Archive** also lists the archived cloud agents, read from the cloud and marked with a cloud. Clicking one
  restores and opens it.

## [0.18.0]

### Changed

- Cloud agents have no page of their own any more: they start on Pi's start screen, under **Where it runs**, and open
  from Pi's session list, where a cloud marks them. Repositories are under **Choose a repository…**.
- What waits for your approval is under the message box of the session that asks.
- The connection's address and token are in Pi's Settings, under **Cloud agents**.
- Pi's start screen asks "What should the agent do?".

## [0.17.0]

### Changed

- Pi's own session list shows every cloud agent in use, wherever it was started, not only those opened in Pi before.

### Fixed

- An agent archived or restored on the web page, in the CLI or in Slack is archived or restored in Pi too, within a
  minute.

## [0.16.0]

### Added

- Start an agent in one of your GitHub repositories: pick it below the message box. Its code is cloned and its
  `.agents/setup` has run before the agent's first command.

## [0.15.0]

### Added

- The Cloudflare Workers an agent watches for failures, beside what it watches on GitHub.

## [0.14.0]

### Added

- An agent's schedules, beside what it watches: when it is next due, what it does, how the last run went, and a cross to
  stop it. The list marks agents that have one with a calendar.

## [0.13.0]

### Added

- What an agent watches on GitHub, under its message box: open it there, or stop watching it. The list marks agents that
  wait for such news.

## [0.12.0]

### Added

- Desktop, in the window's bar of a cloud session: the agent's own Linux desktop with Chrome, to watch or to use
  yourself. On a phone, a tap clicks, one finger scrolls and two zoom.

## [0.11.0]

### Changed

- Agents opens every agent as a Pi session, with Pi's own message box and views, wherever the agent was started. It
  keeps its model, history and files. An archived agent, or one on your own machine, still opens in the earlier chat.
- A new agent starts as a Pi session too, with attachments and Pi's model and thinking pickers.

### Fixed

- Pi shows the model an agent was switched to elsewhere. Whoever chose last wins.
- A file attached to the first message of a new cloud session uploads.
- Pictures in a cloud session show. Before, Pi could not load them.
- A message sent from the web page, the CLI or Slack no longer shows as from "Someone".

## 0.10.1

- A command that was running when its agent was stopped now says stopped, not failed.

## [0.10.0]

### Added

- Archiving a session on the Cloud machine archives its cloud agent, and restoring it brings the agent back. One still
  at work is stopped first. Deleting the session archives its agent too: nothing on Cloudflare is deleted.

## [0.9.0]

### Added

- Files, Changes and Terminals work beside the chat of a session on the Cloud machine. Each shows the session's own
  sandbox and wakes it if it sleeps. A connection nobody uses closes after two minutes, and a terminal left at its
  prompt after 30.
- Files, images and `@` mentions in a message reach a session on the Cloud machine. Before, such a message was lost.

## [0.8.0]

### Added

- A Cloud machine. A session started on it uses Pi's own coding chat but runs in its own agent on Cloudflare, so it
  keeps working while this Pi is off. Its files, changes and terminal still open in Agents, not beside the chat.

## [0.7.0]

### Changed

- The app takes the whole window, laid out as Pi's coding app is.
- The sidebar groups agents: those that need you, those at work, then the rest by the day they started. Search finds
  agents by name or task, archived ones too.
- A new agent starts from one message box with a model picker.
- The chat folds what an agent did between two answers into one line, and a child agent's report into another. Its model
  and cost stand under the message box.
- Changes and Terminal open from the chat's header; Archive and Stop are in its menu.
- An approval shows the command itself instead of JSON.

## [0.6.0]

### Added

- A terminal in an agent's sandbox, beside its chat.

## [0.5.0]

### Added

- The files an agent changed, with their diffs, beside its chat.

### Fixed

- The end of the chat stays in view when the space for it changes.

## [0.4.0]

### Added

- Archive and restore agents, from their row or their chat.
- The name of the agent a message came from, in place of its id and routing line.

## [0.3.0]

### Added

- A sidebar of agents beside the open one on a wide window; on a phone the same list is the first screen. Agents stand
  under the agent that started them and can be folded.

## [0.2.0]

### Changed

- An agent is a live chat over the Worker's event stream, with Pi Roam's message box, in place of a transcript fetched
  every 2.5 s.

### Added

- Formatted answers, tool calls with their output and diffs, live command output, queued messages, earlier messages.

## [0.1.0]

### Added

- Cloud agents: the connection to a cloud-agents Worker (address, token in the vault), the agent list, new agents,
  one agent's transcript with send, steer, abort and stop, approvals, the Cloud agents app and the Agents link in the
  title bar.
