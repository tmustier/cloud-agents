# Projects

## Summary

A *project* is a named folder for agents. It has a name of 1 to 60 characters that no other project of the same person has (ignoring case), and optionally two more things: a GitHub *repository* that new agents in it start in, and a sharing rule for its agents. An agent is in one project or in none; a *family* is always in one place together.

The owner meets projects in six places, which do not agree on what a project can be seen to be:

| Place | What it shows | What can be done there |
| --- | --- | --- |
| The list | one *group* per project **that has at least one unpinned, unarchived family of the owner's**, headed by its name, then "No project" | fold; "+" beside the heading ("New agent in *name*"); drop the dragged "+" |
| The new-agent screen's picker | every project, with its repository in grey; repositories no project has; "New project…" | choose where the agent starts; make a project by name |
| A chat's ⋯ menu or bottom sheet | "Put in a project" (agent in none) or "Move to another project" | move the family; make a project by name on the way |
| A chat's bottom sheet (narrow only) | "*project* · *owner/repository*" under the name | nothing |
| Settings, "Projects" | every project: "*repository* · *N* agents · *sharing*" | "Change" (name, repository, sharing), "Remove", "New project" |
| The palette | "New agent in *name*" for each project that has an agent in the list, only once something is typed | open the new-agent screen there |

Nothing is ever deleted with a project: removing one leaves its agents "as they are, in no project".

Starting an agent in a project is in [start/new-agent.md](../start/new-agent.md). Groups as list furniture (order, folding, resting) are in [list/list.md](../list/list.md). Sharing itself is in [chat/sharing.md](sharing.md).

## The simple case

The owner has an agent "Trains to Lisbon" under "No project" and wants it with the trip's other agents. They open it, press ⋯ and choose "Put in a project". A dialog "Move to a project" lists "No project" (chosen), each project with its repository in grey under the name, and "New project", with the line "The agents it started move with it." and "Move" (disabled) / "Cancel". They choose "Australia 2026"; the line becomes "The agents it started move with it. It will be private there." and "Move" is enabled. They press it. The dialog closes; in the list the row is now under "Australia 2026". The menu entry now reads "Move to another project".

Later, in Settings under "Projects", the row "Australia 2026 — 2 agents" has "Change" and "Remove". "Change" opens a form under the row: "Name", "New agents in it start in" with a repository picker ("No repository"), and (when the workspace has another member) "Who sees the agents of Australia 2026" with four choices. "Save" closes it.

## The interaction, event by event

There are five actions. None of them is a run of an agent; "becoming a run" below is the moment the request leaves the page.

```mermaid
stateDiagram-v2
    [*] --> none : an agent is started with "No project", from Slack, or from the CLI with neither --project nor --repo
    [*] --> in_project : started in a project, or in a repository (its project is found or made)
    [*] --> in_project : started by an agent whose family is in a project
    none --> in_project : "Put in a project" / cloud-agents mv (whole family)
    in_project --> in_project : "Move to another project" (whole family; sharing reset to the new place's)
    in_project --> none : "Move to another project" then "No project" (sharing reset to the workspace's)
    in_project --> none : the project is removed in Settings (sharing left as it was)
    in_project --> in_project : the project is renamed, given another repository or sharing (the agent's repository never changes)
```

```mermaid
stateDiagram-v2
    [*] --> listed : made in Settings, in the "New project" dialog, in the move dialog, by cloud-agents projects add
    [*] --> listed : made by the Worker for a repository an agent started in (named after it)
    listed --> editing : "Change"
    editing --> listed : "Save" / "Cancel"
    listed --> asking : "Remove"
    asking --> listed : "Keep"
    asking --> [*] : "Remove?" (its agents go to "No project")
```

### Starting

**Where a new agent lands.** Decided by the Worker when the agent is registered, in this order:

