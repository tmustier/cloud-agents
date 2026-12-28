# The Settings screen

## Summary

In the list, open “Settings and more” (⋯), then “Settings”. `/settings` replaces the chat, not the list on wide screens. The sections, in order, are Models, GitHub and other keys, Connections, Your details, Secrets, Voice, Projects and Workspace. The name of the signed-in person is at the foot. Workspace is shared; the credentials belong to the person looking. Voice choices belong to this browser.

Source: `web/agent-list.tsx`, `web/settings.tsx`.

## The simple case

An admin scrolls to Workspace → New agents and selects “Workspace can prompt”. The default has not changed yet. The warning names the **owner** of each future agent, not necessarily the admin: workspace members can ask that agent to read the owner’s other agents and run commands with the owner’s sign-ins, connections and secrets at their cost. “Cancel” restores the saved choice. “Save” changes the starting point for future agents, not existing ones.

Source: `web/settings-workspace.tsx`, `web/workspace.ts`.

## The interaction, event by event

```mermaid
stateDiagram-v2
    Reading --> Rows
    Reading --> Notice: section unavailable
    Notice --> Reading: foreground or reconnect
    Rows --> Editing: Add or Change
    Editing --> Rows: Cancel
    Editing --> Saving: Save
    Rows --> Confirming: Remove
    Confirming --> Rows: Keep, Escape or press elsewhere
    Confirming --> Saving: confirm
    Saving --> Editing: form error
    Saving --> Reading: accepted
```

### Starting

Sections read separately. One can show “Loading…” or a failure while another is usable. Models and Keys each need the provider list. Your details supplies billing addresses to Secrets. Voice can show local choices even without the Worker.

### Ending at once

An invalid name, missing value or incomplete payment card keeps the main button unavailable. Changing the open form within a section can discard unfinished text. Removing a stored value generally changes the action to a question beside “Keep”. Escape or pressing elsewhere disarms that question, not an ordinary form.

### Becoming a run

No chat run starts. A form submits its values; an immediate choice such as a card’s billing address sends at selection. Model sign-in begins on opening its panel. Voice preferences save as they change.

### While the agent works

The saving control is disabled, not the whole screen. A server error stays with the form when it is still open. Each provider has its own sign-in steps. Settings does not pause running agents.

### When it ends

After a successful write the affected section normally reads again. The form closes, or a sign-in offers “Done”. A replaced secret is not revealed. A replacement dated today may look identical to the previous row.

Source: `web/settings-part.tsx`, `web/hooks.ts`, `web/settings-*.tsx`.

## The parts

### Models

Heading "Models". Under it: "Agents use the models of the providers you are signed in to. A subscription’s sign-in is renewed by itself."

One row per provider, named by its subscription where it has one: "Anthropic (Claude Pro/Max)", "OpenAI (ChatGPT Plus/Pro)", "OpenRouter", "OpenCode Go". The grey line is one of "Not signed in", "Signed in since 14 Dec 2026", or "Uses an API key, paid by use, since 26 Dec 2026". Buttons, as they apply:

| Button | When | What it does |
| --- | --- | --- |
| "Sign in" / "Sign in again" | the provider has a subscription sign-in; "again" when signed in that way | opens the sign-in panel (below) |
| "Use an API key" / "Replace the key" | the provider takes a key; "Replace" when a key is in use | opens a password field "*Provider* API key" with "Save" and "Cancel" |
| "Sign out" | signed in either way | risky: "Sign out?" and "Keep"; then removes the sign-in |

A provider has one sign-in at a time. Storing an API key for Claude while signed in with the subscription replaces the subscription sign-in, and signing in replaces the key; neither button says so. The key's value is not checked: anything is accepted and shows as "Uses an API key…".

**The sign-in panel.** Opening it starts a sign-in on the Worker at once and shows "Asking the provider…". Then one of:

- *A code to type at the provider* (ChatGPT): "Open the provider’s page, sign in, and type this code there:", the code in large type ("ND75-5SR1P") with a copy button, a button "Open auth.openai.com" (new tab), and "This page goes on by itself once the provider knows it’s you." The page asks the Worker every 2 seconds. Under it: "Use a link instead" and "Cancel".
- *A link, then a code to paste here* (Claude): a button "Open claude.ai" (new tab), a text field labelled with the provider's own question ("Paste the code Anthropic shows after you sign in:"), "Continue" (greyed while empty) and "Cancel".
- *A link whose last page is pasted here* ("Use a link instead"): the button to open the provider, the note "After you sign in, the browser tries to open a page on this device that isn’t there. Copy that page’s address and paste it below.", a field, and "Use a code instead".
- *A choice*, if the provider asks one the Worker cannot answer for the person: the question and one outlined button per option.

