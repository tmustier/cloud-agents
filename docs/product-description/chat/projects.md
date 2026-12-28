# Projects and an agent’s repository

## Summary

A project groups a family and can set sharing and the repository for future starts. It is not the checkout. Changing a project’s repository or moving a conversation does not change the files or repository of an existing agent.

## The simple case

Make “Garden” from [New agent](../start/new-agent.md). It is immediately selectable even before it has a row in the list. Move an existing family into it from the chat’s More menu. Its old repository stays with it. A later start in Garden can use another repository entirely.

## The interaction, event by event

### Starting

The owner’s menu says “Put in a project” or “Move to another project”. “Move to a project” opens with the current choice. It offers “No project”, named projects with repository notes and “New project”. The latter asks for a name. On a phone, More also shows the project and agent’s own repository when available. The list filters by project but does not put project names on rows. The chat title is not a project label.

### Ending at once

“Cancel” closes the form. An unchanged selection cannot be submitted. No destination-sharing sentence appears until the selection changes. When there are other members, the changed choice describes replacement sharing: private, readable by the workspace or promptable by it. The owner can back out before Move.

### Becoming a run

“Move” follows parents to the head and moves the whole family, including siblings and descendants. Sharing is reset to the destination’s setting, falling back to the workspace setting, also for No project. A new project is created before moving; failure of the second operation can leave an empty project.

### While the agent works

The move does not restart a run. The next list read can change the project shown in More, filter choices and which members still see the family. A move can make existing conversation history visible to others. Repository-scoped access still follows the agent’s actual repository.

### When it ends

Settings lists projects by name including empty ones. Its count is non-archived heads, not all children. “Repository” changes only the default checkout. Explicit sharing changes apply to current agents too; “Workspace default” applies to future starts while leaving existing grants alone. “Remove” has a confirmation and leaves agents in no project with their existing repositories. This is different from using Move to reset sharing.

```mermaid
stateDiagram-v2
    [*] --> Current
    Current --> Choosing: open menu action
    Choosing --> Current: cancel
    Choosing --> Creating: new project
    Creating --> Moving: saved
    Choosing --> Moving: different place
    Moving --> Current: refreshed
    Moving --> Choosing: refused
```

Source: `web/project-move.tsx`, `web/chat.tsx`, `web/settings-projects.tsx`, `web/project-picker.tsx`, `src/agent-projects.ts`, `src/control.ts`, `test/agent-projects.test.ts`.

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | More sheet or menu | An open dialog is not a swipe-back target. |
| The agent’s state | Working or at rest | Move does not ask the agent to stop. |
| Whose agent | Owner manages projects | Shared chat controls do not include Move. |
| Kind of agent | Head or child | Moving either moves the same family. |
| Keys held | Enter in name submits when valid | Escape dismisses the native dialog. |

## Cancel and interrupt

| | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | Stop does not edit a project | Moving is not a Stop request. |
| Another message | Writing in chat is separate | A message reaches the same agent ID. |
| Go elsewhere | Unsubmitted form can be lost | The requested move can still finish. |
| Agent finishes, asks or fails | The choice is independent of status | An answer belongs to the same chat. |
| Another approval or question | The dialog is not an approval | Other requests can wait in their chats. |
| Another wake | A project is not a wake source | A running schedule is not recreated. |
| Reload | Local choices are lost | Read the current membership again. |
| Hide and return | The draft name is local | The server can finish while hidden. |
| Network loss | Unavailable project list blocks Move | A created destination can outlive a failed move. |
| Sign-in ends | Sign in to load projects | Recheck the resulting access after return. |
| Another device or member | The options are a snapshot | A changed destination can reject the request or change the result. |
| Target changes | Rename preserves project identity | Removing a project detaches its agents. |
| Window or touch changes | Phone and wide use a dialog | A cancelled touch does not move a family. |

## Interactions with other systems

**Access and sharing.** A project belongs to its owner. Sharing its agents gives other members, including admins, access to those agents but not to the project, its ID or its name. The agent’s repository is separate and can still appear. See [Sharing](sharing.md). Changing destination can override a previously private child.

**What is kept, and where.** The Worker keeps project IDs, names, repository defaults and optional sharing. Names are trimmed, internal spaces collapsed, unique ignoring case and 1–60 characters long.

**Parents and children.** “Whole family” includes agents above the selected chat, not just those it started.

**Archived agents.** Archived heads are excluded from the Settings count, not necessarily from membership changes.

**Offline and reconnection.** A failed move displays a notice; moving is not queued for offline delivery.

**Other devices and members.** A member can see an owner’s project label without having project management rights.

**Notifications and unread.** A move does not answer an outstanding question.

**Slack, the command line and Pi.** A repository-only start can select the oldest matching project; several projects may share a repository.

**Phone and desktop.** List filters cover represented projects, not a directory. Use Settings or the picker to find empty ones.

**Keyboard and assistive technology.** The choices are grouped as “Project”. A blank new name keeps Move disabled.

## Edge cases

The numeric count can be zero while an archived family still belongs. “No project” is a destination, not a removable record. A project chosen by name can later be renamed while the agent keeps the same ID.

## Open questions and verification

Observed creation in Chrome preview. Read the whole-family move, default sharing, removal and repository rules in source and project tests. Did not test a live multi-member permission change.

Verified against tmustier/cloud-agents commit `5985339`.