1. An agent started by another agent goes where its parent is, and is shared as its parent is, whatever repository it was started in.
2. Otherwise, if a project was named (the page's picker, `--project`): that project. The agent starts in the project's repository unless one was named as well.
3. Otherwise, if a repository was named (a bare repository in the picker, `--repo`): the oldest project tied to that repository; if there is none, a new project named after the repository's short name ("website"), or `owner/name` if that name is taken, or `owner/name 2`, `owner/name 3`….
4. Otherwise none. Slack-started agents are always here.

**Making a project** happens in four places with three different forms: the "New project" dialog on the new-agent screen (a name only: "Its name", "Make it"); the move dialog (choose "New project", a field "Its name" appears, "Move" makes it and moves the agent in one press); Settings ("New project" opens the full form: name, repository, sharing, "Make the project"); and by itself, when an agent starts in a repository no project has.

**Changing a project** (Settings, "Change"): the form holds the current name, the repository under "New agents in it start in" (a searchable list of the repositories the owner can push to, plus "No repository"), and, only when the workspace has more than one enabled member, "Who sees the agents of *name*":

| Choice | Words under it |
| --- | --- |
| "As the workspace says" | "New agents in it are shared like any other. Those in it stay as they are." |
| "Private" | "Only you, whatever the workspace's choice is." |
| "Workspace can read" | "Everyone in the workspace can read its agents, their files and their changes." |
| "Workspace can prompt" | "Everyone in the workspace can also send them messages and stop a run." |

Choosing a sharing other than "As the workspace says" that differs from the saved one adds "This changes the 5 agents in it now, and the agents they started." Choosing "Workspace can prompt" adds a warning: "Everyone in the workspace will be able to read this thread and ask the agent to run commands and tools as you, at your cost. As you means with your sign-ins, connections and secrets, and it can read your other agents."

**Moving an agent**: the dialog reads the projects when it opens. The line under the choices says what the move does to sharing, when the workspace has another member: "It will be private there.", "The workspace will be able to read it there." or "The workspace will be able to prompt it there."

**Removing** ("Remove" in Settings): the button becomes "Remove?" with "Keep" beside it. Nothing names how many agents are in it at that moment other than the row's own "*N* agents"; the section's last line says "Removing a project leaves its agents as they are, in no project."

### Ending at once

- "Cancel" or Escape in a dialog or form: nothing is sent; what was typed is gone.
- "Move" is disabled while the choice is where the agent already is, while the projects are loading, and for "New project" with an empty name.
- "Save" and "Make the project" are disabled with an empty name. "Save" with nothing changed still sends the name.
- "Keep" after "Remove": nothing is sent.
- Folding a group, hovering its "+": local only.

### Becoming a run

Each action is one request (two for "New project" in the move dialog: make, then move). While it is out the button is disabled; nothing else shows.

- **Make**: refused with "A project's name has 1 to 60 characters." or "There is a project *name* already." The name is trimmed and runs of spaces become one. With a repository, GitHub is asked first: "Your GitHub login can't see a repository *owner/name*.", "GitHub answered *status* about *owner/name*.", or "Your owner hasn't stored a GitHub login yet."
- **Change**: the same refusals. A new name takes effect everywhere the name shows. A new repository affects only agents started from then on; agents already in the project keep the repository they started in. A sharing (private, read or prompt) is applied at once to every agent whose row names this project, children and archived ones included; "As the workspace says" changes no existing agent.
- **Move**: the Worker climbs from the agent to the top of its family and moves that agent and everything below it. Then it sets the sharing of all of them to the new place's rule (the project's, else the workspace's default), overwriting whatever each had, including a sharing the owner had set by hand on one agent.
- **Remove**: every agent in the project gets no project; the project is deleted. Their sharing is not touched.

### While the agent works

All five actions are allowed while agents in the project are working, waiting for an approval, or archived. None of them reaches the agent itself: its sandbox, its repository, its secrets, its instructions and its run are unaffected. A move or a sharing change during a run changes at once who can read and prompt it.

### When it ends

- **After a move** the dialog closes and the page reads the list; the row is in its new group. The chat stays open. On a wide page nothing in the chat itself says which project the agent is in, before or after.
- **After a change or removal in Settings** the Projects part is read again. The list beside it (wide) is not told; it catches up at its next 5-second read (seen: after "Remove?" the group "Australia 2026" stayed in the list for a few seconds, then its agents appeared under "No project").
- **After a failure** the dialog or form stays open with a red notice and what was entered.

Source: `web/project-move.tsx`, `web/settings-projects.tsx`, `web/settings-part.tsx` (`Act`), `web/project-picker.tsx` (`NewProject`), `web/chat.tsx` (the `move` item, the sheet), `web/workspace.ts`, `src/index.ts` (`/projects`, `POST /agents/:id/project`), `src/control.ts` (`spawnAgent`, `#projectOfNew`, `changeProject`, `moveAgent`, `removeProject`), `src/agent-projects.ts`, `clients/pi-roam/agent-groups.ts` (`groupsOf`), `docs/workspace/README.md`, `test/agent-projects.test.ts`. The move, the form, the sharing warning, "Remove?" / "Keep" and the removal seen in the preview at 1440×900; the names' refusals seen in the offline Worker with `curl`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Wide: "Put in a project" is in the ⋯ popover; the project's name shows only as the list's group heading (and not at all for a pinned agent, which sits under "Pinned"); the "+" beside a heading shows on hover or focus. Narrow: the same item is in the bottom sheet, which also shows "*project* · *repository*" under the agent's name; with touch the "+" beside each heading always shows. Settings is the same form at both widths. | No effect. |
| The agent's state | Moving is offered in every state: working, at rest, needs you, stopped, archived. An archived agent can be moved; it stays under "Archived". | A run ending during a move: no effect. |
| Whose agent | Own only. A member looking at a shared agent has no "Move" entry and cannot list or use the owner's projects; their list puts the agent under "Shared with you". The agent's row as given to a member still carries its project's name, so on a narrow page the bottom sheet shows the owner's "*project* · *repository*" to the member, and the palette's search matches on it (read from `src/sharing.ts` `forMember`, which does not remove it; not seen). | If sharing is taken away by a move while a member has the chat open, their next request is refused. |
| Kind of agent | A child cannot be moved alone: choosing "Move" on a child moves its top-most parent and the whole family, and the dialog says only "The agents it started move with it." An agent on a runner can be in a project; a project's repository is refused for it at start ("only an agent in a sandbox can start in a repository"). An agent's own repository and its project's repository are independent and can differ. | No effect. |
| Keys held | Enter in the move dialog's name field or the Settings form submits. Escape closes the dialog. ⌥⇧Enter / Alt+Shift+Enter in a chat opens a new agent in that agent's project. | No effect. |

## Cancel and interrupt

| Event | Before it becomes a run (dialog or form open, or request in flight) | While the agent works |
| --- | --- | --- |
| Stop | Nothing to stop. A request in flight cannot be cancelled; "Cancel" closes the dialog but the move still happens. | Stopping an agent does not change its project. |
| Sending another message meanwhile | The dialog is modal; the message box cannot be reached. In Settings the chat is not on screen. | A message to an agent does not change its project. An archived agent restored by a message comes back in the project it was in. |
| Going elsewhere in the page | The dialog belongs to the chat: opening another agent (possible only from the keyboard palette, which is blocked while a dialog is open) or Back closes it without moving. Leaving Settings with the form open discards what was typed. A request in flight completes. | No effect. |
| The agent finishes, asks or fails while the owner is in the middle of this | No effect on the dialog. The list behind it changes. | No effect. |
| An approval or another agent's question arrives | No effect. | No effect. |
| The agent is woken by something else | No effect. A child started during a move lands where its parent is at that instant. | A child started later lands in the parent's current project. |
| Reload | The dialog or form is gone and nothing typed is kept. A request in flight may or may not have arrived; the list shows which. | No effect. |
| The page is hidden or closed and shown again | The dialog stays as it was; its list of projects is read again on return. Settings' Projects part is read again on return, with the open form keeping what was typed (the form's own fields are not refreshed). | No effect. |
| The network is lost, the server can't be reached, or the stream goes silent | The move dialog shows a notice where the choices would be if the projects cannot be read, and "Move" stays disabled. A press fails with "Can't reach the server." and the dialog stays. | No effect. |
| The sign-in runs out | The press fails with "You're signed out."; the page does not reload while the cursor is in a field. | No effect. |
| The same agent is open on a second device or tab, or another member prompts it | Another tab learns of a move, rename or removal at its next list read (5 s while visible). A move dialog open elsewhere keeps its old list; choosing a project that has since been removed fails with "no such project". Two tabs renaming one project: last one wins, with no notice. | A member prompting an agent whose project is then made private or moved loses access at once. |
| The target changes underneath | The agent is archived while the dialog is open: the move still works. The project chosen is removed: "no such project". The project the agent is in is removed while the dialog is open: the dialog still marks the old project as current. A project removed while it is the device's remembered place for new agents: the new-agent screen silently falls back to "No project". | A project removed under a working agent: the row moves to "No project" at the next list read, the run goes on. |
| The window changes | No effect; the dialog is centred at both widths. | No effect. |

