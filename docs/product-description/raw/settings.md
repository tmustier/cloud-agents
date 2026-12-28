# Raw findings: Usage and Settings

From the drafting of [global/usage.md](../global/usage.md) and [global/settings.md](../global/settings.md). Preview = `node scripts/preview-page.mjs` (invented data). Offline = `npm run dev:offline` (the real Worker, stand-in model). Phone = 390×844, desktop = 1440×900. Pictures are in [pictures/settings/](../pictures/settings/).

## Triage candidates

### S-1 "Add a secret" silently replaces an existing secret of the same name, and can make an unreadable secret readable
- **Where met:** Settings → Secrets → "Add a secret".
- **What happens / expected:** Typing the name of an existing secret (same repository or "every agent") and pressing "Save" replaces its value and its use with no warning. Adding "NPM_TOKEN" as "In the environment" turned the existing "Added to HTTPS requests to registry.npmjs.org…" secret into "Environment variable, readable by agents." Expected: the same refusal keys and connections give ("There is a key of that name; replace it instead."), or an explicit "this replaces".
- **Reproduce:** Preview, Settings, "Add a secret", name `NPM_TOKEN`, any value, "In the environment", "Save".
- **Why:** `NewSecret` in `web/settings-secrets.tsx` has no `taken` check; `PUT /secrets/:name` with `value` and `use` is an upsert (`changedSecret` in `src/secrets.ts`).
- **Severity:** high (silently different from what was there; weakens a secret). **fix**.
- **Status:** seen, preview, phone ([picture](../pictures/settings/settings-secret-overwritten.png)). Same code path on the Worker, read.

### S-2 Saving "Change" on a disabled member lets them in again
- **Where met:** Settings → Workspace → a disabled member → "Change" → "Save".
- **What happens / expected:** The member is enabled again as a side effect of saving any edit, or no edit. Expected: editing a name or email leaves "Disabled" alone; only "Let in again" enables.
- **Reproduce:** Offline. Add member `grace`, "Disable" → "Disable?", then "Change" → "Save". Row goes from "grace · Member · Disabled" to "grace · Member · No email, so no sign-in to this page".
- **Why:** `Members.upsert` in `src/members.ts` always writes `disabled_at = NULL` ("Adds a user, or changes the one there and enables it again"); "Let in again" itself is `api.setMember({ owner })`, the same call.
- **Severity:** high (one action doing two things; access granted unasked). **fix**.
- **Status:** seen, offline, phone ([picture](../pictures/settings/settings-change-reenables-member.png)).

### S-3 The workspace default "Workspace can prompt" is saved at the press, and the warning comes after, worded for one thread
- **Where met:** Settings → Workspace → "New agents" (admin).
- **What happens / expected:** Pressing the radio saves at once for the whole workspace. Only then does the box appear: "Everyone in the workspace will be able to read this thread and ask the agent to run commands and tools as you, at your cost…". In the per-agent dialog and the project form the same sentence shows before the button, and the button is renamed "Let the workspace prompt". Here the widest-reaching of the three has no second step, and the text says "this thread" and "you" about every member's future agents.
- **Reproduce:** Preview as admin, press "Workspace can prompt".
- **Why:** `WorkspacePart` in `web/settings-workspace.tsx`: `SharingChoice onChange` runs `api.setDefaultSharing` directly; `{workspace.sharing === "prompt" && <p className="warning">{PROMPT_WARNING}</p>}` renders from the saved value. `PROMPT_WARNING` in `web/workspace.ts` is the per-thread text. No `role="alert"` here, unlike the other two places.
- **Severity:** high (affects everything; confirmation after the fact). **product call** (how to confirm), **fix** (wording).
- **Status:** seen, preview, phone ([picture](../pictures/settings/settings-default-prompt-instant.png)).

