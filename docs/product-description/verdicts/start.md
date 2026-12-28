| ID | Verdict | Reason and evidence |
| --- | --- | --- |
| ST1 | gone | The picker form is outside MessageBox. Enter on a new Garden project in preview kept /new and the existing task, without starting work. |
| ST2 | fixed | Typed retry identity covers the submitted settings and content. The offline browser test checks same settings then changed thinking (web/new-agent.tsx). |
| ST3 | fixed | A delayed start returned to a different chat before the fix. The same Chrome sequence stayed at /a/notes afterward; navigation checks the original form and address. |
| ST4 | fixed | The heading says Starting agent… and the setup card is inert. Leaving is possible but does not cancel an accepted task (NewAgent). |
| ST5 | fixed | A tab keeps the outstanding request ID with a fingerprint across reload, so resubmitting unchanged is idempotent. Independent tabs still have independent submissions. |
| ST6 | fixed | A second form in this tab waits for the pending start without mounting an editable duplicate. Covered by test/offline.e2e.test.ts. |
| ST7 | fixed | Project and repository failures retain available choices, show a notice and offer Try again. An unresolved requested destination cannot silently start elsewhere. |
| ST8 | gone | ProjectPicker has a permanent New project action and offers the typed name when search is empty. |
| ST9 | kept | Filters represent active families. Empty projects are accessible in the picker and Settings; adding all of them to the list would change the strip’s scope. |
| ST10 | fixed | MoveDialog explains whole-family movement, retained repositories, replacement sharing and destination access, rather than implying the setting follows the agent. |
| ST11 | fixed | Destination text compares the normalized No project value to the initial choice before showing (web/project-move.tsx). |
| ST12 | duplicate | H-21. The wide chat header does not label the repository. The list can show project and Move shows membership; no extra chat banner added (web/chat.tsx). |
| ST13 | fixed | Remove names the project, explains No project and retained access, and shows the total with up to ten names, including children and archived agents. Keep cancels before confirmation. No Undo offered. Chrome and offline sharing test. |
| ST14 | fixed | Move now says each agent keeps its repository. Settings now calls the project default “Repository”; it does not change existing checkouts. |
| ST15 | fixed | Alt+Shift+Enter in an owned projectless chat opens project=none. Alt+Enter reaches an available queue; it does not discard a draft to open New agent (web/chat.tsx, web/palette.tsx). |
| ST16 | fixed | Missing-project, missing-GitHub-login and timeout notices use owner-facing language in web/api.ts and web/hooks.ts. |
| ST17 | kept | Automatic naming remains a 60-character fallback until a judged title is available. Rename is the owner override (src/outcome.ts, src/agent.ts). |
| ST18 | kept | The wide root deliberately mounts New agent next to the list. A different idle screen is a product choice (web/main.tsx). |
| ST19 | kept | The page still lacks explicit runner, branch, initial name and network controls; adding CLI-level setup is a new flow. |
| ST20 | gone | The project-heading + buttons are gone. A list + and a separately labelled attachment button remain (web/agent-list.tsx, web/message-box.tsx). |
| ST21 | fixed | Settings uses the same project counts as the list. Explicit sharing and removal show the full number of agents, with “Show them” for the first ten names and the remaining count. AgentProjects.affected and the offline browser test cover children and project access; storage test covers archived heads. Context-specific command labels remain. |
| ST22 | fixed | forMember omits the project ID and name for read and prompt shares. A project grant shares its agents, not the project. Offline checks cover the owner, a member and a second admin across /projects, /list, /agents?shared=1 and page bootstrap. |
| ST23 | gone | The list and its approval data use a single refresh with one failure notice (useAgents). |
| ST24 | fixed | New: a stale explicit project address could fall back to a different remembered project. It now requires an explicit place choice (NewAgent). |
| ST25 | fixed | New: moving a child also moves ancestors and siblings, not just its descendants. MoveDialog now describes Control.moveAgent’s full family scope. |
| ST26 | fixed | New: when a repository lookup failed, Retry and a repeated reason pushed the thinking choices under the phone keyboard. Moved Retry beside the reason and verified at 390 × 383 including the offline test. |
