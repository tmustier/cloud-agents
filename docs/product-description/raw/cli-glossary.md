# New terms from the `cli` cluster

In the glossary's style; for merging into [glossary.md](../glossary.md).

**Invocation.** One run of the `cloud-agents` program: a command, its arguments, one or a few requests to the Worker, some printed lines and an exit code. The CLI keeps nothing between invocations except the address and token, so every invocation starts from an agent's id typed or pasted by the owner.

**Operation, operation id** (`operationId`). The Worker's handle for one message given to an agent and the turn that answers it. `send` prints it (a UUID); an agent's first message has the id `task:<agent id>`, which `start` does not print. An operation is `queued` or `running` while pending (shown by `status`), and then *settles*. It is narrower than a *run*: a run with three queued messages is three operations. The page never shows the word; it is the CLI's and the agents' (`agent_send`, child results) unit.

**Settle.** An operation settles when its turn is over: as `done` with the text of the last answer, or as `unanswered` with a reason (`aborted`, `no_model`, `not_found` for an id the agent does not know, and the failure reasons of a run). `wait` and `--wait` hold until then. Settling is earlier than the *judge* and says nothing about whether the answer asks something.

**Unanswered.** The CLI's word for an operation that settled without an answer, whatever the cause: stopped, failed, or unknown. The page has no single word for it (a stop shows nothing; a failure shows "The run ended: …").

**Fleet tree.** What `ls` prints: every listed agent on one line, children indented two spaces per generation under their parent, roots newest-created first and children oldest first. It is ordered by creation, not by need or recency as the page's list is, and has no groups.

**Bracket.** The part of an `ls` line in square brackets: the *run state* word, then, each only when it applies, `archived`, `sandbox` (the container is awake), the cost so far as `$0.0000`, and sharing (`shared to view`, or `bob's, to prompt` for another member's agent).

**Abort.** The CLI's and the API's name for *stopping a run* (the page's Stop button). `cloud-agents stop` is *stopping an agent*.

**Runner token, API token.** Two bearer secrets the CLI handles: the *API token* identifies a member to the Worker (made by `tokens create`, shown once, kept in `~/.config/cloud-agents/config.json`); a *runner token* (`rnr_…`, made by `runners add`, shown once, kept with `--save` in `~/.config/cloud-agents/runners/<id>.json`) lets one machine connect as that runner.