### S-4 "Connect again" disconnects a working connection at the press
- **Where met:** Settings → Connections → a connected link-sign-in service → "Connect again".
- **What happens / expected:** The row goes from "Connected. Agents get its 23 tools." to "Waits for you to sign in." at once; agents have no tools from it until the person completes a new sign-in. Not a risky button, although "Disconnect" beside it is.
- **Reproduce:** Preview, Linear, "Connect again".
- **Why:** `Connectors.connect` in `src/connectors.ts` removes the registered server before registering it again; the button is a plain `Act` in `web/settings-connections.tsx`.
- **Severity:** high (dead end for running agents; one press, unasked). **fix** or **product call**.
- **Status:** seen, preview, phone ([picture](../pictures/settings/settings-connect-again-disconnects.png)); the Worker's behaviour read only.

### S-5 "Add an MCP server" reports failure but has stored the server, which then appears later
- **Where met:** Settings → Connections → "Add an MCP server" with an address that does not answer.
- **What happens / expected:** The form stays open with "Version negotiation failed: the server answered the probe with HTTP 503". The owner presses "Cancel"; the list is unchanged. After the screen is next read there is a row "Sentry … Couldn’t connect." Pressing "Add" again instead would have overwritten it. Expected: either nothing stored, or the row shown with its failure.
- **Reproduce:** Offline, name `sentry`, address `https://nowhere.invalid/mcp`, "Add"; "Cancel"; reopen Settings.
- **Why:** `NewServer` runs `api.addConnector` then `onAdded` → `connect(id)`, which throws before `refresh()`; the `PUT` already succeeded.
- **Severity:** medium. **fix**.
- **Status:** seen, offline, phone ([form](../pictures/settings/settings-add-mcp-failed-but-added.png), [row afterwards](../pictures/settings/settings-added-server-couldnt-connect.png)).

### S-6 A key added under a model provider's name disappears and replaces that provider's sign-in
- **Where met:** Settings → GitHub and other keys → "Add a key".
- **What happens / expected:** Naming a key `openrouter` (or `anthropic`, `openai-codex`, `opencode-go`) is accepted, the form closes, no row appears, and "Models" still says "Not signed in" until the screen is read again, when it says "Uses an API key, paid by use…". For `anthropic` this replaces a subscription sign-in. Expected: refusal, as for a taken name.
- **Reproduce:** Offline, "Add a key", name `openrouter`, any value, "Save".
- **Why:** `Keys` in `web/settings-keys.tsx` filters model providers out of the list and builds `taken` from the filtered list; its `refresh` re-reads only its own part; `PUT /credentials/:provider` is one table for both.
- **Severity:** medium. **fix**.
- **Status:** seen, offline, phone ([picture](../pictures/settings/settings-key-named-openrouter.png)); the `anthropic` case read only.

### S-7 A newly pressed range in Usage is lit above the previous range's figures, with no loading sign, and stays so after a failure
- **Where met:** Usage → "30d" on a slow connection, or with no connection.
- **What happens / expected:** "30d" lights at once; "**$277.70** in the last 7 days" and every table stay until the answer arrives. If the read fails, the notice shows and the lit button and the figures disagree for good ("90d" lit over "in the last 30 days").
- **Reproduce:** `PREVIEW_SLOW_MS=3000`, Usage, "30d". Then stop the server and press "90d".
- **Why:** `useRead` in `web/hooks.ts` keeps the last value until the next arrives; `range` is separate state in `web/usage.tsx`; "Loading…" shows only when nothing was ever read.
- **Severity:** medium. **fix**.
- **Status:** seen, preview, phone ([slow](../pictures/settings/usage-30d-chosen-7d-shown.png), [failed](../pictures/settings/usage-unreachable-old-figures.png)).

### S-8 Three different "cost of this agent" under near-identical labels
- **Where met:** under the message box ("Cost so far"), the "Tokens and cost" dialog ("Cost"), Usage's Agent table ("Cost").
- **What happens / expected:** The first is the agent's own model cost to date; the second adds its own Cloudflare cost and lists children apart; the third sums the whole family, models and Cloudflare, within the chosen days and only since "Recorded since". None says what it includes. Slack and the CLI print the first.
- **Why:** `agent.usageCost` (`web/chat.tsx`), `AgentUsageDialog` (`web/agent-usage.tsx`), `Report` (`web/usage.tsx`, `placesOf().topOf`).
- **Severity:** medium (an inconsistency across the product). **product call**.
- **Status:** read; Usage and the labels seen in the preview.

