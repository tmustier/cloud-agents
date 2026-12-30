# What an agent knows about the person at the other end

## Summary

The last answer has several readers. The owner usually sees it with the work folded. A smaller model can turn it into a list line and suggested replies. A child’s first answer travels back to its parent, not necessarily to the owner. A Slack reply goes to the input’s thread. A later wake is a **new turn**, not a subscription to every later answer. Those distinctions explain several otherwise surprising differences between interfaces.

This describes the instructions and their effects. It is not a second prompt. The wording actually given to an agent lives in `src/agent.ts` (`buildPreamble`, tool descriptions), `src/agent-rules.ts`, `src/connector-policy.ts` and the tools available to that particular agent. The original [26 December reading and sample](https://github.com/tmustier/cloud-agents/blob/product-description/docs/product-description/interfaces/agent-instructions.md) concern an earlier prompt.

## The simple case

The owner asks a parent to fix a problem. It starts a child to check the release. The child opens a watch and ends its first turn with “The checks are running”. The parent gets that answer. When GitHub later reports success, the **child** wakes. It knows its parent’s id and that a later turn stays in the child’s own chat. It can send what it learnt to the parent. The parent can then report to the owner. Merely writing “I’ll let you know” creates no delivery route.

## The interaction, event by event

### Starting

The agent is told whose account it works under, its working folder and whether execution is on a Linux sandbox or a paired runner. In a sandbox the working files can be restored from the last save, while live processes do not survive replacement. Runner tools act on the owner’s machine, not on a backed-up copy. A scheduled message can wake either kind of agent; bash scripts on schedules and `network_route` are offered only for a cloud sandbox. A saved file goes to the agent’s actual machine. Available projects, local instructions, skills, connectors and user-provided directions affect a particular conversation. An agent need not have the same set of tools or sign-ins as another.

Each connector its owner added is listed with what the agent may do there, or with why it doesn’t work and who can mend it. `tool_search` for one that doesn’t work says the same and leaves out other accounts of that service; it reads the connections anew first, so a sign-in finished meanwhile counts. Its owner can sign in from a card (`connect` in `ask_owner`), and a waiting agent has the tools at once.

A line such as `[source=agent author=… requester=…]` identifies the delivery, separately from text a person writes. A member’s prompt still uses the owner’s budget, tools and approvals. The message visible in a bubble need not contain that line. When it lacks the small model’s interpretation, the page’s fallback drops routing text and keeps identifiers such as `user_id` intact.

### Ending at once

An agent may answer without a tool. A wait can end a turn before a task has finished. A sentence beside a tool call is progress. If the last step fails or returns no text, the judge and automatic alert do not borrow an earlier sentence. An empty reply gives the list and CLI “Finished without an answer” unless another status takes precedence. The chat keeps the progress inside the work fold and shows a final error outside it. A bare `NO_REPLY` on a qualifying quiet turn keeps the previous result and does not create fresh unread work. An answer of one emoji is as quiet, and shows on the message it answers. Neither is a substitute for a newly opened explicit question, and prose saying nothing happened is not the same as the marker.

### Becoming a run

| What the agent does | Where the result goes |
| --- | --- |
| Replies to an owner or member message | The shared conversation if shared. Attention and automatic alerts still belong to the owner. |
| Answers a Slack input | The linked thread can get that input’s answer. Later page work is not automatically mirrored. |
| Starts another agent | The starting task has a reply route to its requester. With `wait` the requesting call can park; otherwise the report can wake the requester. |
| Sends another agent a message | Its response goes to that sender. Several operations settled by one answer can travel together. Silence on an asynchronous message does not require a reply to a reply. |
| Schedules or watches | The registration, not the statement of intent, is what wakes the agent. A later answer is not automatically forwarded to the original parent or Slack thread. |
| Asks a question | `ask_owner` supplies the current set. Decisions show under the answer in chat. A child working only for a parent has that parent to ask. |
| Requests a gated action | The actual call asks for approval. A matching Gmail confirmation can use the same decision once. A separate prose “yes” or preliminary choice does not authorise the call. |

### While the agent works

A short description supplied to the command tool can be the step seen in the chat and list. A tool can be running, waiting on an approval, sleeping until a child returns, or finished while the agent continues. A question, plan, topic list and command can all be present at once. A blocked or unavailable tool can fail without failing the whole run.

The agent is told the owner can watch or operate the desktop, and that an app can be opened through a portal. An uploaded file can appear below a fold with a note. A before-and-after pair has a joint caption. A local file path in the answer is not itself a download link. Embedded pages can put a proposed answer into a composer without sending it. A map can expose individual places for selection. See [what the agent made](../chat/made-things.md).

### When it ends

The agent is asked for a self-contained result and links, then anything needed from the owner. The page recognises “Chose for you”, “Checked”, “Not checked” and “Left open” as a summary strip. The rest can fold. This is a display convention, not evidence that a check actually ran. The owner can open the steps and tool results. A final empty message does not promote an earlier progress line to the answer. A failed turn keeps its error and folds the progress with the work.

In the threads of the repositories that `ANSWER_CHECK_REPOS` names, a second reader gets the answer first: the agent's own model at low effort, with the last few messages, the answer, and what is shown and asked beside it. It sees none of the work. It looks for one gap that the owner would have to write back about and that the agent can close itself, such as an unexplained failure or a part of the message left out. If it finds one, the agent gets it as a message from “Second reader” and gives its answer again, once for each time it was woken. The owner is told of the last answer only, but someone with the chat open sees the first one written. A question put with `ask_owner` shows at once, before the check. An answer stands when the reader fails or takes over a minute, and a message from the owner in the meantime goes first. Answers of helper agents and on the Antigravity CLI are not checked.

The judge normally gets up to the last 6,000 characters of the answer, the triggering message and, where relevant, an earlier open question and the original task. It can propose a title, a line of up to 120 characters and up to three replies of up to 60 characters. It does not see the entire investigation. The automatic alert can include up to the last 2,500 characters of the answer. A phone notification can be shorter still. An explicit alert can be up to 3,000 characters, and a delivered copy of the same question can suppress the automatic one. An unrelated alert cannot silence another question or a subsequent failure. A failed alert is a failed tool step, not a separate permanent banner.

Source: `src/agent.ts` (`#submit`, `#runAsked`, `#lastSaid`, `#judgeRun`, `#tellOwner`, `#reconcile`), `src/last-said.ts`, `src/answer-check.ts`, `src/outcome.ts`, `src/asks.ts`, `src/watchdog.ts`, `src/connector-question.ts`, `web/chat-rows.tsx`.

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | The agent is told its owner often reads on a phone. | The same answer can be shortened, folded or displayed in a different client without changing what was written. |
| State | A question, approval, retry, wait or failure can outlive the last text. | A new owner message can supersede an ask. A non-person wake does not answer it. |
| Access | A shared writer is not the owner. | A member can steer a run while only its owner can decide a gated call. |
| Kind | Parent id and machine type affect the instructions. | Switching models changes future requests; it does not move a running machine. |
| Keys | A typed reply, selected choice and approval are different inputs. | The agent receives an accepted answer, not the keys or a withdrawn local choice. |

## Cancel and interrupt

| Event | What the agent or requester can know |
| --- | --- |
| Stop | An interrupted run need not have a final sentence. A stop event can name the actor. A withdrawn message is a transcript record, not a future prompt. |
| Another message, failure, question or approval | A steer can arrive at a model boundary. It cannot edit a tool already parked for a decision. Asking again can replace earlier choices. |
| Leave, resize, lock or reload | The agent can keep working without a viewer. A hidden page can send pending decisions early. |
| Watch, schedule, child result or shared writer | The delivery source identifies the new event. Only an actual registration can guarantee an opportunity to react later. |
| Lost session or stream | The page can miss a result the agent has already committed. A dropped model request and a disconnected reader are different failures. |
| Archive, parent Stop, another device or changed target | A self-archive is reconsidered after the run. An open explicit ask, or uncertainty about an answer owed to the owner, can keep it visible. Owner Archive has its own consequences. |

## Interactions with other systems

The platform’s prompts, the owner’s standing instructions, repository instructions and tool-enforced gates are different sources. A model’s promise does not install a watch, create an approval or deliver an alert. A result in a task’s own chat is not proof of delivery elsewhere. The agent sees a replacement notice on supported tools, not a complete inventory of unbacked work. The watchdog can inspect stalled progress; it cannot infer everything done on a runner or in a web app.

## Edge cases and verification

Compared preamble, ask and approval tools, outcome limits, fallback, withdrawal and routing code. Offline tests cover quiet outcomes, child and async replies, changes to asks, stopped approvals and self-archive. Tested the small-model fallback and identifiers as units. This does not test whether every real model follows the prompt, actual alert delivery, or every runner’s tools. [Instruction findings](../verdicts/instructions.md).
