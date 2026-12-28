# The Settings screen

## Summary

Settings, at `/settings`, is one long scrolling screen of six parts, each under its own heading, in this order: "Models", "GitHub and other keys", "Connections", "Secrets", "Projects", "Workspace", and a last grey line "You are *name* (*id*)." It is where a person gives the product what agents work with: sign-ins to model providers, a GitHub token and other named keys, connections to outside services over MCP, secrets for agents' own requests, projects, and (for an admin) the members of the workspace and how their new agents are shared. Every value typed here goes in and is never shown again: lists show names, kinds and dates only.

Everything on the screen belongs to the person signed in. Each member has their own sign-ins, keys, connections, secrets and projects; only the member list and the workspace's sharing default are common, and only an admin can change those.

There is no "Save" for the screen. Each row has its own text buttons; some act at once, some ask once more, some open a small form with its own "Save". Nothing confirms a success except the row's grey line changing. It is reached from the gear icon in the list's bar ("Settings") and the palette command "Settings: sign-ins, keys, connections and secrets".

Not on this screen, although a person might look for them here: a default model (there is no such setting; see [start/new-agent.md](../start/new-agent.md)), the owner's standing instructions and API tokens (command line only), linking a Slack user, runners, and notifications (the bell in the list's bar; [global/notifications.md](notifications.md)).

## The simple case

On a phone the owner presses the gear at the top of the list. The screen slides in, headed "Settings" with a back arrow. Each of the six parts says "Loading…" under its heading and fills in by itself, in whatever order the six requests answer.