## Interactions with other systems

**Access and sharing.** A project is the main way sharing is set in bulk, and three actions change sharing as a side effect of something that reads as filing: moving an agent (always resets the family's sharing to the destination's rule), changing a project's sharing (applies at once to every agent in it), and starting an agent in it. Removing a project and choosing "As the workspace says" are the two that leave existing agents alone. The sharing controls and sentences are hidden entirely while the owner is the only enabled member, although the stored values still apply if a member is added later. Projects are each member's own: there is no shared project holding several members' agents.

**What is kept, and where.** The Worker: each project (id, name, repository, sharing, when made) and, on each agent's row, the id of its project. This device: which project groups are folded (a hash of the project's id; "No project" is folded under the fixed key `project`), and the hash of the place last picked for a new agent. This tab: nothing.

**Parents and children.** A family is in one place: a child lands where its parent is, a move takes the whole family from the top, and the list groups by the top agent. Storage does not enforce it: `AgentProjects.put` can place a child alone (the unit test does), and a one-time repair (`adoptRepositories`) exists for rows from before projects had names. No interface of the product splits a family.

**Archived agents.** Keep their project. They are listed under "Archived", not under the project, are not counted in Settings' "*N* agents", and are changed by a project's sharing change. A project whose agents are all archived has no group in the list.