It ends as "Signed in." with a "Done" button (the row above already reads "Signed in since …", and every model picker in the page re-reads its models), or as a red notice with the reason in one line ("The provider said: …", "The provider refused that code.") and "Try again", the other way where there is one, and "Close".

Closing the panel by any means (Cancel, the row's button again, opening "Use an API key" on any row, leaving Settings) ends the sign-in on the Worker without a word. A sign-in in progress also ends when: the same provider's sign-in is started anywhere else (another tab or device of the same person; the first panel then shows "This sign-in is over. Start it again."), 20 minutes pass, or the Worker restarts. Returning from the provider's tab to find the panel gone or over means starting again and getting a new code.

> Technical note: sign-ins in progress live in the memory of the person's `Control` object, kept awake by a 15-second timer while one waits. Nothing about them is stored.

Source: `web/settings-models.tsx`, `src/logins.ts`, `src/index.ts` (`/logins`, `/credentials`), `src/models.ts` (`signIns`), `test/logins.test.ts`. Seen in the preview: code flow to "Signed in."; the paste flow refused and "Try again"; "Sign out?" / "Keep"; text typed into the paste field gone after leaving and returning.

### GitHub and other keys

Heading "GitHub and other keys". Under it: "Agents never see these. GitHub’s is added to their requests to GitHub, outside their machines."

- A "GitHub" row is always there: "No token" with "Set a token", or "Token set on 16 Nov 2026" with "Replace" and "Remove" (risky). The form adds an outlined button "Make a token on GitHub" above the field "GitHub token"; it opens `github.com/settings/tokens/new` in a new tab with the description "cloud-agents" and the scopes `repo`, `workflow`, `read:org`, `admin:repo_hook` filled in.
- One row per other stored key, named exactly as stored ("slack-bot"): "Set on 16 Nov 2026", "Replace" (field "New value of slack-bot") and "Remove" (risky).
- "Add a key" at the end opens: "Name, such as slack-bot or cloudflare-observability", "Value", "Save", "Cancel". Under them, once a name is typed and wrong: "Name it with letters, digits, dots and hyphens." (underscores also pass) or "That name is already in use. Check Model sign-ins or the keys above."

The names matter and the screen does not list them. The product looks for keys called `slack-bot`, `cloudflare-alerts`, `cloudflare-observability` and `cloudflare-analytics` (the last turns on Cloudflare costs in [Usage](usage.md) and the daily cost check); any other name is stored and used by nothing unless something asks for it by that name. They are documented only in the repository's README.

“Add a key” reserves provider IDs, existing keys and `github`, even if a provider has no active sign-in. Use the named row to replace a key. The GitHub token link opens GitHub in another tab.

Source: `web/settings-keys.tsx`, `web/settings-models.tsx`.

### Connections

“Add a connection” opens the directory. Pick a service, supply a key, sign in, or supply the service’s app details when asked. In a normal browser the sign-in takes over the tab; a successful return scrolls Settings to Connections and identifies the connected service. A standalone home-screen app can take a separate browser path. A connection still starting is checked every two seconds. “Not signed in yet” and “Couldn’t connect” are settled states with actions, not progress indicators.

A working service says how freely agents can use it. “Manage” opens access controls where available, counts of tools offered and needing approval, and “Disconnect” with a second press. Some services accept “Add another account” as a new named connection. Others manage addresses within one connection: the default is identified and a link opens a separate sign-in for another account.

“Add one by its address” asks for the server’s tool prefix, HTTPS address, description, authentication and access. A server using a key is registered before its key is set. For an OAuth server, a failed attempt to **start** sign-in removes the new registration and leaves the form and error. Leaving after reaching the provider is different: the service may remain unfinished, with “Sign in” or “Try again” and “Remove”.

Source: `web/settings-connections.tsx`, `web/connector-forms.tsx`, `web/connector-directory.tsx`, `src/index.ts`.

### Your details

Phone, email and named addresses are details for filling forms, separate from login email and secrets. Enter a phone with its country code. An address can be made the default, edited or removed. A card can refer to one of these addresses. These are details the agent can ask to read.

Source: `web/settings-details.tsx`, `src/addresses.ts`.

### Secrets

“Every agent” and repository headings separate scopes. A repository overrides the same name for every agent. “Add a secret” asks for a variable name, repository (blank for every agent), value and how agents get it. A duplicate within one scope is refused, including if someone else just added it. “Replace the value” changes only the value. “Remove” asks again.

- “Added to requests”: name trusted HTTPS hosts, optionally paths, and a header when Authorization: Bearer is not right. The agent can use the secret without seeing it.
- “In the environment”: the agent and programs it runs can read and send the value. The warning is beside this choice.
- “Typed into pages”: a payment card (number, expiry, security code and name) or one line of text. “No asking” or “Ask first” decides whether typing needs approval. A stored row can switch that choice. Without addresses the row points to Your details; with one it names it; with several the billing choice saves immediately.

Source: `web/settings-secrets.tsx`, `src/secret-store.ts`, `src/secrets-api.ts`.

### Voice

Choose voice and language, drag “Speed” and “Pause before sending”, or press “Test” for a spoken sample. “Playing…” lasts through the sample. The preferences live on this device, not in another member’s settings or on a second phone. These are for the direct voice conversation, not the separate live call.

Source: `web/settings-voice.tsx`, `web/voice/prefs.ts`.

### Projects

“New project” appears once the project list loads. A row has its name, repository if any, agent count, optional sharing, “Change” and “Remove”. Removing it leaves agents in no project. Changing its sharing can change existing agents, unlike the workspace default. See [Projects](../chat/projects.md).

Source: `web/settings-projects.tsx`.

### Workspace

Everyone sees the directory, with names, IDs, roles, email or “No email on file”, and disabled rows. An admin can add a member, change name, email or role, disable someone else, or explicitly “Let in again”. Editing a disabled row preserves the block. The member ID cannot be changed. The deployment owner remains an admin. An email here does not grant entry through Cloudflare Access by itself.

“New agents” is read-only for non-admins. An admin can stage Private, Workspace can read or Workspace can prompt and save the change described above. Project or explicit choices take precedence.

Source: `web/settings-workspace.tsx`, `src/members.ts`, `src/index.ts`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow: replaces the list; back arrow "All agents" and swipe-back (not from inside a field); every part in one column; fields are 16 px so the phone does not zoom; opening a form opens the keyboard. Wide: beside the list in a column at most 760 px wide; no back or close control. The parts, words and buttons are the same at both widths. | Resizing keeps open forms and typed text. |
| The agent's state | No effect on the screen. A working agent gets a new or replaced secret at its next step; a removed sign-in, key or connection fails it at its next use, in its own chat. | Same. |
| Whose agent | Everything here is the reader's own. Another member's agent that the reader prompts runs with its owner's sign-ins, connections and secrets, not the reader's. | Changing the workspace default affects future agents; a project change can affect existing agents; described in [chat/sharing.md](../chat/sharing.md). |
| Kind of agent | Secrets go by the repository an agent started in, not by its project; an agent in no repository gets only "Every agent" secrets. Connections and model sign-ins apply to every kind, runner or sandbox. | No effect. |
| Keys held | Enter submits a valid form. Escape disarms a dangerous action. | Use Cancel to abandon an inline edit. |

Admin and member differ only in "Workspace": a member has no "Change", "Disable", "Let in again" or "Add a member", and reads the default as a sentence. The Worker refuses those requests from a member with "admin role required" whatever the page shows. Everything else on the screen is the same for both.

## Cancel and interrupt

"Before it becomes a run" is read as: a form is open or a button is armed, nothing sent. "While the agent works" as: a request is in flight, or a model sign-in or a connection's OAuth sign-in is waiting for the person at the provider.

| Event | A form open or a button armed | A request in flight, or waiting at a provider |
| --- | --- | --- |
| Stop | No effect; no agent is involved. "Cancel" or "Keep" is the local stop. | A request cannot be cancelled. A model sign-in is cancelled by "Cancel" or by closing its panel. An OAuth sign-in for a connection has no cancel; "Disconnect" removes it. |
| Sending another message meanwhile | Not possible from this screen. | Same. |
| Going elsewhere in the page | Every open form, typed value and armed button is lost without a question, at both widths. On a desktop a click on any agent in the list beside it does this. | The request completes on the Worker; its result is not shown. A model sign-in is cancelled on leaving. A connection's sign-in survives and shows as "Waits for you to sign in." on return. |
| The agent finishes, asks or fails meanwhile | No effect here. Wide: the list beside it updates. Narrow: nothing shows. | Same. |
| An approval or another agent's question arrives | Wide: the card appears above the list. Narrow: nothing shows until the owner goes back. | Same. |
| The agent is woken by something else | No effect. | No effect. |
| Reload | Everything typed is lost; all parts read again. | The request may or may not have arrived; the parts show the truth after reading. A model sign-in started before the reload is still alive on the Worker for up to 20 minutes but the page has forgotten it; pressing "Sign in" starts a new one and ends the old. |
| The page is hidden or closed and shown again | Every part is read again; open forms and typed text stay, and rows can change under them (a row whose form is open and which has gone takes the form with it). This is the path back from a provider's tab. | A code sign-in keeps being asked about while the tab is visible; browsers slow or stop that timer in a hidden tab, so the panel may catch up only on return (inference; not timed). |
| The network is lost | No change until a read or write. | Sections report failures separately; reconnecting refreshes them, not unsent edits. |
| The sign-in runs out | The page reloads itself to sign in again unless the cursor is in a text field at that moment; a form whose field has lost focus, or whose focus is on the role drop-down or a button, is lost in the reload. | The request fails with the sign-in notice and a "Sign in" button, which reloads. |
| Second device or tab, or another member | Rows changed elsewhere appear when this tab is next shown. Two tabs replacing the same value: the last one wins, silently. | Starting the same provider's model sign-in elsewhere ends this one: "This sign-in is over. Start it again." An admin disabling the reader ends the reader's access at their next request. |
| The target changes underneath | A key, secret, project or member removed elsewhere: its row and any form under it go at the next read. | A save on something just removed: the Worker's own refusal ("no such secret", "no such project") or, for keys and members, it is created again. |
| The window changes | Open forms are kept. The keyboard opening scrolls the field into view (the browser's doing). | No effect. |

## Interactions with other systems

**Access and sharing.** Each member has their own copy of everything but the member list and the workspace default. There are no workspace-wide keys or secrets. Changing "New agents" changes how every member's future agents are shared and none that exist. An admin cannot see or change another member's sign-ins, keys, connections or secrets.

**What is kept, and where.** Credentials, connections, contact details and projects are saved for the member on the Worker. The directory and workspace default are shared. Voice is local. Normal form drafts are not stored.

**Parents and children.** No effect. A child agent gets what its parent's owner has.

**Archived agents.** No effect.

**Offline and reconnection.** Each part fails by itself with its own notice and reads again when the page is shown again or comes back online. Nothing is queued.

**Other devices and members.** See the table. A change by an admin to a member's role takes effect at that member's next read of "Workspace".

**Notifications and unread.** None. A connection that stops working, a sign-in that expires or a key that is refused is discovered only when an agent fails for it or the owner opens this screen.

**Slack, the command line and Pi.** CLI alternatives include `login`, `creds key`, `connectors add`, `secrets set`, `users add` and `workspace sharing`. The web edit of a disabled person differs from adding that ID again via CLI.

**Phone and desktop.** The same screen. The only differences are the back arrow and the width of the column.

**Keyboard and assistive technology.** Labelled sections, grouped rows and notices with alert semantics. A changed destructive action is a new button, not a dialog.

## Edge cases

A change on another device is not a lock on an open form. The last replacement can win. An email already belonging to someone else is refused. A model sign-in can end when the panel disappears, even if the provider’s tab remains open. The directory’s “No email on file” describes a record, not a conclusion about how the reader got here.

## Open questions and verification

Seen in the preview: the eight sections, disabled member actions and the staged workspace warning. Secret conflicts and disabled-state preservation are covered by storage tests. Provider windows, genuine credentials and changes across devices were read from code, not tried. See [verdicts](../verdicts/settings.md).

Verified against tmustier/cloud-agents commit `f8ff6e2`.
