# The Settings screen

## Summary

Open the menu on a phone, or look below the list on a wide screen, then “Settings”. The index has three groups: Connections, Secrets and Your details; Projects, Sandbox, Chrome profiles, Members and Shared links; Appearance, Notifications, Voice and Platform keys. “Record app activity” and “Signed in as” with the reader’s display name follow the groups. GitHub is under **Connections**. Keys for cloud-agents itself (including E2B and Sailbox API keys) are under **Platform keys**. A credential for the agents’ work belongs under **Secrets**.

The eleven parts are on one scrolling page. Below 860 px the index runs across the top, with “All threads” to go back. On a wider screen the agent list stays beside Settings and the index is a sticky column. It marks the part being read. Press a name to scroll there without changing the address or closing an open form. A direct link such as `/settings/secrets` opens at that part.

Source: `web/agent-list.tsx`, `web/settings.tsx`, `web/settings-parts.ts`, `web/page.css`.

## The simple case

An admin opens Members → “Who can open new threads” and selects “Workspace can prompt”. The draft choice and warning are visible. The default has not changed yet. The warning names the **owner** of each future agent, not necessarily the admin: workspace members can ask that agent to read the owner’s other agents and run commands with the owner’s sign-ins, connections and secrets at the owner’s cost. “Cancel” restores the saved choice. “Save” changes the starting point for future agents, not existing ones.

Source: `web/settings-workspace.tsx`, `web/workspace.ts`.

## The interaction, event by event

```mermaid
stateDiagram-v2
    Index --> Part: scroll or choose a section
    Part --> Part: read another section
    Part --> Rows: data available
    Part --> Notice: read failed
    Notice --> Part: foreground or reconnect
    Rows --> Editing: expand a row
    Editing --> Rows: fold without saving
    Editing --> Saving: submit
    Editing --> Confirming: Remove
    Confirming --> Editing: Keep, Escape or press elsewhere
    Confirming --> Saving: confirm
    Saving --> Editing: form error
    Saving --> Rows: accepted and refreshed
```

### Starting

Settings requests the lists for the index together. On the wide index counts appear as each is known, only when positive. The phone strip has names, not counts. Connections counts listed connections, including unfinished ones, plus GitHub if it has a token. Members counts active people, even though disabled people are still listed inside. Secrets, Projects, Chrome profiles, Shared links and Platform keys count their entries. Your details, Sandbox, Appearance, Notifications and Voice have no counts. A missing number can therefore mean zero or not yet known.

### Ending at once

Press an expandable row to reveal its controls. Press its heading again to fold it and discard unfinished text. Several rows can be open together. The two ways to add a connection share a space: switching between them closes the other. An invalid name, missing value or incomplete card keeps the submit button unavailable. “Remove” on stored keys and similar risky actions become a question beside “Keep”. Escape or pressing elsewhere disarms the question, not the ordinary form.

### Becoming a run

No agent starts work. Most forms submit with “Save”, “Add” or “Create”. Some choices, including a stored card’s billing address, a typed secret’s “Ask me each time” switch, a connection’s access level and the default sandbox provider, apply immediately at selection and show “· Saving…” while in flight. Opening a provider that has a subscription but no sign-in starts sign-in at once. Appearance and Voice preferences save locally on this device as they change.

### While the agent works

A form keeps only one write in flight at a time: while saving, the form’s submit button and any sibling action (such as Remove, Disable or Enable) are disabled together, not the whole screen. Errors appear with the still-open form. Switching parts keeps the editors mounted. A part that has not loaded shows an outline until ready, or its own notice. If more than half of the online reads fail with the same error on opening, one notice offers “Try again” or “Sign in” and the local Appearance and Voice settings remain. If the data was already there, a failed refresh keeps it and the edits.

### When it ends

A successful save normally closes that row and refreshes its data and count. A replaced value is not revealed. Replacing a key twice in one day may leave the same date. A completed model sign-in closes its row automatically.

Source: `web/settings.tsx`, `web/settings-part.tsx`, `web/hooks.ts`.

## Record app activity

A switch below the parts, for the reader’s account on all their devices. On, the page records what happens in it: each visit and device, places opened and how long they took, taps and swipes, the keyboard and the space it leaves, slow frames and answers, failed requests and errors. What looks wrong is recorded with the whole layout: a keyboard reported as high as the screen, a page that jumps while writing, a box out of sight, a press without effect or one that landed on something else. It also records what was pressed, what led to each move between places, and what took effect at the Worker, without ids. It holds no text, no private name and no exception message, only that someone wrote, how many keys and how smoothly. Elements are named by tag, class and position, and controls by the file, component and words in the page’s source, which the build adds as `data-control`, so a name cannot hold anything a reader wrote.