**Offline and reconnection.** No action is queued; each fails with a notice and is repeated by hand.

**Other devices and members.** See the table. A member's list shows a shared agent under "Shared with you" with its owner's name, never under a project heading; the project's name still reaches the member in the narrow sheet (see Variants).

**Notifications and unread.** No effect in either direction. A moved agent keeps its unread, needs-you and pinned state. A group's folded heading shows the marks of the families in it.

**Slack, the command line and Pi.** Slack has no projects: agents started there land in none and `!ls` does not group. The CLI has all of it: `projects`, `projects add <name> [--repo] [--sharing]`, `projects set <name> [--name] [--repo owner/name|none] [--sharing private|view|prompt|default]`, `projects rm <name>`, `mv <agent> <project|none>`, `start --project <name>`; it goes by name where the page goes by id, and after a sharing change prints how many agents were "shared so now". Pi's list uses the same groups as the page.

**Phone and desktop.** The wide chat never names the agent's project or repository; the narrow sheet does. Everything else is the same.

**Keyboard and assistive technology.** The move dialog is a dialog "Move to a project" with a radio group "Project"; each radio's name is the project and its repository. Settings' rows are groups named after the project; "Change" and "Remove" are plain buttons whose names do not include the project. The group's "+" is "New agent in *name*".

## Edge cases

