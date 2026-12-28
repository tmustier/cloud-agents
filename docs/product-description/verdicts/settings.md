# Settings and Usage

| ID | Verdict | Reason and evidence |
| --- | --- | --- |
| S-1 | fixed | NewSecret requests creation only; SecretStore checks the normalized repository and name at write time. test/secrets.test.ts covers a duplicate, a repository override and replacement. |
| S-2 | fixed | MemberForm sends keepDisabled. Members.upsert keeps the stored disabled_at even with stale form data; Let in again remains explicit. test/members.test.ts. |
| S-3 | fixed | Preview: selecting prompt now shows the scope, cost and Save/Cancel before any write. WorkspacePart distinguishes future owners from the admin. |
| S-4 | gone | Connections now offers Manage on a working connection; Disconnect asks again. No Connect again. |
| S-5 | fixed | settings-connections.tsx keeps the address form mounted through OAuth startup and removes the new registration if startup fails. No live provider tested. |
| S-6 | fixed | Keys now reserves every provider from signIns, including those filtered out of displayed credentials, plus github. The Add form cannot submit a collision. |
| S-7 | fixed | Usage mounts a separate RangeReport for each selected range. A new range starts with Loading and has its own error and retry instead of showing old totals. |
| S-8 | fixed | FigureCard and Figures label model cost; Used labels Models + Cloudflare and descendants separately. Usage explains family totals. |
| S-9 | fixed | CloudflareNote suppresses the estimate on incomplete reads and handles “now”; CloudflareLedger groups identical reasons. test/cloudflare-costs.test.ts. |
| S-10 | fixed | Control.putCredential invalidates the analytics read time. A stale in-flight key cannot make the ledger fresh again. Next read retries; historical usage stays. |
| S-11 | fixed | Usage names Account Analytics Read, cloudflare-analytics and the Settings section rather than referring to Control and README. |
| S-12 | left | Each range starts with all days and projects. An old span can be outside the new range. Cost/Tokens keeps the same days. |
| S-13 | left | Forms are transient; persisting unsaved credentials or blocking navigation is a product choice. settings-*.tsx holds form state locally. |
| S-14 | left | Model sign-in is still tied to an open form. Keeping an unattended provider challenge active changes login lifetime. settings-models.tsx SignIn. |
| S-15 | gone | Normal web OAuth navigates in the same tab and returns to Settings with connected. Standalone home-screen windows and secondary accounts still have separate flows. |
| S-16 | left | Most changes close the form and refresh the row. Same-day key replacement has no distinct receipt; adding a global success indicator is a design choice. |
| S-17 | left | Immediate choices, Save forms and destructive confirmations remain distinct. Workspace default now uses Save like project sharing. |
| S-18 | fixed | Act disarms on Escape and outside pointerdown; Keep still works. Ordinary inline forms retain their Cancel controls, not a global Escape binding. |
| S-19 | left | Projects now waits for a successful initial read before offering New project. Other parts still report independent errors and retry on reconnect or foreground, rather than one global notice. |
| S-20 | left | stateOf no longer adds a period to Connecting… and offers Try again. Failed rows still lack a provider reason in ConnectorStatusRow. |
| S-21 | fixed | stateOf says No email on file; it no longer infers whether the signed-in reader can sign in. |
| S-22 | left | /workspace returns the member directory including email and disabled state. Redefining visibility is an access-policy change. |
| S-23 | left | Members protects the primary admin in storage. WorkspacePart cannot distinguish that row from another admin; self-demotion of other admins remains possible. |
| S-24 | gone | Settings and Usage are entries in Settings and more, not two competing icons. On wide layouts the list remains available; no separate close button. |
| S-25 | left | Removed the Cloudflare chart swatch in Tokens. Account-wide allocation, judge rows, current project grouping and tap-to-select day amounts remain; usage-model.ts and Days. |
| S-26 | left | useRead refreshes on foreground and reconnect. Usage remains a snapshot while continuously visible, rather than polling for bill changes. |
| S-27 | fixed | CloudflareNote now discloses that a jump can start an investigation and fixes, including before setup. Control.#tellCloudflareJump unchanged. |
| S-28 | left | Settings now includes Your details, Voice and the connection directory. CLI-only administration still has no general settings page; no single broken interaction. |
| S-29 | fixed | New finding: a failed address-based OAuth startup could unmount the form before its notice arrived. The form closes after startup, not before it. |
