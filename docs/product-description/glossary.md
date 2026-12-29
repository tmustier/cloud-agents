# Glossary

Words in quotes are labels a person can see. The same state has different names in some clients; this is not a proposed renaming.

## The surface

- **Page**: the browser interface, including an installed copy. **Phone** or **narrow**: below 860 px. **Wide**: from 860 px, list beside the main view. **Roomy**: from 1200 px, room for a work panel as well as the chat. Touch, width and keyboard availability are not the same test.
- **List**: the owner’s families plus shared work, organised by whose move it is. **Row**: a link and summary for a head or expanded child. **Section**: a named group that can often be folded. **Filter**: a project choice, not an agent search.
- **Chat**: an agent’s conversation and controls. **Bar**: buttons along its top. **More**: a sheet on a phone, a menu on a wide screen. **Dock**: the message area and actions near it. **Panel**: Changes, Desktop or a portal. **Palette**: search and available commands.

## The objects

- **Owner**: whose account, sign-ins, costs, approvals and attention apply. **Member**: someone in the workspace. A member with **read** access can inspect shared work. **Prompt** access can also address it. The writer need not be the owner or an admin.
- **Agent**: a durable conversation and the work done there. **Task**: the initial request. **Project**: a grouping, sometimes linked to a repository. **Head**: root of the tree in this view. **Child**: an agent started by another agent. **Family**: a head and its descendants. The target of a downward action need not be the head.
- **Entry**: numbered item in history. **Turn**: work grouped by the reader’s input. **Run**: work the agent is executing, which can settle several submissions. **Operation**: a particular submitted request with its own identifier. **Step**: an action or tool call in that work. **Wake**: news which can cause another run without a new owner message.
- **Sandbox**: a replaceable Linux machine. **Runner**: a paired machine. **Desktop**: the cloud machine’s shared display and input. **Portal**: an authenticated window on a server in the sandbox. **Live page**: a self-contained attachment, not a portal. **Change** may mean a repository diff, a proposed edit to a gated action or a before-and-after pair; their controls differ.
- **Schedule**: a time or repetition, a message and sometimes a script. **Watch**: a registration for GitHub or Worker news. **Landing**: how far a reported branch has progressed. A watch ending is not proof a release landed.

## State

- **Busy**: a run is active, including waiting for approval. **At rest**: no run to interrupt. **Held up**: a provider retry. **Parked**: a particular tool waiting for a signal. **Stopped**: a deliberate agent stop; the square in the composer instead interrupts a run.
- **Owed**: this run can produce unread work for the owner. **Seen through**: the last entry covered by a read receipt. **Unread**: new owed work beyond it, or a manual reset. **News**: a count can include unread answers and requests for attention. It need not count families like the list does.
- **Needs you**: an approval, question, relevant failure or missed run. A genuine open question can outlive reading. A guess about the answer cannot keep a read chat actionable by itself. **Ready**: news or a timed return. **Working**: active, retrying, or going on by itself with work it is in the middle of. **Waiting**: the mark of the last of these. **Done**: no nearer claim on the ordinary list. Not a certification of success.
- **Pinned**: a family promoted by a member’s pin. **Place**: [Focus, Threads, Scheduled or Archive](list/places.md). **Later**: deferred until news or a time. **Scheduled**: the owner’s jobs, one-offs, Worker watches and what was put off, including paused jobs. **Quiet**: can refer to older rows folded within Done or a turn with no new answer. **Archived**: put away; not synonymous with backup or deletion of the conversation.
- **Mark**: a family’s winning sign. **Line**: words about the current need, activity or result. **Judge**: smaller model used to label an answer. **Unsure**: the interpretation could not be established; it is not an explicit ask.

## The interaction

- **Send**: give a message at the next opportunity; while busy this normally **steers**. **Queue after this run**: a follow-up. A queued message is accepted, not necessarily consumed. **Withdrawn**: recorded for the reader but not input to a future run.
- **Question**: an agent’s explicit request with an identity, optionally a recommendation and choices. **Skip**: close without starting a reply. **Suggestion**: inferred from the last answer. It is not an approval.
- **Approval**: release or refuse one prepared tool call. **Send back with this change**: refuse that version with a reason. **Held press**: a local choice not yet dispatched. **Undo**: prevent that dispatch; not a reversal of work already done. **Restore**: reactivate archived work without recreating registrations that ended.
- **Plan**: steps and progress within a task; a provider’s plan ring is instead subscription availability. **Topics**: several matters and where each stands. **Context**: space used in the measured model’s prompt. **Compaction**: reduce that context without removing the old visible conversation. **Cache**: reused input in a model request or, separately, a local copy of a conversation.

## Other interfaces

[Slack](interfaces/slack.md) routes answers to particular inputs and threads. The [CLI](interfaces/cli.md) can address an operation or call directly. [Pi](interfaces/pi-plugin.md) has its own session, list and inbox. [Agent instructions](interfaces/agent-instructions.md) describe how another model is told about those readers. See also [objects](foundations/objects.md), [state transitions](state-machines.md) and [interrupts](cross-cutting/interrupts.md).