- **A project with no agent in the list does not exist in the list.** Made in a dialog and not yet used, or with every family pinned or archived, it has no heading, no "+", is not a drop target and has no palette entry. It exists only in the picker, the move dialog and Settings.
- **"No project" is a group only when some unpinned agent is in none**, and it is ordered among the projects by when its agents were last written to, not kept last.
- **Counts differ by place.** Settings' "6 agents" counts agents nobody started that are not archived, pinned ones included. A folded group's count in the list is families in that group, pinned ones excluded. The sharing form's "This changes the 5 agents in it now, and the agents they started" uses the Settings count, while the change also reaches archived agents.
- **A project's repository is a default for new agents, not a property of its agents.** "weather-app · ada/weather-app" in the narrow sheet is the project's name and the agent's own repository; after the project's repository is changed in Settings, older agents show the new project name with the old repository. An agent moved into a repository project from "No project" shows the project with no repository.
- **Two projects can be tied to one repository.** The page's picker then never offers the bare repository; the CLI's `--repo` goes to the older project.
- **Renaming a repository's automatic project** is safe: later agents started in that repository still go to it ("Our site").
- **Removing a repository's automatic project and starting again in that repository** makes a new project of the same name; the earlier agents stay in "No project".
- **Secrets go by the agent's repository, not its project.** A project without a repository has no secrets of its own.
- **Moving to where it already is** is impossible from the page (disabled) and from the CLI resets the family's sharing to the place's rule all the same.
- **A name of exactly another project's letters in another case** ("trip" beside "Trip") is refused; renaming a project to its own name in another case is allowed.

## Open questions and verification

Seen in the preview at 1440×900: the groups and their "+"; "Put in a project" and the dialog, including "It will be private there." showing before anything is chosen for an agent in no project ([picture](../pictures/start/move-dialog-says-private-before-any-choice-wide.png)); the sentence changing to "The workspace will be able to read it there." for a shared project; the row moving after "Move"; Settings' rows, the form, "This changes the 5 agents in it now, and the agents they started.", the prompt warning, "Remove?" / "Keep", and the list catching up a few seconds after a removal. At 390×844: "weather-app · ada/weather-app" and "Move to another project" in the bottom sheet. In the offline Worker: a project with no agents present in the picker and absent from the list; with `curl`, the name refusals, "Your owner hasn't stored a GitHub login yet." for a project given a repository, and an agent landing in the named project.

Read only: sharing being reset by a move and applied by a project change (the preview's stand-in does not do it and the offline Worker has one member); the automatic project for a repository and its naming when taken; children landing with their parent; everything about a second member's view; the CLI.

Could not see: a workspace with two real members; a real GitHub login. A preview artefact to know about: the preview has two agents with the id `trip` ("Trains to Lisbon" and "Two weeks from Sydney to Cairns"), so moving one moved both.

What looks wrong (each is in [raw/start.md](../raw/start.md)):

- Moving an agent silently replaces a sharing set by hand, and can widen it (into a project the workspace can prompt) with one short sentence and none of the warning that Settings and the share dialog show.
- The move dialog says "It will be private there." before anything is chosen, for an agent in no project.
- A project is invisible in the list until it holds an unpinned, unarchived agent, so an empty one can only be found in a picker or Settings.
- On a wide page the chat never says which project or repository its agent is in; a pinned agent's project is shown nowhere.
- "Remove" asks "Remove?" without saying how many agents will lose their group, and there is no undo; a removed project's sharing stays on its agents with nothing left to explain it.
- A project's repository and its agents' repositories can differ, and the narrow sheet prints them side by side as if one thing.
- The prompt warning speaks of "this thread", a word the page uses nowhere else, about a whole project.
- An error written for an agent reaches the owner: "Your owner hasn't stored a GitHub login yet."
- A member who can read a shared agent is shown its owner's project name (narrow sheet), although projects are otherwise private to each member. Read only.
- Four ways to make a project with three different forms; only Settings can give it a repository or sharing.
- "Put in a project", "Move to another project", "Move to a project" (the dialog) and "Move" (its button) are four labels for one action; the CLI says `mv`.
- Settings' count, the list's count and the sharing sentence's count are three different numbers for "the agents in it".
- The list beside Settings is not refreshed after a change there.

Verified against tmustier/cloud-agents commit `503c472`