The page only adds to a list while a finger or a key is at work, and sends it half a minute later, three seconds after something odd, or as the app is put away. Without a connection it keeps the newest and sends them on the next visit (deduplicating retried batches). The reader’s agents find it for 30 days as `app_events` with `sessions_sql`, and summed up with `page_use`: time in each place, the ways between them, what each thing done took, and presses without effect ([docs/habits.md](../../habits.md)). It is on for the deployment’s owner and off for other members until they turn it on. Off, the recorder’s code is not even loaded.

Source: `web/recorder.ts`, `scripts/control-names.ts`, `src/page-use.ts`, `web/recording.ts`, `web/settings-recording.tsx`, `src/app-events.ts`, `src/sessions.ts`.

## The parts

### Models

[Models](models-and-cost.md) is a screen of its own in the menu, which keeps the address `/settings/models`. It starts with Radius, on a card in its logo’s colours. Below it, in alphabetical order, are Anthropic, Google Antigravity, OpenAI (ChatGPT), xAI and every other provider you use, with plan names where applicable. An unconfigured row says “Sign in” or “Add key”. An existing one says “Signed in” or “API key”; open it for the date, the available ways to change it, and “Sign out” or “Remove key”. Switching to a paid-by-use API key replaces the subscription sign-in for that provider.

- “Add provider” lists the others that Pi knows, in alphabetical order, to look through or search. Each offers its sign-in, its key or both. OpenAI there takes a key alone, as a ChatGPT plan has its own row above. Some ask for more than a key: Cloudflare for the account ID, Azure for the resource and any deployments not named after their model, and Amazon Bedrock for the kind of key (its own or an IAM access key) and the region, whose models it then offers. Google Vertex AI takes an API key, not a service account’s file.
- “Add custom provider” takes a name, one of three APIs (OpenAI Chat Completions, OpenAI Responses or Anthropic Messages), an HTTPS address, a key and, if you like, the names of its models. Left blank, the provider is asked for them, and a refusal shows with the form still open. “Remove provider” takes it away with its key. Its models count as free on Models and, unless its list says otherwise, as having a 128,000-token window and no thinking levels.

Radius and custom providers list their own models. They are asked again at sign-in and when the last list is over an hour old, so a new model appears without a release.

“Asking the provider…” can lead to a code to copy and enter in a new tab, a link followed by a code or return address to paste here, a link alone, or a provider question. OpenRouter needs the link alone: once you allow it there, its page leads back to this installation, which ends the sign-in. An address pasted without a code in it gets a note, and the field stays open. “Use a link instead” and “Use a code instead” switch methods where the provider has both. The page checks a waiting sign-in every two seconds when it needs no input here. A failed attempt offers “Try again” and, when a key step fails, keeps the typed secret for a retry. Switching methods, folding this row or leaving Settings ends that attempt; the provider tab may still be open. Opening a *different* provider row need not close this one.

Source: `web/settings-models.tsx`, `src/logins.ts`, `src/own-providers.ts`, `src/cloud-providers.ts`, `src/models.ts`.

### Connections

`/settings/connections` starts with GitHub once credentials load. “Add token” or “Connected” opens the token form, including “Make a token on GitHub” in a new tab. A saved token shows its date, “New GitHub token” and “Remove”.

Other rows show the app, account if named, and access (“Read only”, “Asks first” or “Full access”) or a next step. Open a working row to see tool counts, change access on added connections, add another account where supported, or “Disconnect” with a second press. A service that handles several accounts itself can show the default address and open a separate sign-in for another. Gmail has “Set up the Send button”, which needs a second client at Google and a sign-in with it (`for: "send"`), after which the row says from which address goes out what its owner approves (keeping links as written), with “Sign in again” and “Remove the Send button”.

- “Add app” opens the directory (~155 services). Depending on the service, sign in, enter an API key or supply app details. Normal browser sign-in takes over this tab. Success returns to Connections and can show “*Service* is connected. New agents can use it.” A home-screen app can take a separate browser path.
- Where Google wants an app of the reader’s own, for each Google account and for its Send button, “Have an agent set it up” starts an agent that makes the app on its desktop and keeps its secret. The reader signs in to Google there when it asks, and copies nothing. “Do it myself” shows the steps and the fields for the ID and secret instead.
- “Add MCP server” asks for the name, HTTPS address, description, authentication and access. A key-based server is registered before its key is set. A failure to **start** OAuth removes the new registration and leaves the form with its error. Leaving after reaching the provider can instead leave a row waiting for sign-in.