### S-9 With a wrong Cloudflare key, Usage states a bill of "about $5.00", "Read now ago.", and prints the same reason ten times
- **Where met:** Usage, after storing a `cloudflare-analytics` key that is wrong or lacks the permission.
- **What happens / expected:** "Cloudflare’s costs are for the whole account… Read now ago. Its bill for this month so far comes to about $5.00: the $5 plan, and what went past the usage the plan includes." then "Some figures could not be read: Durable Objects: Cloudflare's answer has no account; the token may be for another one; Containers: Cloudflare's answer has no account; …" for all ten datasets. Expected: no bill claimed when nothing was read; one reason; "Read just now".
- **Reproduce:** Offline, store key `cloudflare-analytics` = anything, open Usage.
- **Why:** `CloudflareNote` in `web/usage.tsx` writes `` `Read ${ago(readAt)} ago.` `` (`ago` returns "now"; `ClaudeLimit` handles that case, this does not); `monthCharge` starts at `PLAN = 5`; `CloudflareLedger.report` joins every dataset's problem with "; " and `readAt` counts failed reads.
- **Severity:** medium (states a figure it does not have), copy part low. **fix**.
- **Status:** seen, offline, phone ([picture](../pictures/settings/usage-cloudflare-problem-phone.png)).

### S-10 Correcting a Cloudflare key does not clear the problem for up to 15 minutes
- **Where met:** Usage, after replacing a bad `cloudflare-analytics` key.
- **What happens / expected:** The Worker does not ask Cloudflare again until its last attempt, failed or not, is 15 minutes old; the old "could not be read" paragraph stays. Expected: a changed key is tried at once.
- **Why:** `#readCloudflare` in `src/control.ts` compares `CloudflareLedger.readAt()` ("whether or not it worked") with `CLOUDFLARE_STALE_MS.looked`; storing a key does not reset it.
- **Severity:** medium. **fix**.
- **Status:** read only.

### S-11 "…until Control has a key to read them; the README says how"
- **Where met:** foot of Usage when no Cloudflare key is stored.
- **What happens / expected:** Two words of the implementation, no link, and nothing saying the key goes under Settings → "Add a key" with the exact name `cloudflare-analytics`. Settings itself names none of the keys that switch features on (`slack-bot`, `cloudflare-alerts`, `cloudflare-observability`, `cloudflare-analytics`); a mistyped name is stored and does nothing.
- **Why:** `CloudflareNote` in `web/usage.tsx`; `NewKey` in `web/settings-keys.tsx` takes any name; names are constants in `src/control.ts` and prose in `README.md`.
- **Severity:** medium (dead end on a phone). **product call**.
- **Status:** seen, offline, phone ([picture](../pictures/settings/usage-empty-offline-phone.png)).

### S-12 Changing the range in Usage forgets the selected day and project; changing Cost/Tokens does not
- **Where met:** Usage, with a day or project selected, pressing another range.
- **What happens / expected:** Selection, and "Show all", reset when the new report arrives (not at the press). Leaving the screen resets everything including the range. Nothing of the view is in the address.
- **Why:** `<Report key={report.days.length}>` in `web/usage.tsx`; all state is component state.
- **Severity:** low. **product call**.
- **Status:** seen, preview, phone.

### S-13 Leaving Settings, clicking an agent beside it, or opening another form in the same part discards what was typed without a question
- **Where met:** any form in Settings; worst for "Add an MCP server", "Add a secret", and a model sign-in half done.
- **What happens / expected:** Typed values are gone; a model sign-in is cancelled on the Worker. On a desktop one click on the list does it. Opening "Add an MCP server" closed the open "Monaco API key" form. Drafts elsewhere in the product are kept; here nothing is.
- **Why:** form state is component state; each part has one `open`/`keyed` value (`web/settings-*.tsx`); `SignIn`'s effect cleanup calls `api.cancelLogin`.
- **Severity:** medium (loses work, small amounts; secrets cannot reasonably be kept, names and addresses could). **product call**.
- **Status:** seen, preview, phone (sign-in text lost on leaving; Monaco form closed).