Under "GitHub and other keys" the row "GitHub" says "No token" with one text button, "Set a token". The owner presses it. A grey panel opens under the row with a button "Make a token on GitHub" (opens GitHub's new-token page in a new tab with the name and scopes filled in), a password field "GitHub token" with the cursor in it, "Save" (greyed until something is typed) and "Cancel". They paste the token and press "Save". The panel closes and the row now says "Token set on 26 Dec 2026" with "Replace" and "Remove". That change of the grey line is the whole confirmation.

Source: `web/settings.tsx`, `web/settings-keys.tsx`, `web/settings-part.tsx`; seen in the preview at 390×844.

## The interaction, event by event

All six parts are built from the same four pieces, so the phases are described once here and the parts follow.

- **A row** (`Item`): a bold name, a grey line of state, a line of text buttons, and under them whatever form one of the buttons opened.
- **An instant button** (`Act`): acts on the press.
- **A risky button** (`Act`, `isRisky`): the first press turns it into an outlined button with a question mark ("Remove?") and a text button "Keep" beside it; the second press acts. It stays armed until one of the two is pressed; there is no timeout, and pressing elsewhere does not disarm it.
- **A form**: a grey panel under the row or at the end of the part, with "Save" (or "Add", "Continue", "Make the project") and "Cancel".

```mermaid
stateDiagram-v2
    [*] --> loading : open /settings (six reads)
    loading --> rows : this part's read answers
    loading --> unread : this part's read fails (notice under the heading)
    unread --> rows : page shown again and the read works
    rows --> armed : press a risky button ("Remove?" + "Keep")
    armed --> rows : "Keep"
    armed --> acting : press "Remove?"
    rows --> acting : press an instant button
    rows --> form : press a button that opens a form
    form --> rows : "Cancel", the same button again, or another form of this part opened (typed text lost)
    form --> acting : "Save" (enabled only when the fields pass)
    acting --> rows : accepted; the part is read again; the form closes
    acting --> form : refused (notice in the form, text kept)
    acting --> rows_notice : an instant or risky button refused (notice under the buttons)
    rows_notice --> rows : the same button succeeds later
    rows --> [*] : leave the screen (open forms and armed buttons forgotten)
```

### Starting

Opening the screen sends a read for each part and one for who the reader is, all at once. Each part shows "Loading…" until its own read answers. Nothing is decided at this moment.

Pressing a button that opens a form puts the cursor in its first field (on a phone the keyboard opens). Each part holds at most one open form: opening a second in the same part closes the first without asking, and what was typed in it is gone. Forms in different parts are independent, so up to six can be open.

### Ending at once

- "Cancel", or pressing the button that opened the form again, closes the form. Typed text is discarded without a question.
- "Keep" disarms a risky button.
- A form's "Save" is greyed while its fields do not pass. Where a rule is broken a grey sentence under the fields says which, but only once something has been typed in the name field ("Name it with letters, digits, dots and hyphens.").
- Nothing is saved as the owner types. No field is kept if the screen is left.

### Becoming a run

The press on "Save", on an instant button, or on the armed button sends one request. From then it cannot be taken back; there is no undo anywhere on the screen. While it is in flight the pressed button is greyed (and the others of the same form or risky pair), and a second press is ignored. Nothing else shows that something is happening: no spinner, no "Saving…".

### While the agent works

Most requests answer within a second. Three can take long, and show only greyed buttons while they do:

- connecting to an MCP server (the Worker contacts the server and discovers its tools; the page gives up after 60 seconds, other requests after 30);
- starting a model sign-in or answering its question (the Worker waits up to 20 seconds for the provider's next step before answering; the page gives up after 60);
- a sign-in by code, which is a real waiting state with its own words (see Models).

Agents are not interrupted by anything here. What they pick up, and when, differs by part: a secret reaches a running agent "from your next step on" (the agent is told so); a model sign-in changes which models the pickers offer at once; a removed sign-in, key or connection is simply missing the next time an agent needs it (the failure then shows in that agent's chat, not here).

### When it ends

On success the part is read again and the form closes. The only feedback is that the row's grey line now reads differently. Where it would read the same (replacing a key or a secret's value on the day it was set: "Set on 26 Dec 2026" before and after) there is no sign at all that the value changed.

On refusal a form stays open with what was typed and a red notice above its buttons, in the Worker's own words ("Version negotiation failed: the server answered the probe with HTTP 503", "grace already has the email …") or "Can't reach the server." An instant or risky button shows the notice under the row's buttons; a risky button also returns to its unarmed label.

The owner is left where they were, scrolled to the same place.

Source: `web/settings-part.tsx` (`Part`, `Item`, `Act`, `ValueForm`), `web/hooks.ts` (`useAction`, `useRead`, `problemOf`), `web/notice.tsx`, `web/api.ts`; seen in the preview and the offline Worker.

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
- "Add a key" at the end opens: "Name, such as slack-bot or cloudflare-observability", "Value", "Save", "Cancel". Under them, once a name is typed and wrong: "Name it with letters, digits, dots and hyphens." (underscores also pass) or "There is a key of that name; replace it instead."

The names matter and the screen does not list them. The product looks for keys called `slack-bot`, `cloudflare-alerts`, `cloudflare-observability` and `cloudflare-analytics` (the last turns on Cloudflare costs in [Usage](usage.md) and the daily cost check); any other name is stored and used by nothing unless something asks for it by that name. They are documented only in the repository's README.

Keys whose name is a model provider's id or begins `connector:` are hidden from this part, because they show under "Models" and "Connections". The hiding has a hole: "Add a key" accepts a model provider's id as a name. Seen in the offline Worker: adding a key named `openrouter` closed the form as a success, added no row here, and left "OpenRouter: Not signed in" under "Models" until the screen was opened again, when it read "Uses an API key, paid by use…". The same route replaces a subscription sign-in if the name is `anthropic` (read from the code).

Source: `web/settings-keys.tsx`, `src/index.ts` (`/credentials`), repository `README.md` (the key names).

### Connections

Heading "Connections". Under it: "Agents use these as you. They load a connection’s tools when a task needs them, and never hold its sign-in."

One row per service, the name being its id with a capital ("Linear", "Notion", "Granola", "Monaco", "Superhuman", then any the person added). The grey lines are: what it is ("Linear issues and projects"); for an added server its address and what agents may do there ("https://nowhere.invalid/mcp. Agents read freely. A tool that changes something waits for your approval."); and its state:

| State line | Meaning |
| --- | --- |
| "Not connected." | never connected, or disconnected |
| "Connecting…." | the Worker is reaching it (the line really ends in an ellipsis and a full stop) |
| "Waits for you to sign in." | an OAuth sign-in was started and not finished |
| "Connected. Agents get its 23 tools." | all tools offered |
| "Connected. Agents get 33 of its 41 tools, 9 of them after your approval." | some held back, some gated |
| "Couldn’t connect." | failed; no reason is given on the row |

Buttons:

- A service that signs in with a link: "Connect" (or "Connect again" when connected), instant. The row then says "Waits for you to sign in." and a panel under it holds a button "Sign in to Linear" (new tab) and "Come back here afterwards."
- A service that takes a key (Monaco, or an added one): "Connect" (or "Replace the key") opens a password field "*Name* API key"; "Save" stores the key and connects.
- "Disconnect" (built-in) or "Remove" (added), risky, shown unless the row is a built-in that is "Not connected". Removing an added server deletes it altogether.

**The OAuth round trip.** The provider's page is in a new tab. When the person finishes there, the provider sends that tab to the Worker's `/connectors/callback`, which answers with a bare page, unstyled except for a font: "linear is connected." (the id, lower case) or "linear could not be connected: *reason*", and a link "Back to Settings" (or "You can close this tab." on an installation without a domain). The person is now in a second tab. The original tab still says "Waits for you to sign in." with the sign-in button until it is shown again, at which moment it re-reads and says "Connected…". Following "Back to Settings" instead loads the whole page a second time in the new tab, leaving two. (Read from the code; the offline Worker and the preview have no provider to go to.)

**"Connect again" on a working connection** disconnects it first, at the press, with no question: the row goes from "Connected. Agents get its 23 tools." to "Waits for you to sign in." and stays so until the sign-in is completed. Agents have no Linear tools in between.

**"Add an MCP server"** at the end opens the largest form on the screen: "Name, which begins its tools’ names" (placeholder "sentry"; typing is lower-cased and spaces removed), "Address of the MCP server" (placeholder "https://mcp.sentry.dev/mcp"), "What it is for, as agents read it when they look for tools" (placeholder "Sentry issues, errors and traces"), a two-way control "Sign in with a link | API key", a three-way control "Read only | Ask first | No asking" (starts on "Ask first") with one grey sentence for the chosen one ("Agents get only its tools that read." / "Agents read freely. A tool that changes something waits for your approval." / "Agents read and change without asking. Only for a service where a wrong change is cheap."), then "Add" and "Cancel". "Add" is greyed until the name passes ("Name it with lower-case letters, digits and hyphens, a letter first.", "There is a connection of that name.") and the address begins `https://`.

"Add" does two things in a row: it stores the server, then (for a link sign-in) connects to it, or (for a key) opens the key field on the new row. If the second fails the form stays open with the reason, but the server has been stored. Seen in the offline Worker with an address that does not answer: the form showed "Version negotiation failed: the server answered the probe with HTTP 503"; "Cancel" closed it and the list looked unchanged; after the screen was opened again there was a row "Sentry … Couldn’t connect." with "Connect" and "Remove".

What an added server may do cannot be changed afterwards; it has to be removed and added again. What a built-in one may do is fixed in the code and visible only through the tool counts.

Source: `web/settings-connections.tsx`, `src/connector-policy.ts` (`CONNECTORS`, `parseAddedConnector`), `src/connectors.ts` (`connect`, `status`), `src/control.ts` (`connectConnector`, `disconnectConnector`, `connectedPage`), `src/index.ts` (`/connectors`, `/connectors/callback`), `test/connectors.test.ts`.

### Secrets

Heading "Secrets". Under it: "For the services an agent’s work needs. One for a repository reaches the agents that start in it, and replaces one of the same name for every agent."

Secrets are grouped under small grey headings: "Every agent" first, then each repository ("ada/weather-app") in alphabetical order. A row is the secret's name ("NPM_TOKEN"), how agents get it ("Added to HTTPS requests to registry.npmjs.org as "Authorization: Bearer {secret}"." or "Environment variable, readable by agents."), and two buttons: "Replace the value" (field "New value of NPM_TOKEN") and "Remove" (risky). With none: "No secrets yet."

"Add a secret" opens: "Name, like an environment variable" (placeholder "STRIPE_KEY"; the phone keyboard starts in capitals; spaces cannot be typed), "Value", "Repository, or empty for every agent" (placeholder "owner/name", with the reader's repositories offered as suggestions but any text accepted), and a two-way control "Added to requests | In the environment".

- "Added to requests" (the start): "Agents can use it but not read it: it is added outside their machines to HTTPS requests to the hosts you name. Name only hosts you trust with the value.", then "Hosts, with a path if only requests under it get it" (placeholder "api.stripe.com, *.example.com/v1") and "Header, if not Authorization: Bearer" (placeholder "DD-API-KEY").
- "In the environment": "Agents and everything they run can read this value, print it and send it anywhere. Use it only for tools that must hold the value themselves."

"Save" is greyed until the name passes ("Name it with letters, digits and _, not starting with a digit."), there is a value, and, for "Added to requests", at least one host.

An existing secret's hosts, header, kind and repository cannot be changed from its row; only its value can. The only way is "Add a secret" with the same name and repository, which replaces the old one whole without saying one existed: the form has no "there is a secret of that name" check, unlike keys and connections. Seen in the preview: adding "NPM_TOKEN" as "In the environment" turned the existing "Added to HTTPS requests to registry.npmjs.org…" row into "Environment variable, readable by agents." with no warning ([picture](../pictures/settings/settings-secret-overwritten.png)). Basic authentication, which the Worker supports, cannot be chosen here (command line only).

Source: `web/settings-secrets.tsx`, `src/secrets-api.ts`, `src/secrets.ts` (`parseSecretChange`, `parseSecretUse`, `describeUse`, `changedSecret`, `secretsText`), `test/secrets.test.ts`, `test/secrets-api.test.ts`.

### Projects

Heading "Projects". Under it: "A project groups agents under one name in your list, with or without a repository. Put an agent in one from its menu." One row per project ("weather-app", "ada/weather-app · 6 agents", and " · Workspace can read" when there is anyone to share with), "Change" (a form: "Name", "New agents in it start in", and the sharing choices), "Remove" (risky), "New project" at the end, and the line "Removing a project leaves its agents as they are, in no project." The whole of it is described in [chat/projects.md](../chat/projects.md). Two things belong here because they differ from the other parts: "New project" is offered even while the part is "Loading…" or failed to load (every other part hides its "Add" until its rows are known), and its "Change" form and a member's are the only ones on the screen that start with the present values filled in.

Source: `web/settings-projects.tsx`.

### Workspace

Heading "Workspace". Under it: "The people who use these agents. Each has their own sign-ins, connections and secrets, and shares the agents they choose."

One row per member, in the order they were added, including disabled ones: the name ("Ada Lovelace (you)" for the reader), and a grey line of id, role and email: "grace · Member · grace@example.com", "alan · Member · No email, so no sign-in to this page", "old-laptop · Member · Disabled". Every member sees every other member's id and email address.

An admin also sees, on each row, "Change" and either "Disable" (risky; not on their own row) or, on a disabled member, "Let in again" (instant); and "Add a member" at the end. The form (the same for adding and changing, except the first field) has: "Id, such as ada. It cannot change later.", "Name", "Email they sign in with", the note "Cloudflare Access must admit this email too: add it to the Access policy of this page in Cloudflare.", and "Role", a native drop-down with "Member" and "Admin: also manages members and the default". Then "Add" or "Save" (a smaller button than every other form's) and "Cancel". Rules shown once an id is typed: "The id is up to 32 lower-case letters, digits, dots and hyphens.", "There is a member with that id; change them instead.", "That is no email address."

There is no way to delete a member, only to disable one. Saving "Change" on a disabled member lets them in again as a side effect: seen in the offline Worker, "grace · Member · Disabled" became "grace · Member · No email, so no sign-in to this page" after opening "Change" and pressing "Save" with nothing edited ([picture](../pictures/settings/settings-change-reenables-member.png)). Leaving "Name" empty keeps the old name rather than clearing it; emptying "Email" removes it.

**"New agents"** is a small heading at the end of the part.

- An admin sees three radio buttons: "Private: Only the member who started it.", "Workspace can read: Everyone in the workspace can read it, its files and its changes.", "Workspace can prompt: Everyone in the workspace can also send it messages and stop a run." Pressing one saves at once; the three are greyed for the moment it takes. Under them: "Each member can share an agent differently from its menu, and a project’s agents under Projects. Agents that already exist stay as they are."
- When "Workspace can prompt" is the saved choice a grey box shows under the radios: "Everyone in the workspace will be able to read this thread and ask the agent to run commands and tools as you, at your cost. As you means with your sign-ins, connections and secrets, and it can read your other agents." It appears after the choice has been saved, not before; and it speaks of "this thread" and "you" although the setting is about every member's future agents ([picture](../pictures/settings/settings-default-prompt-instant.png)). The same sentence in the per-agent share dialog and in a project's form is shown before "Save" is pressed.
- A member who is not an admin sees one sentence instead: "Private: Only the member who started it. You can share an agent differently from its menu, and a project’s agents under Projects."

The last line of the screen, "You are Ada Lovelace (ada).", is the only place the page says who is signed in.

Source: `web/settings-workspace.tsx`, `web/workspace.ts` (`SHARING_CHOICES`, `PROMPT_WARNING`, `hasOthers`), `web/sharing.tsx` (`SharingChoice`), `web/workspace.css`, `src/members.ts` (`upsert`, `disable`), `src/index.ts` (`/workspace`, `/users`), `docs/workspace/README.md`. Seen in the preview as admin and with `PREVIEW_ROLE=member`, and in the offline Worker.

## What saves when

| Control | Saves | Asks first | Feedback on success | On failure |
| --- | --- | --- | --- | --- |
| Model "Sign in" | when the provider is satisfied | no | "Signed in." + "Done"; row line changes | notice, "Try again", "Close" |
| Model key, GitHub token, other key, connection key, secret value | on "Save" | no | form closes; row's date (same if set today) | notice in the form, text kept |
| "Sign out", "Remove" (key, secret, project, added server), "Disconnect", "Disable" | on the second press | "…?" and "Keep" | row changes or goes | notice under the buttons |
| "Connect" / "Connect again" (link sign-in) | at the press | no, though it disconnects first | "Waits for you to sign in." and a button | notice under the buttons |
| "Add an MCP server" | on "Add": stored, then connected | no | form closes; new row | notice in the form; the server is stored all the same |
| "Add a secret" | on "Save" | no, even when it replaces one | form closes; new or changed row | notice in the form |
| Project "Change" / "New project" | on "Save" / "Make the project" | warning shown before saving | form closes; row line | notice in the form |
| Member "Add" / "Change" | on "Add" / "Save" | no | form closes; row line | notice in the form |
| "Let in again" | at the press | no | row line | notice under the buttons |
| "New agents" (workspace default) | at the press on a radio | no; warning after | the radio moves | notice under the note; the radio stays where it was |

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow: replaces the list; back arrow "All agents" and swipe-back (not from inside a field); every part in one column; fields are 16 px so the phone does not zoom; opening a form opens the keyboard. Wide: beside the list in a column at most 760 px wide; no back or close control; nothing marks the gear as the open screen. The parts, words and buttons are the same at both widths. | Resizing keeps open forms and typed text. |
| The agent's state | No effect on the screen. A working agent gets a new or replaced secret at its next step; a removed sign-in, key or connection fails it at its next use, in its own chat. | Same. |
| Whose agent | Everything here is the reader's own. Another member's agent that the reader prompts runs with its owner's sign-ins, connections and secrets, not the reader's. | Changing the workspace default or a project's sharing changes who can open the reader's agents; described in [chat/sharing.md](../chat/sharing.md). |
| Kind of agent | Secrets go by the repository an agent started in, not by its project; an agent in no repository gets only "Every agent" secrets. Connections and model sign-ins apply to every kind, runner or sandbox. | No effect. |
| Keys held | Enter in a field presses the form's main button if it is enabled. Escape does nothing: it neither closes a form nor disarms a risky button. Tab order is the reading order. No shortcut opens Settings; the palette command does. | No effect. |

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
| The network is lost | Nothing shows until something is pressed. | The form's notice "Can't reach the server."; text kept; pressing "Save" again sends again. If the screen is opened without a network every part shows its own "Can't reach the server.", six in all, with no retry button ([picture](../pictures/settings/settings-unreachable-phone.png)). |
| The sign-in runs out | The page reloads itself to sign in again unless the cursor is in a text field at that moment; a form whose field has lost focus, or whose focus is on the role drop-down or a button, is lost in the reload. | The request fails with the sign-in notice and a "Sign in" button, which reloads. |
| Second device or tab, or another member | Rows changed elsewhere appear when this tab is next shown. Two tabs replacing the same value: the last one wins, silently. | Starting the same provider's model sign-in elsewhere ends this one: "This sign-in is over. Start it again." An admin disabling the reader ends the reader's access at their next request. |
| The target changes underneath | A key, secret, project or member removed elsewhere: its row and any form under it go at the next read. | A save on something just removed: the Worker's own refusal ("no such secret", "no such project") or, for keys and members, it is created again. |
| The window changes | Open forms are kept. The keyboard opening scrolls the field into view (the browser's doing). | No effect. |

## Interactions with other systems

**Access and sharing.** Each member has their own copy of everything but the member list and the workspace default. There are no workspace-wide keys or secrets. Changing "New agents" changes how every member's future agents are shared and none that exist. An admin cannot see or change another member's sign-ins, keys, connections or secrets.

**What is kept, and where.** On the Worker, in the member's own `Control`: sign-ins and keys (values never returned), added servers, connection state, secrets (values never returned), projects. In the shared `Directory`: members and the sharing default. In memory on the Worker only: sign-ins in progress. In the tab: the workspace as last read, so other screens can show names and offer sharing. On the device: nothing. Nothing typed into a form is kept anywhere until it is saved.

**Parents and children.** No effect. A child agent gets what its parent's owner has.

**Archived agents.** No effect.

**Offline and reconnection.** Each part fails by itself with its own notice and reads again when the page is shown again or comes back online. Nothing is queued.

**Other devices and members.** See the table. A change by an admin to a member's role takes effect at that member's next read of "Workspace".

**Notifications and unread.** None. A connection that stops working, a sign-in that expires or a key that is refused is discovered only when an agent fails for it or the owner opens this screen.

**Slack, the command line and Pi.** The command line can do everything here and more: `cloud-agents login <provider>`, `creds key <name>`, `connectors add`, `secrets set NAME --host … | --env [--repo …]` (including Basic authentication), `users add --email`, `workspace sharing <how>`, and what the page cannot: `tokens create`, `instructions push`. An agent that lacks a credential is told to send its owner to "Secrets in the page's Settings" or to the `secrets set` command. Slack and Pi have no settings.

**Phone and desktop.** The same screen. The only differences are the back arrow and the width of the column.

**Keyboard and assistive technology.** Each part is a labelled region with a level-2 heading; each row is a group named by its bold text (rows whose name is not plain text have no name). Notices are announced (`role="alert"`). The prompt warning is announced in a project's form but not under "New agents". A risky button's change of label from "Remove" to "Remove?" is not announced. Value fields are password fields with autocomplete off, so a password manager is not offered.

## Edge cases

- **Replacing a value on the day it was set** leaves the row reading exactly as before.
- **A wrong value** (a mistyped token, an API key for another provider) is accepted everywhere; nothing is tested at save except an MCP connection, which is tried at once.
- **"Couldn’t connect."** carries no reason once the form that showed it is closed.
- **The deployment's owner without a member email** shows as "owner (you) · Admin · No email, so no sign-in to this page" while reading this page (seen in the offline Worker, where the sign-in is a token; by `docs/workspace/README.md` the same holds in production for an owner admitted by `ACCESS_EMAILS`).
- **An admin can make themselves a member** with "Change"; the buttons of the part then disappear at the next read and only another admin can undo it. The deployment's owner is always an admin and cannot be disabled ("Cannot disable the primary deployment owner" from the Worker; the page still offers "Disable" on that row to another admin).
- **An email already used** by another member: "*id* already has the email *address*".
- **A repository typed wrongly** under "Add a secret" (but of the form owner/name) makes a new group for a repository that may not exist; nothing checks it.
- **The "Connections" read can take up to 10 seconds** while a server is still connecting; the part says "Loading…" meanwhile (read from `Connectors.status`; it answered at once when tried).
- **A row whose name is a provider's subscription** ("Anthropic (Claude Pro/Max)") keeps that name when it "Uses an API key, paid by use".
- **Two forms that look the same**: "Replace" on a key and "Replace the value" on a secret are the same form under different button names; "Use an API key" (models), "Connect" (Monaco) and "Set a token" (GitHub) are three names for "open a field to paste a key".

## Open questions and verification

Seen in the preview (invented data) at 390×844 and at 1440×900 as admin: all six parts; the ChatGPT code sign-in to "Signed in."; the Claude paste sign-in refused, "Try again", and its typed text lost on leaving; "Sign out?" / "Keep"; a model key form; "Connect" on Notion; "Connect again" on a connected Linear dropping it to "Waits for you to sign in."; the Monaco key form closing when "Add an MCP server" opened; a secret added over an existing one; the workspace default saved at the press with the warning after; every part's "Can't reach the server." with the server stopped. With `PREVIEW_ROLE=member`: the member's "Workspace" (the preview still labels the reader "Admin" in the member list; that is the preview's data, not the page).

Seen in the offline Worker (the real Worker) at 390×844: a key saved under the name `openrouter` vanishing from both parts; a member added, disabled, and let in again by "Change" → "Save"; an MCP server stored although connecting failed, and its "Couldn’t connect." row after reopening; the owner's own row saying "No email, so no sign-in to this page".

Read only: the OAuth round trip of a connection and the callback page (no provider to reach; `docs/workspace/README.md` also records it as unchecked behind Cloudflare Access); a real provider's sign-in; a sign-in ended by a second tab, by 20 minutes or by a restart; the reload on a lost sign-in; an admin demoting themselves; what a running agent does when its sign-in is removed.

Could not see: Settings as a real second member behind Cloudflare Access; the phone's keyboard and password manager; a screen reader.

`main` was ten commits past `503c472` when this was written; none touched the files of this screen.

Looks wrong:

- "Add a secret" silently replaces an existing secret of the same name, including turning one agents cannot read into one they can.
- "Change" → "Save" on a disabled member lets them in again.
- The workspace default "Workspace can prompt" is saved at the press, the warning comes after, and the warning's words are about one thread of "yours".
- "Connect again" disconnects a working connection at once, unasked, until a sign-in is completed.
- "Add an MCP server" reports failure and has stored the server; the list does not show it until re-read.
- A key added under a model provider's name disappears from the screen and replaces that provider's sign-in.
- No success feedback anywhere; replacing a value on the same day changes nothing visible.
- One screen, three ways to commit (at the press, at a second press, on "Save"), and the one that takes effect for everybody (the default) is the one with no second step.
- Leaving the screen, or clicking an agent beside it on a desktop, discards any open form without a question; opening another form in the same part does too.
- A model sign-in is cancelled by closing its panel, by opening a neighbouring form, or by leaving; the provider's tab is then orphaned with nothing to say so.
- After a connection's OAuth sign-in the person lands on a bare page in another tab; the page they started from does not move.
- Key names that switch features on (`cloudflare-analytics`, `slack-bot`, …) must be known and typed exactly; a typo is stored and does nothing.
- "Couldn’t connect." with no reason; six separate "Can't reach the server." notices with no retry.
- No default model, instructions or API tokens here, though the palette calls the screen "sign-ins, keys, connections and secrets" and an agent short of a credential sends its owner here.
- Every member sees every other member's email address and the disabled members.
- Escape does nothing in any form; a risky button stays armed for ever.
- The six parts use different words for the same act ("Use an API key" / "Set a token" / "Connect" / "Add a key"; "Replace" / "Replace the key" / "Replace the value"; "Remove" / "Disconnect" / "Sign out" / "Disable").

Verified against tmustier/cloud-agents commit `503c472`