“Connecting…” is checked again every two seconds. Open “Couldn’t connect” for the cause, if known. A refused sign-in, or one that the service has ended since, says “Sign in again” in its row and starts the provider’s flow. One that was never finished says “Sign in”, and that agents can’t use it yet. One that failed for want of an answer is tried again by itself when the page or an agent looks at it, at most every five minutes. A rejected key opens the key field. “Try again” is for temporary failures such as a timeout, rate limit or unavailable service. An unknown cause gets no extra explanation. The page and `cloud-agents connectors` do not repeat the provider’s raw response. “Remove” on an unfinished connection acts immediately.

Source: `web/settings-connections.tsx`, `web/settings-keys.tsx`, `web/connector-rows.ts`, `web/connector-forms.tsx`, `web/set-up-by-agent.tsx`, `src/connector-policy.ts`, `src/connection-problems.ts`, `src/connectors.ts`, `src/index.ts`.

### Secrets

`/settings/secrets` groups names under “All repositories” and the repositories they are for. A secret for several repositories is listed once, under all their names. A repository-specific entry overrides the same name for all repositories. “Add secret” asks for a type, name, value or card details and “For agents in”. The repository picker starts on “All repositories”, takes several and closes with “Done”. An add cannot replace an existing secret in that scope. Open the existing row for “New value” or “Replace card”, to change which repositories it is for, or to remove it. A change of repositories is saved when the picker closes, and refused where another secret has the same name.

- “API key” (`request`): enter trusted hosts, optionally with paths. A blank header uses `Authorization: Bearer {secret}`, or Basic authentication can be configured. The agent uses the key without reading it.
- “Environment variable” (`env`): agents and the programs they run can read, print and send the value.
- “Payment card” (`card`) and “Text for web forms” (`text`): typed into a page without revealing the value to the agent. “Ask me each time” starts off for a new secret. On a saved one the switch applies immediately and the row says “Asks first” when enabled. A card can also use a billing address from Your details.

Source: `web/settings-secrets.tsx`, `src/secret-store.ts`, `src/secrets-api.ts`.

### Your details

`/settings/details` has “Contact” for phone and email and “Addresses” for named addresses. Open a stored address to edit, remove or make it the default. “Add address” creates another. Agents can read these details (`owner_details`) for forms, including each card’s billing address. This email is separate from the member’s sign-in email.

Source: `web/settings-details.tsx`, `src/addresses.ts`.

### Projects

`/settings/projects` lists names, repository and sharing where applicable, and the same agent count as the project filter in the list. Open a row to edit it. “Remove” names the project, gives the full number moving to No project and explains that access stays the same. “Show them” lists up to ten names, then says how many more. “Remove project” confirms; “Keep” cancels. An explicit sharing change shows the full count and “Show them” before Save. “New project” appears once the list loads and submits with “Create”. Changing a project’s sharing can affect existing agents, unlike the workspace default. See [Projects](../chat/projects.md).

Source: `web/settings-projects.tsx`.

### Sandbox

`/settings/sandbox` chooses the default sandbox provider for new agents: **Cloudflare**, **E2B** or **Sailbox**. Selecting a provider saves immediately and shows “· Saving…”. E2B and Sailbox require their respective API keys in Platform keys (a “Manage platform keys” button scrolls straight there); without a key, that option is disabled with a note.

E2B and Sailbox proxy HTTP and HTTPS without direct internet access, and support GitHub, domain lists, request and environment secrets, built-in skills (`/opt/skills`), the knowledge base, files, shell, Pi, terminal, memory pause and R2 backups. Cloudflare is required for desktop, Chrome profiles, previews, routing through paired runners or Antigravity. New agents fall back to Cloudflare if the default provider’s key is missing or the setup requires Cloudflare, whereas an explicit provider choice on New thread fails instead. Existing offline E2B agents stay offline.

Separately, an owner can start a temporary randomized **sandbox trial** (`sandbox_trial` tool) that splits eligible new agents equally across Cloudflare, E2B and Sailbox while both remote keys are present. While a trial is active, New thread shows “Automatic” as its default; if a key is missing, the trial pauses and New thread falls back to Cloudflare.

Source: `web/sandbox-picker.tsx`, `web/sandbox-choice.ts`, `src/sandbox-provider.ts`, `src/sandbox-trial.ts`.

### Shared links