### S-14 A model sign-in is cancelled by things that do not look like cancelling, and the provider's tab is orphaned
- **Where met:** Settings → Models → "Sign in", then go to the provider's tab.
- **What happens / expected:** The sign-in ends if the person toggles the row's button, opens "Use an API key" on any row, leaves Settings, reloads, starts the same sign-in on another device, takes over 20 minutes, or the Worker restarts. The provider's page knows nothing; the code typed there or brought back is refused ("This sign-in is over. Start it again.").
- **Why:** `Logins` in `src/logins.ts` (memory only, `LASTS_MS`, `start` cancels the same provider's others); `SignIn` cleanup in `web/settings-models.tsx`.
- **Severity:** medium. **product call**.
- **Status:** cancellation on leaving seen in the preview; the rest read (`test/logins.test.ts` covers cancel, begun again, too old).

### S-15 After a connection's OAuth sign-in the person lands on a bare page in another tab
- **Where met:** Settings → Connections → "Connect" → "Sign in to Linear" → the provider → back.
- **What happens / expected:** The callback page is unstyled text, "linear is connected." (lower-case id) with "Back to Settings", in the tab the provider was in. The tab the person started from updates only when shown again. Following the link gives two copies of the page. On an installation without `DOMAIN`: "You can close this tab."
- **Why:** `connectedPage` and `configureOAuthCallback` in `src/control.ts`; `ButtonLink target="_blank"` in `web/settings-connections.tsx`.
- **Severity:** medium. **product call**.
- **Status:** read only (no provider reachable; `docs/workspace/README.md` also lists it as not checked).

### S-16 No success feedback in Settings; replacing a value on the day it was set changes nothing visible
- **Where met:** every "Save" in Settings.
- **What happens / expected:** The form closes. The row's line changes only if its words change; "Set on 26 Dec 2026" stays "Set on 26 Dec 2026". Values are never tested (a wrong token is accepted), so "it closed" is all the owner knows.
- **Why:** `ValueForm` in `web/settings-part.tsx` closes on success; rows show `dayOf(updatedAt)` to the day.
- **Severity:** medium. **product call**.
- **Status:** seen, preview and offline.

### S-17 Settings commits in three different ways, and words the same acts differently in each part
- **Where met:** across Settings.
- **What happens / expected:** At the press ("Connect", "Let in again", the default's radios), at a second press (risky buttons), on "Save". The same act is "Use an API key" / "Set a token" / "Connect" / "Add a key"; "Replace" / "Replace the key" / "Replace the value"; "Remove" / "Disconnect" / "Sign out" / "Disable". The member form's button is smaller than every other form's (`density="compact"`, class `acts` instead of `does`).
- **Severity:** low to medium (inconsistency). **product call**.
- **Status:** seen, preview.

### S-18 A risky button stays armed for ever, and Escape does nothing in any form
- **Where met:** "Remove?", "Sign out?", "Disconnect?", "Disable?"; any form.
- **What happens / expected:** No timeout and no disarm on a press elsewhere, unlike the list's Archive button (3 s, press elsewhere). An armed "Remove?" can sit on screen while the owner scrolls and comes back. Escape neither closes a form nor disarms.
- **Why:** `Act` in `web/settings-part.tsx` holds `isAsking` until one of two presses.
- **Severity:** low. **fix** or **product call**.
- **Status:** read; the armed state seen in the preview.

### S-19 Six separate "Can't reach the server." notices, no retry, and "New project" offered over a part that did not load
- **Where met:** Settings opened without a connection; Usage likewise (one notice).
- **What happens / expected:** One notice per part and no button to try again; a read is retried only when the page is hidden and shown or comes online. "New project" is the only "add" shown while its part is unloaded.
- **Why:** each part has its own `useRead`; `Projects` renders its button unconditionally (`web/settings-projects.tsx`).
- **Severity:** low. **fix**.
- **Status:** seen, preview with the server stopped, phone ([picture](../pictures/settings/settings-unreachable-phone.png)).

### S-20 "Couldn’t connect." gives no reason, and "Connecting…." has two kinds of full stop
- **Where met:** Settings → Connections.
- **What happens / expected:** A failed connection's row has no reason and no time; the reason was shown once, in the form. The connecting state renders as "Connecting…." because a full stop is appended to every state.
- **Why:** `stateOf` and `<span>{stateOf(row)}.</span>` in `web/settings-connections.tsx`; `ConnectorStatusRow` carries no error.
- **Severity:** low. **fix**.
- **Status:** "Couldn’t connect." seen offline; "Connecting…." read only.

### S-21 The reader's own row can say "No email, so no sign-in to this page"
- **Where met:** Settings → Workspace, as the deployment's owner with no member email.
- **What happens / expected:** "owner (you) · Admin · No email, so no sign-in to this page", read on that page.
- **Why:** `stateOf` in `web/settings-workspace.tsx` does not know that `ACCESS_EMAILS` admits the owner (`src/access.ts`, per `docs/workspace/README.md`).
- **Severity:** low (copy). **fix**.
- **Status:** seen, offline (token sign-in); production case inferred.

### S-22 Every member sees every member's email and the disabled members
- **Where met:** Settings → Workspace as a non-admin.
- **Why:** `GET /workspace` returns `email` and `disabled` for all members to anyone (`src/index.ts`).
- **Severity:** low. **product call**.
- **Status:** seen, preview with `PREVIEW_ROLE=member` ([picture](../pictures/settings/settings-member-workspace-phone.png)); the Worker's answer read and seen by request offline.

### S-23 An admin can demote themselves, and "Disable" is offered on the deployment owner's row
- **Where met:** Settings → Workspace → own row → "Change" → Role "Member"; another admin viewing the deployment owner.
- **What happens / expected:** No warning; the part loses its buttons at the next read. "Disable" on the deployment owner fails with "Cannot disable the primary deployment owner".
- **Why:** `MemberForm` offers the role for every member; `Members.upsert` forces admin only for the primary; `WorkspacePart` hides "Disable" only on the reader's own row.
- **Severity:** low. **fix**.
- **Status:** read only.

### S-24 Usage on a desktop has no way to close, and neither icon shows which screen is open
- **Where met:** `/usage` and `/settings` at 860 px and over.
- **What happens / expected:** The back arrow is narrow-only; to leave, the owner opens an agent or presses "+". The bar-chart and gear icons have no pressed state.
- **Why:** `className="icon only-narrow"` on the back button in `web/usage.tsx` and `web/settings.tsx`; plain buttons in `web/agent-list.tsx`.
- **Severity:** low. **product call**.
- **Status:** seen, preview, desktop ([Usage](../pictures/settings/usage-wide.png), [Settings](../pictures/settings/settings-wide.png)).

### S-25 Usage details that mislead: the legend in "Tokens", invisible column amounts on a phone, the judge's model, a moved project's past, "Account-wide"
- **What happens:** (a) In "Tokens" the grey line keeps "■ $… on Cloudflare" though no column has brown ([picture](../pictures/settings/usage-tokens-legend-without-colour-phone.png)). (b) A column's amount exists only as a hover title and accessible name. (c) The judge's small model is a row in "Model" ("Claude Haiku 5.5") with no explanation. (d) An agent's whole past spend is filed under the project it is in now. (e) "Account-wide" includes other members' sandboxes. (f) Model days are in the installation's time zone and Cloudflare days in UTC, in one column; the last column is labelled "Today". (g) The Claude limits sit inside the report though no selection affects them, and are absent without a word when unknown.
- **Why:** `Report`, `Days`, `CloudflareNote` in `web/usage.tsx`; `placesOf` in `web/usage-model.ts`; `rowOf` in `src/cloudflare-costs.ts`; `ClaudeLimit` rendered inside `Report`.
- **Severity:** low each. **product call**.
- **Status:** (a) seen preview phone; (c) seen offline; the rest read.

### S-26 Usage never re-reads while it stays visible, and does not say how old its model figures are
- **Where met:** Usage left open on a desktop while agents work.
- **Why:** `useRead` re-reads on visibility, online and pageshow only; the list polls every 5 s beside it, so names move and money does not.
- **Severity:** low. **product call**.
- **Status:** read only.

### S-27 The Worker starts an agent by itself when Cloudflare costs jump, and no screen says so
- **Where met:** the list, one morning: an agent "Cloudflare costs on 2026-12-25" nobody started, and a Slack message.
- **What happens / expected:** Storing the `cloudflare-analytics` key, described on Usage only as needed "to read" costs, also arms a daily check (a product at 3× its 7-day median and ≥ $3, or a day ≥ $10, the latter at most weekly) that starts an agent on the default model, told it may "merge and release" safe fixes. Neither Usage nor Settings mentions the thresholds, the agent or a way to turn it off other than removing the key.
- **Why:** `#tellCloudflareJump` in `src/control.ts`; `jumpOf`, `investigationTask` in `src/cloudflare-costs.ts`.
- **Severity:** medium (an agent with write access appears unasked from the owner's point of view at the screen). **product call**.
- **Status:** read only (README "Cloudflare costs on Usage" documents it).

### S-28 Things a person would look for in Settings that are not there
- **What:** a default model (none exists; the new-agent screen remembers the last pick per device), standing instructions (`cloud-agents instructions push`), API tokens (`cloud-agents tokens create`; "Left open" in `docs/workspace/README.md`), a Slack user link, notifications (the bell in the list's bar), editing a secret's hosts or an added server's access, Basic authentication for a secret, deleting a member.
- **Severity:** low to medium. **product call**.
- **Status:** read; absence seen in the preview.

## State machines

### Usage report (`web/usage.tsx` `Usage` + `useRead`)
- **Where:** `web/usage.tsx`, `web/hooks.ts` `useRead`.
- **States:** nothing read ("Loading…"); read and current; a different range chosen, old report showing (*stale*, no sign); failed with nothing; failed over an old report.
- **Made from:** `range` (state), `found` and `problem` inside `useRead`, a `latest` ref that drops answers to superseded reads.
- **Moves on:** mount, a range press, page shown / online / pageshow, the answer or its failure.
- **Smells:** `range` and the shown report are separate, so the lit button can disagree with the figures indefinitely after a failure. No retry transition from "failed with nothing" except a range press or hiding the page. → S-7.

### Usage selection (`web/usage.tsx` `Report`, `web/usage-model.ts` `pressed`)
- **States:** span ∈ {none, one day, from–to}; project ∈ {none, one id}; all agents shown or ten; measure ∈ {cost, tokens} (held one level up).
- **Moves on:** column press (`pressed`: none → day → span → none; same day twice → none), project link, "Show every project", "Show all", and a reset of the first three whenever the number of days in the report changes (`key`).
- **Smells:** the span holds dates, not positions, and survives a re-read across midnight, so it can cover a day no longer on screen. The project holds an id and survives the project's removal (heading then shows the raw id). Measure survives what resets the rest. → S-12.

### Claude limits (`web/claude-limit.tsx`, `src/claude-limits.ts`, `src/control.ts` `#keepLimits`, `#forgetLimits`)
- **States:** unknown (never answered on a subscription, or forgotten after the sign-in changed: stored as an empty list of windows); known with one or two live windows; a window past its reset (dropped; the block goes when none is left).
- **Moves on:** any model answer carrying Anthropic's headers (reported by the agent with its state), storing or removing the Anthropic credential, the clock (Worker at read; page every 60 s).
- **Smells:** "unknown", "ended" and "failed to load" all render as nothing. Kept per member, newest `at` wins, so an old agent's late report cannot overwrite a newer one, but forgetting is itself written as a newer empty record.

### Cloudflare ledger (`src/cloudflare-costs.ts` `CloudflareLedger`, `src/control.ts` `#readCloudflare`, `#tellCloudflareJump`)
- **States per dataset (10):** never read; read well at *t*; last read failed with a problem (good_at kept from before). **Overall:** no key (no Cloudflare part at all); key, something never read (`readAt` undefined → read on every report); key, all read, fresh (< 15 min when looked at, < 6 h when agents report); stale. **Jump:** not judged for yesterday; judged, nothing; judged and told (agent started); dear day told within the last 7 days (not repeated).
- **Made from:** tables `cloudflare_usage`, `cloudflare_reads`, kv `cloudflareToldDay`, `cloudflareToldDear`, an in-memory `#readingCloudflare` promise.
- **Smells:** `readAt` is the oldest *attempt*, so a failing key looks "fresh" and is not retried for 15 minutes (S-10). The read is a side effect of opening Usage and of any agent's state report. A successful read can start an agent (S-27). The key's presence is the only switch for three behaviours (show costs, per-agent Cloudflare in the dialog, the daily check).

### A Settings part's rows (`useRead` ×6 in `web/settings-*.tsx`)
- **States:** loading; rows; failed with nothing; failed over old rows (notice above stale rows).
- **Smells:** six independent copies; "Models" and "GitHub and other keys" read overlapping data (`/logins`, `/credentials`) and refresh separately, so one can be stale about what the other just did (S-6). "Workspace" also lives in a module-level cache (`web/workspace.ts` `known`, `isAsked`) that other screens use: it is read once per page load by whichever screen first needs it, and after that only replaced while Settings is open, so a member added or disabled elsewhere is not known to the share dialog or the list until then or a reload.

### One open form per part (`open` / `keyed` state in each part)
- **States:** none; the form of row *x*; the "add" form (the magic values `""` in Keys, Connections, Secrets and Workspace, `"/new"` in Projects). Models: `{provider, form: "sign-in" | "key"}`.
- **Moves on:** a row's button (toggle), another row's button (replaces), "Cancel", a successful save.
- **Smells:** replacing discards the other form's text and, in Models, cancels a sign-in. In Connections `keyed` (the key form) and `links` (sign-in buttons by id) are two maps beside the server's `authUrl`, so a sign-in panel and a key form can both be open on different rows. A project named with id "/new" cannot exist only by convention.

### A risky button (`web/settings-part.tsx` `Act`)
- **States:** plain; asking ("…?" + "Keep"); running; plain with a notice.
- **Smells:** no timeout, no outside disarm; after a failure it returns to plain (`.then(() => setAsking(false))` runs on failure too) so the notice sits under an unarmed button. Different from the list's Archive arming (P15: 3 s, 250 ms guard). → S-18.

### A value form (`ValueForm`, `NewKey`, `NewSecret`, `NewServer`, `MemberForm`, `ProjectForm`)
- **States:** editing, invalid (button greyed, reason shown only if the name field is non-empty); editing, valid; saving; refused (notice, text kept); closed.
- **Smells:** "Add an MCP server" is two requests under one button with no rollback (S-5). Validation lives in the page for some rules and only on the Worker for others (hosts, header, https, built-in names), so some errors are grey hints and some are red notices after the press.

### A model sign-in (`src/logins.ts` `Logins`; `web/settings-models.tsx` `SignIn`)
- **States on the Worker:** waiting, not yet settled (the call holds up to 20 s); waiting with a code to type (polled every 2 s); waiting with a link and a question; waiting with a choice; done; failed (reason in one line); gone (cancelled, superseded by another start for the same provider, older than 20 min, or the Worker left memory).
- **States on the page:** "Asking the provider…"; one of the waiting panels; "Signed in." until "Done"; failed with "Try again"; problem from the request itself.
- **Made from:** an in-memory map of sessions with an abort controller and a "changed" promise; on the page `method`, `attempt`, `step`, `problem`, and an effect whose cleanup cancels.
- **Smells:** only in memory. One per provider per person across all tabs and devices; the loser learns by a 404. "Done" is a state that needs a press to leave although the row above has already changed. The page's cancel-on-unmount means any re-mount (StrictMode is worked around explicitly) or navigation kills it. → S-14.

### A connection (`src/connectors.ts`, the MCP client's states; `web/settings-connections.tsx` `stateOf`)
- **States shown:** "Not connected", "Connecting…" (anything unrecognised, including `registered`, `connecting`, `discovering`), "Waits for you to sign in" (`authenticating`), "Connected…" (`ready`), "Couldn’t connect" (`failed`).
- **Moves on:** "Connect" (remove, register, connect, discover), the OAuth callback, "Disconnect"/"Remove", the Worker restoring connections on start.
- **Smells:** "Connect again" passes through "not registered" (S-4). The failure reason is not part of the state. `authenticating` has no expiry and no cancel. An added server exists (table `added_connectors`) independently of being registered, so "added, never connected" and "added, failed" are distinct only by the client's memory.

### A member (`src/members.ts`)
- **States:** active member; active admin; disabled (role kept); the primary (always admin, cannot be disabled). With or without an email (without: cannot sign in to the page, can use a token).
- **Moves on:** `upsert` (always enables), `disable`.
- **Smells:** enable is not an event of its own; every edit enables (S-2). No delete. Role and "who is signed in" are re-read by the page only when "Workspace" is read.

### Workspace sharing default (`Directory.defaultSharing`; `web/settings-workspace.tsx`)
- **States:** private, view, prompt. One value for the installation.
- **Moves on:** an admin's radio press (immediate).
- **Smells:** applies to agents created after it; nothing records what the default was when an agent was made. → S-3. Belongs with M12 (Sharing) in `state-machines.md`.

## Corrections

- **`foundations/navigation.md`, "Staying up to date":** "Usage and Settings are read when opened and when the page is shown again." Also when the browser reports it is online again and when the page is restored from the back-forward cache (`useShown` in `web/hooks.ts`), and Usage again on every range press. Each Settings part re-reads itself after its own actions, but not its neighbours. The Claude limits block additionally re-checks the clock every 60 s without fetching.
- **`foundations/navigation.md`, "Back":** on a wide page Usage and Settings have no back control at all (the arrow is `only-narrow`), so the three behaviours of "back" do not apply to them there; the only ways out are the list and the browser's Back.
- **`glossary.md`, "Member, admin, workspace":** "an admin can add members and change workspace settings" is right but short of what the page lets an admin do: also change a member's name, email and role, disable and re-enable. "Workspace settings" is exactly one setting, how new agents are shared. Members do not only "see each other's agents when shared": every member sees every member's id, name, role, email and disabled state.
- **`glossary.md`, "Notice":** holds for these screens, with the addition that a failed *read* of a part shows the same notice as a failed action and has no retry control.
- **`glossary.md`, "Shared":** the glossary quotes "with their sign-ins and at their cost"; the page's warning text is "as you, at your cost. As you means with your sign-ins, connections and secrets, and it can read your other agents." (`PROMPT_WARNING`), and it says "this thread", a word the page uses nowhere else for an agent.
- **`state-machines.md`:** has no entry for Usage, Settings, model sign-ins, connections, members or the Cloudflare ledger; the entries above are additions. Separately, `foundations/navigation.md` says models are read "again after a sign-in to a provider changes"; that signal (`signInsChanged`) is sent only by the "Models" part's own actions, not by a key stored under a provider's name from "GitHub and other keys" (S-6), nor by the command line.
- **`README.md` (product description), Reference:** lists `web/settings*.tsx` and `web/usage.tsx`; the shared pieces these screens depend on are also `web/settings-part.tsx` (rows, risky buttons, value forms), `web/usage-model.ts`, `web/usage-table.tsx`, `web/claude-limit.tsx`, `web/agent-usage.tsx` (the per-agent dialog, which shares the table), `web/workspace.ts`, `web/sharing.tsx`.
- **The pilot:** nothing contradicted.
