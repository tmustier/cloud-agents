# Sharing, model, context and cost

| ID | Verdict | Reason and evidence |
| --- | --- | --- |
| SH-1 | left | forMember still omits unread, askedAt and needsYou. A per-recipient read cursor and notification recipient policy are needed; showing the owner’s unread flag to everyone would be wrong. |
| SH-2 | left | Member prompts still use the owner’s agent and approval/notification channel. Changing routing without per-person state could hide requests from the person who must decide. |
| SH-3 | fixed | Chat requires a list row before granting owner controls or a composer. A missing row is not interpreted as private ownership. Archived shares without a row remain read-only by address. |
| SH-4 | left | Owner sharing remains in sharingLabel in More. A persistent marker on every list or chat is a product choice. |
| SH-5 | fixed | The wide prompt placeholder identifies the owner’s sign-ins and budget, the footer names the model, and ReadOnly includes the model. No new chat banner. |
| SH-6 | fixed | Stop withdraws ordinary input visibly instead of leaving another author’s words queued on an idle agent. Names, text and file links survive in the transcript. The shared offline test covers the member, owner and Slack; none replay on Resume. |
| SH-7 | duplicate | AP-18: owner-only approval, member waiting feedback. Coordinated with the header workstream. |
| SH-8 | fixed | PROMPT_WARNING now leads with the ability to read other agents and names accounts, secrets and cost. Workspace default gets the same scope before Save. |
| SH-9 | left | ProjectMove states the destination sharing; Control.moveAgent applies it to the family. Preserving one-off exceptions would change project semantics. |
| SH-10 | left | Quote already gated. Line comment fixed in H-1 and thread wording removed in SH-8. Single-author labels, member-list freshness and discovery of archived shares remain limited. |
| MC-1 | fixed | Chat.configure serializes saves independently of the general action slot; only the latest choice clears its optimistic value. |
| MC-2 | left | fittingLevel and fittingSpeed choose supported settings; the controls display the result. Prompting for each fallback would change the interaction. |
| MC-3 | left | TimelineEntry retains model but the chat does not print model attribution per answer. No new transcript decoration. |
| MC-4 | gone | Chat.showsWorking includes manual compaction. The summary is still chronological; context is unknown until a measured answer. The plan ring measures subscription, not context. |
| MC-5 | fixed | repliesAt matches the preceding answer through trailing summaries, but not resets, unsettled runs or intervening turns. test/settled.test.ts. |
| MC-6 | gone | The current .levels uses nonshrinking segments, horizontal overflow and tighter seven-item spacing, not the old fixed-width sheet row. |
| MC-7 | duplicate | H-13: no narrow title figures line or diff counter remains. |
| MC-8 | fixed | Figures now says cached, Last request cached and Model cost; Used separates lifetime cache and Cloudflare. See S-8. |
| MC-9 | fixed | The denominator follows the model of the measured entry, falling back to the actual live model rather than an unsaved pick. |
| MC-10 | gone | PlanRing exposes active subscription windows in the bar and PlansLeft on Usage; no plan is inferred for key billing. Reset times still use en-GB. |
| MC-11 | left | FigureCard still opens the full breakdown without a visible arrow; its accessible name identifies the action. Adding another visual cue is a design choice. |
