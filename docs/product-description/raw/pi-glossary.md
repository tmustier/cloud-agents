# Glossary additions from the Pi plugin

Terms used in [interfaces/pi-plugin.md](../interfaces/pi-plugin.md) that the main glossary does not have. Same style: the page's or Pi's own wording is the term where there is one; otherwise a plain word with the code's name in brackets.

**Pi.** Pi Roam, the coding agent's own application: a server on the owner's machine with a page in a browser, also reachable from a phone through Pi's remote access. It has its own list of *sessions*, its own chat, message box, model pickers, projects, sharing, inbox, archive and settings. The cloud-agents plugin (`clients/pi-roam/`, "Cloud agents", `tmustier.cloud`) adds to these; it does not replace Pi's list or chat. In these documents "Pi" means that application with the plugin installed, and "Pi's own" marks what Pi does without the plugin.

**Cloud session.** A Pi session whose conversation lives in a cloud-agents agent instead of on a machine of Pi's. Pi draws it like any session; a small cloud before its name (announced "Cloud") is the only sign in the list. A cloud session is either *own* (started in Pi; the agent has the session's id), *in a repository* (started in Pi in a repository's folder; the agent has an id of its own), or *adopted* (made by the plugin for an agent started elsewhere). The plugin's code and its `README` call all three "a session on the Cloud machine".

**The Cloud machine.** The thing named "Cloud" that Pi lists beside "This device" under "Where it runs" and under Machines. It is not one machine: every session on it has its own agent and sandbox. Its file tree is invented by the plugin: `/cloud` is "Home" and lists GitHub owners and their repositories as folders; `/cloud/scratch/<session id>` ("Scratch folder"), `/cloud/agents/<agent id>` and `/cloud/uploads/<session id>` each stand for one agent's sandbox. Not to be confused with *sandbox* (one agent's container) or *runner* (a paired machine of the owner's, which Pi does not show at all).

**Where it runs / Where it works.** Pi's two labels for the place of a session: "Where it runs" on the start screen (the plugin's dropdown: "Cloud", "This device", other machines, then "Choose a folder…" or "Choose a repository…"), and "Where it works" on a button under an open session's message box (Pi's own). The place is settled when the session first starts and never changes.

**Placement** (`Placement`, `placements.ts`). What the plugin remembers per Pi session: where it lives (`unknown` until its first start, `here`, or `cloud`), through which connection, which agent it shows when that is not the session's own id, and the *archived flag*. Kept in Pi's store. The list of placements at `cloud` is what the plugin publishes as "which session shows which agent".

**Archived flag** (`Placement.archived`). Per cloud session: whether its agent was last archived (or restored) to match the session. Pi tells the Worker when the session's archived state differs from the flag; the *look* changes the session when the Worker's state differs from the flag. It is the whole of the two-way archive sync.

**The look** (`SessionList.look`). The plugin's once-a-minute comparison, on Pi's server, of the Worker's agents with Pi's sessions: it makes a session for each unarchived, non-runner agent that has none and is at least 2 minutes old, and makes each session's archived state follow its agent's. It runs whether or not a page is open and only while Pi runs. Not to be confused with the *list refresh*.

**List refresh** (`useFreshList`). The plugin's reading of the Worker's agents and approvals into the list it keeps, every 5 seconds while a part of Pi's page that needs it is on screen and the page is visible (a cloud session's message box, or the open "Archive" fold). It feeds the approval cards and the chips. Between refreshes, and whenever no such part shows, the kept list is as old as its last read; nothing on screen says how old.

**Connection** ("Cloud agents", `tmustier.cloud.connection`). The one thing in Pi that holds the Worker's address, a reference to its token in Pi's vault, and the kept lists. "Connected to *url*" means an address and a token are stored, not that the Worker answers. Pi's roles on it are "Read" (Viewer), "Run agents" (Participant) and "Configure" (Admin).

**Session link.** The socket from Pi's server to the Worker over which one cloud session's chat runs (`GET /sessions/:id/connect`). An agent holds one at a time; a new one closes the last. Messages typed in Pi travel over it and do not pass through the Worker's message route that the page, CLI and Slack use.

**Pi's dot.** The blue dot Pi puts on a session's row when something new arrived while it was not open. Pi's own. It is unrelated to the Worker's *unread*: it lights for any new activity (including a child's run that is not *owed*), is cleared by opening the session in Pi, and neither sets nor clears anything on the page.

**Pi's Archive.** The fold named "Archive" at the foot of Pi's session list. With the plugin on, it is the plugin's replacement: Pi's own archived sessions and the Worker's archived agents (marked with a cloud) in one list, newest first. Pressing a row "restores and opens it". In Pi, "Archive" on a cloud session also *stops* a working agent first, which the page's "Archive" never does.

**Delete…** (Pi). Pi's own removal of a session. For a cloud session the plugin turns it into archiving the agent and its family (stopping them first if busy); nothing on the Worker is deleted, and the agent then shows under Pi's Archive as a cloud row.

**Someone.** Pi's label on a message whose sender it does not know. A message queued from the page, the CLI or Slack shows under this name in a cloud session until the agent takes it.
