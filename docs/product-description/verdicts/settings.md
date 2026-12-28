# Settings and Usage

| ID | Verdict | Reason and evidence |
| --- | --- | --- |
| S-1 | fixed | NewSecret requests creation only; SecretStore checks the normalized repository and name at write time. test/secrets.test.ts covers a duplicate, a repository override and replacement. A collision directs the owner to open the existing row, rather than to a missing button. |
| S-2 | fixed | MemberForm sends keepDisabled. Members.upsert preserves disabled_at; the distinct Enable action restores access. test/members.test.ts. |
| S-3 | fixed | Members → Who can open new agents stages the choice and shows scope, cost and Save/Cancel before any write. settings-workspace.tsx NewAgents. |
| S-4 | gone | Expand a working connection to manage it; Disconnect asks again. No Connect again action. |
| S-5 | fixed | settings-connections.tsx keeps the address form mounted through OAuth startup and removes the new registration if startup fails. No live provider tested. |
| S-6 | fixed | Platform keys → Add key reserves every model provider, github, web-push and stored names. Other cannot submit a collision. settings-keys.tsx. |
| S-7 | fixed | Usage mounts a separate RangeReport for each selected range. A new range starts with Loading and has its own error and retry instead of showing old totals. |
| S-8 | fixed | FigureCard and Figures label model cost; Used labels Models + Cloudflare and descendants separately. Usage explains family totals. |
| S-9 | fixed | CloudflareNote suppresses the estimate on incomplete reads and handles “now”; CloudflareLedger groups identical reasons. test/cloudflare-costs.test.ts. |
| S-10 | fixed | Control.putCredential invalidates the analytics read time. A stale in-flight key cannot make the ledger fresh again. Next read retries; historical usage stays. |
| S-11 | fixed | Usage identifies Account Analytics Read and cloudflare-analytics rather than Control and README. In the redesigned Settings the entry is Platform keys → Add key → Cloudflare costs. |
| S-12 | kept | Each range starts with all days and projects. An old span can be outside the new range. Cost/Tokens keeps the same days. |
| S-13 | kept | Independent Item rows can stay open together. Folding one or leaving Settings still discards its unsaved fields. Changing sections now keeps the edit. Persisting credentials or blocking navigation remains a product choice. |
| S-14 | kept | A different provider row no longer closes this one. Folding the signing-in row, switching methods or leaving Settings still cancels the attempt without closing the provider tab. settings-models.tsx SignIn. |
| S-15 | gone | Normal web OAuth returns in the same tab to /settings/connections with connected. Home-screen and additional-account flows can differ. |
| S-16 | kept | SaveForm closes the row and refreshes on success. Same-day replacement still has no distinct receipt. A returned app sign-in can show a status message. |
| S-17 | kept | SaveForm standardizes submit controls, but stored switches and Enable apply immediately, ordinary edits submit, and risky actions ask again. These are distinct operations. |
| S-18 | fixed | Act disarms on Escape, Keep or an outside pointer press. Fold the row to abandon an ordinary inline form; Escape is not a global form shortcut. |
| S-19 | fixed | Gone on `71e0f83`, back when Settings became one scrolling page. Blocking the reads produced eight alerts. Now there is one common retry, local Voice remains and the requested section returns. New project waits for data. Offline regression and checked cached edits in Chrome (`1111d7b`). |
| S-20 | fixed | The expanded row and CLI give a cause and next step, not the raw provider message. connectionFailure covers access, app setup, endpoint, availability, rate limit, timeout, network and unknown errors. Offline HTTP 403 checked at connect and on reread. |
| S-21 | fixed | Members shows No email on file, without inferring whether the signed-in reader can sign in. |
| S-22 | fixed | visibleMembers returns active IDs and names to members, including in HTML bootstrap. Admins get email and disabled entries. Offline tests compare both roles, the owner and a demoted admin. Checked the page and CLI in preview. |
| S-23 | fixed | The deployment owner has no Disable or Role control. The API rejects disabling them and keeps their role. Another admin selecting Member for themselves gets a warning before Save. Checked the controls in Chrome and the role changes offline. |
| S-24 | gone | Settings and Usage are entries in Settings and more, not two competing icons. On wide layouts the list remains available; no separate close button. |
| S-25 | kept | Removed the Cloudflare chart swatch in Tokens. Account-wide allocation, judge rows, current project grouping and tap-to-select day amounts remain; usage-model.ts and Days. |
| S-26 | kept | useRead refreshes on foreground and reconnect. Usage remains a snapshot while continuously visible, rather than polling for bill changes. |
| S-27 | fixed | CloudflareNote now discloses that a jump can start an investigation and fixes, including before setup. Control.#tellCloudflareJump unchanged. |
| S-28 | kept | The index includes Your details, Voice, Members and Platform keys. Connections offers access changes for added services. API token creation and standing instructions remain CLI tasks; adding administration screens is a product choice. |
| S-29 | fixed | New finding: a failed address-based OAuth startup could unmount the form before its notice arrived. The form closes after startup, not before it. |
| S-30 | fixed | New: the missing-costs note on Usage still named a Settings page that no longer exists. `CloudflareNote` now names Platform keys → Add key → Cloudflare costs. Verified in a phone preview without the report’s Cloudflare data. |
