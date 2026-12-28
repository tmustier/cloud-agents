# Glossary additions: starting an agent, and projects

Terms used in [start/new-agent.md](../start/new-agent.md), [chat/projects.md](../chat/projects.md) and [raw/start.md](start.md) that the glossary does not have.

**The new-agent screen.** The form that starts an agent: the heading "What should it do?", a message box with the placeholder "Describe a task", and three pickers under it (project, model, thinking level). It shows at `/new` and `/new?project=<id or none>`, and on a wide page also at `/`, where it is what the page shows whenever no agent, Usage or Settings is open. The page's bar calls it "New agent"; the code calls it `NewAgent` and the route `fresh`.

**Place** (`Place`). Where a new agent will start, as the project picker offers it: "No project", a project (with or without a repository), or a bare repository that no project is tied to yet and that "becomes" a project when an agent starts in it. The page has no word for this; the picker is labelled "Project" and its search field "Search projects and repositories". These documents say *place* when all three kinds are meant.

**Request id** (`requestId`). A random key the page makes at the press that starts an agent and sends with the request. The Worker makes at most one agent per owner and request id and answers a repeat with the agent it made the first time, ignoring everything else in the repeat. The page reuses the id for a second press only while the text and the attached files are unchanged and the screen has not been reloaded or remounted. Slack uses the thread, and an agent starting a child uses the tool call, as the request id. Not to be confused with a message's key, which does the same job for a message to an existing agent.

**Automatic name.** The first 60 characters of the task, cut wherever that falls, used as the agent's name from the moment it is registered. See *name and task* in the glossary for its replacement.

**Automatic project.** A project the Worker made by itself because an agent started in a repository no project was tied to. It is named after the repository's short name ("website"), or `owner/name` if that is taken, or `owner/name 2` and so on, and is tied to that repository. Nothing records that it was made this way; once it exists it is a project like any other and can be renamed, retied or removed.

**Remembered place, remembered choice.** What the device keeps from the new-agent screen so that the next one starts the same way: one hash standing for the project or repository picked last (`last-project/<hash>`; none when "No project" was picked last), and the model and thinking level picked last in clear (`last-choice`). Both are written at the moment of the pick, not when an agent is started.

**The small "+".** The button beside a project group's heading, and beside "No project", labelled "New agent in *name*" or "New agent in no project". With a pointer it shows on hover or keyboard focus only; with touch it always shows. Distinct from *the "+"*, the button that opens the new-agent screen (in the list's bar on a wide page, round and floating on a narrow one) and that can be dragged onto a group, and from the "+" in a message box, which is "Attach files".

**Drop target.** A group of the list that a dragged "+" can be released on: each project's group and "No project". While the "+" is over one it has a grey fill and an accent outline. "Pinned", "Shared with you" and "Archived" are not drop targets.