`/settings/links` lists the threads that anyone with their [public link](../chat/sharing.md#public-link) can read, newest first, with how much each shows. Opening one offers its address, “Share link” or “Copy link”, “Open thread” and “Delete link”, which asks again.

### Chrome profiles

`/settings/profiles` lists saved sandbox Chrome profiles. “New profile” asks for 3–32 letters, digits or hyphens. Selecting that profile for a sandbox restores cookies and site data (Cloudflare sandboxes only). Anything running in the sandbox can use the sign-ins. If two sandboxes change one profile, the last save wins. “Delete” asks again before removing the saved sign-ins. A deployment without profile storage shows a setup note instead.

Source: `web/settings-profiles.tsx`, `web/profile-dialog.tsx`, `src/profile-archive.ts`.

### Members

`/settings/members` lists active names and marks your own with “(you)”. Admins also see disabled accounts, “Admin” or “Disabled” where applicable, and the email or “No email on file”. The same distinction applies to `cloud-agents workspace`. The Worker sends ordinary members only the ID and display name of each active person, both on first opening the page and on subsequent reads.

Admins can expand a row to edit the name, sign-in email and role, or choose “Add member”. The ID is set at creation. Invalid member edits (such as a malformed email) are rejected before saving or re-enabling an account. The deployment owner’s row has no role selector or “Disable”. Another admin choosing “Member” for themselves sees “You’ll lose admin access. Another admin can restore it.” This also works when the deployment owner is the only other admin. The change takes effect on Save. Adding an email does not grant entry through Cloudflare Access by itself.

“Disable” asks again. Editing a disabled member leaves them disabled; “Enable” lets them in. Under “Who can open new threads”, members see the default and admins can change it as described above. Project and explicit choices take precedence.

Source: `web/settings-workspace.tsx`, `src/members.ts`, `src/index.ts`.

### Appearance

`/settings/appearance` has a “Colours” selector: **Light**, **Dark** or **System** (following the device’s own setting). It applies immediately and is stored only on this device, so it remains usable offline.

Source: `web/settings-appearance.tsx`, `web/color-scheme.ts`.

### Notifications

See [Notifications](notifications.md).

### Voice

`/settings/voice` has Voice and Language selectors, Speed (0.70–1.50×) and Pause before sending (0.4–1.6 seconds). “Play a sample” becomes “Playing…” during playback and stops cleanly if the page is hidden or signed out. The note distinguishes tapping the phone in a thread to talk from holding it for Codex Live. Preferences belong to this browser, not a second phone, and remain usable offline.

Under Dictation, “Names and terms” holds words that dictation should spell the owner's way, separated by commas, up to 400 characters (agent default, not requested). They belong to the owner and hold on every device. Names of projects and those in the titles of the 300 latest threads are added without being listed.

Source: `web/settings-voice.tsx`, `web/voice/prefs.ts`, `src/dictation-names.ts`.

### Platform keys

`/settings/platform` is for cloud-agents and named jobs. “Add key” offers unused known keys: “E2B API key” (`e2b`, with a link to the E2B dashboard and a note that the first start per sandbox size builds a private template), “Sailbox API key” (`sailbox`), “Slack bot token” (`slack-bot`), “Slack signing secret” (`slack-signing-secret`), “Cloudflare costs” (`cloudflare-analytics`), “GitHub billing” (`github-billing`, with a link to create a plan-read token), “Cloudflare errors” (`cloudflare-observability`), “Cloudflare alerts” (`cloudflare-alerts`) and “Cloudflare deploys” (`cloudflare-deploy`). Pick one to see its purpose, or choose “Other” to type a name.

An existing key opens to its description where known, date added, “New value” and “Remove”. Model providers, GitHub, connector credentials and the internally generated `web-push` key are not listed as platform keys. Their names cannot be reused in this form.

Source: `web/settings-keys.tsx`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Below 860 px: horizontal index above all parts. Wide: agent list and vertical index beside them. | The index changes position; the parts stay on the page. |
| The agent’s state | No effect on the screen. A working agent gets a new or replaced secret at its next step; a removed sign-in, key or connection fails it at its next use, in its own thread. | Same. |
| Whose agent | Everything here is the reader’s own. Another member’s agent that the reader prompts runs with its owner’s sign-ins, connections and secrets, not the reader’s. | Changing the workspace default affects future agents; a project change can affect existing agents; described in [chat/sharing.md](../chat/sharing.md). |
| Kind of agent | Repository scope follows the starting repository, not project membership. | Changing projects does not change which repository supplied the secrets. |
| Keys held | Enter submits a valid form. Escape disarms a risky action. | Fold an ordinary row to discard its inputs. |

Admin and member differ in Members: non-admins can read the directory and the default but cannot edit either.

## Cancel and interrupt

“Before it becomes a run” is read as: a form is open or a button is armed, nothing sent. “While the agent works” as: a request is in flight, or a model sign-in or a connection’s OAuth sign-in is waiting for the person at the provider.

| Event | A form open or a button armed | A request in flight, or waiting at a provider |
| --- | --- | --- |
| Stop | No run to stop. Fold a row or press “Keep” on a confirmation. | A sent write cannot be recalled. Folding a pending model sign-in cancels the attempt, not its external tab. |
| Sending another message meanwhile | Not possible from this screen. | Same. |
| Going elsewhere in the page | Leaving Settings loses unfinished forms. Scrolling, choosing another part or opening a sibling row usually keeps them. | A sent write can finish off screen. An unfinished connection may still offer “Sign in” on return. |
| The agent finishes, asks or fails meanwhile | No effect here. Wide: the list beside it updates. Narrow: nothing shows. | Same. |
| An approval or another agent’s question arrives | Wide: the card appears above the list. Narrow: nothing shows until the owner goes back. | Same. |
| The agent is woken by something else | No effect. | No effect. |
| Reload | Everything typed is lost; all parts read again. | The request may or may not have arrived; the parts show the truth after reading. A model sign-in started before the reload is still alive on the Worker for up to 20 minutes but the page has forgotten it; pressing “Sign in” starts a new one and ends the old. |
| The page is hidden or closed and shown again | Every part is read again; open forms and typed text stay, and rows can change under them (a row whose form is open and which has gone takes the form with it). This is the path back from a provider’s tab. | A code sign-in keeps being asked about while the tab is visible; browsers slow or stop that timer in a hidden tab, so the panel may catch up only on return. |
| The network is lost | No change until a read or write. | Individual failures appear by the affected section; a common outage has one notice. Reconnecting refreshes reads, not unsent edits. |
| The sign-in runs out | The page reloads itself to sign in again unless the cursor is in a text field at that moment; a form whose field has lost focus, or whose focus is on the role drop-down or a button, is lost in the reload. | The request fails with the sign-in notice and a “Sign in” button, which reloads. |
| Second device or tab, or another member | Rows changed elsewhere appear when this tab is next shown. Two tabs replacing the same value: the last one wins, silently. | Starting the same provider’s model sign-in elsewhere ends this one: “This sign-in is over. Start it again.” An admin disabling the reader ends the reader’s access at their next request. |
| The target changes underneath | A key, secret, project or member removed elsewhere: its row and any form under it go at the next read. | A save on something just removed: the Worker’s own refusal (“no such secret”, “no such project”) or, for keys and members, it is created again. |
| The window changes | A route change can discard a form; the keyboard itself does not. | The selected part follows the address and width as above. |

## Interactions with other systems

**Access and sharing.** Each member has their own copy of everything but the member list and the workspace default. There are no workspace-wide keys or secrets. Changing “Who can open new threads” changes how every member’s future agents are shared and none that exist. An admin cannot see or change another member’s sign-ins, keys, connections or secrets.

**What is kept, and where.** Credentials, connections, contact details, sandbox preference and projects are saved for the member on the Worker. The directory and workspace default are shared. Appearance and Voice are local. Normal form drafts are not stored. An app’s ID and secret in Connections stay in the open page’s memory while its reader looks elsewhere in it, until they are saved or the page is reloaded.

**Parents and children.** No effect. A child agent gets what its parent’s owner has.

**Archived agents.** No effect.

**Offline and reconnection.** The parts read again on return or reconnect. A common error has one retry, leaving Appearance and Voice usable. A single part can fail independently. No write is queued.

**Other devices and members.** See the table. A change by an admin to a member’s role takes effect at that member’s next read of Members.

**Notifications and unread.** None. A connection that stops working, a sign-in that expires or a key that is refused is discovered only when an agent fails for it or the owner opens this screen.

**Slack, the command line and Pi.** CLI alternatives include `login`, `creds key`, `connectors add`, `secrets set`, `details`, `sandbox-provider`, `users add` and `workspace sharing`. The web edit of a disabled person differs from adding that ID again via CLI.

**Phone and desktop.** The phone strip moves the current part into view; on desktop the selected link remains marked beside the content.

**Keyboard and assistive technology.** The index is a named navigation region with real links and a current-page marker. Expandable row buttons report their open state. Errors are alerts.

## Edge cases

A change on another device is not a lock on an open form. The last replacement can win. An email already belonging to someone else is refused. A model sign-in can end when the panel disappears, even if the provider’s tab remains open. The directory’s “No email on file” describes a record, not a conclusion about how the reader got here.
