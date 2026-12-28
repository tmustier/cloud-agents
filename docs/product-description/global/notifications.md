# Notifications

## Summary

The product reaches its owner outside the page in two ways: a web push notification on each device where the bell was turned on, and a direct message in Slack. They are alternatives, not a pair: **Slack is told only when no signed-in device took the push**. "Took" means the browser maker's push service accepted the message, not that a notification was shown or seen.

Three kinds of event reach the owner this way: an approval is asked for (at once), a run that was *owed* to the owner ended asking something or failed (15 seconds after it was judged, unless the owner saw it or was already told), and the agent called `alert_owner` (at once). One more comes from the system itself through the same door: an agent's files could not be restored. Finished work never notifies. Children's runs never notify, though a child's approval and a child's `alert_owner` do.

The bell in the list's bar is a per-device switch, not an inbox: it has no count and lists nothing. Inside the page there is no badge on the tab or the installed icon; the tab's title is the open agent's name.

Source: `src/owner-message.ts` (`tellOwner`), `src/control.ts` (`#messageOwner`, `#push`, `#pushTo`, `#notify`, `#alert`, `alertUnlessSeen`), `src/outcome.ts` (`tellAt`), `web/notifications.tsx`, `web/public/notifications.js`.

## The simple case

On the phone, with the page installed to the home screen, the owner presses the bell at the top of the list. A small popover says "Notifications" and "Get a notification on this device when an agent asks you something, fails or waits for your approval.", with a button "Turn on". They press it; the phone asks whether to allow notifications; they allow. A first notification arrives: "Notifications are on" / "This device is told when an agent asks you something, fails or waits for your approval." The bell turns blue and its popover now says "This device gets a notification when an agent asks you something, fails or waits for your approval." with "Turn off for this device".

Later, with the phone locked, "Rain alerts" finishes a run by asking whether to open a pull request. About a quarter of a minute after the *judge* has labelled the run, the phone shows a notification titled "Rain alerts" with the body "Asks whether to open a pull request" and the app's icon. Pressing it opens the page at that agent's chat. Slack stays silent, because the phone took the notification.

Seen: the popover's words in all reachable states, the browser's permission prompt, the bell turning blue (preview, 1440×900 and 390×844). The first notification's words and everything after "Later" are read from code: the preview sends nothing and the offline Worker cannot reach a push service.

## The interaction, event by event

### Starting: turning the bell on

The bell is the second icon in the list's bar on a narrow page (after the magnifier) and the first on a wide one. It exists only there: on a narrow page, only on the list.

```mermaid
stateDiagram-v2
    [*] --> looking : the list is drawn (the bell is grey, labelled "Notifications, off")
    looking --> none : the browser has no service workers, push or notifications
    looking --> install : the same, on an iPhone or iPad
    looking --> blocked : the browser's permission is "denied"
    looking --> off : no subscription in this browser, or the Worker does not know it
    looking --> on : this browser is subscribed and the Worker knows its address
    off --> asking : "Turn on" (the browser's permission prompt, if not yet granted)
    asking --> off : dismissed (nothing is said)
    asking --> blocked : "Block"
    asking --> subscribing : "Allow"
    subscribing --> on : the first notification was accepted by the push service
    subscribing --> off : it was not ("The first notification could not be sent: …"); the browser stays subscribed
    off --> on : reload, if the browser stayed subscribed (the page renews it quietly)
    on --> off : "Turn off for this device"
    on --> off : the push service says the subscription is gone (found at the next send)
    on --> hint_only : this device's sign-in ran out (the bell still says on)
    hint_only --> on : the page is opened signed in on this device
```

The popover's words, by state:

| State | Bell | Words | Button |
| --- | --- | --- | --- |
| looking (not yet known) | grey; "Notifications, off" | the "off" words | "Turn on", disabled |
| off | grey; "Notifications, off" | "Get a notification on this device when an agent asks you something, fails or waits for your approval." | "Turn on" (primary) |
| on | blue; "Notifications, on" | "This device gets a notification when an agent asks you something, fails or waits for your approval." | "Turn off for this device" (secondary) |
| blocked | grey; "Notifications, off" | "Notifications are blocked for this page. Allow them in the browser's or the phone's settings, then come back." | none |
| install | grey; "Notifications, off" | "On an iPhone or iPad, add this page to the Home Screen first (Share, then Add to Home Screen) and turn notifications on from there." | none |
| none | grey; "Notifications, off" | "This browser can't notify for a page." | none |

The state is looked up when the list is drawn and each time the popover opens. While a change is in flight the button is disabled; a failure shows as a red line above the button.

"Turn on" asks the browser for permission first (Safari only asks while it still knows a press led there), then subscribes this browser with the Worker's key, then tells the Worker the subscription. The Worker stores it for this owner together with the time this device's sign-in ends, and sends the first notification. If the push service does not accept that one, the Worker forgets the device and the popover says "The first notification could not be sent: *why*" (seen in the offline Worker: "…: A push service did not answer", [picture](../pictures/global/wide-bell-first-notification-failed.png)). A subscription at an address that is not one of Chrome's, Safari's, Firefox's or Edge's push services is refused ("not a browser's push subscription").

**Quiet renewal.** Every time the page loads signed in and the list has been read without a problem (and again each time a problem clears), a browser that has permission and a subscription sends that subscription to the Worker again, "quietly": no first notification, and the device's sign-in end is updated. This is how the Worker knows a device is still signed in. It also turns a device back on that the Worker had forgotten: after the failed "Turn on" above, a reload showed the bell blue and "This device gets a notification…" without anything having been pressed (seen in the offline Worker, [picture](../pictures/global/wide-bell-on-after-reload-though-turning-on-failed.png)).

**A device whose sign-in has ended** (the time carried by the sign-in the page had when it last renewed) stays subscribed but is sent only a hint, the same for every event: title "Agents", body "An agent has something for you. Sign in to see it.", opening `/`. Hints replace each other (one tag, "signed-out"). When the page finds itself signed out it also removes every notification of the page's that is still showing on that device, "as they say what agents said". A hint does not count as having told the owner: Slack is told as well.

There is no list of the owner's devices anywhere, no way to turn another device off, and nothing on a device that says it now gets hints only.

### Ending at once

"Turn off for this device" tells the Worker to forget this browser's address and unsubscribes the browser. Other devices are untouched. Dismissing the browser's prompt leaves everything as it was. Nothing else in this feature can be cancelled: a notification that was sent cannot be withdrawn, and none ever is (see "When it ends").

### Becoming a run

Not applicable: no notification, and no press on one, sends a message to an agent. Pressing a notification only opens the page. (An approval cannot be decided from a notification; a question cannot be answered from one.)

### While the agent works: what is sent, and when

```mermaid
stateDiagram-v2
    [*] --> event
    event --> pushing : an approval is asked / alert_owner is called / a restore failed (at once)
    event --> waiting_15s : an owed, non-child run was judged as asking, or failed
    waiting_15s --> dropped : the owner saw the entry, the agent ran again, a Slack thread got the answer, or alert_owner was used in that run
    waiting_15s --> pushing : 15 s passed
    pushing --> told_by_push : a signed-in device's push service accepted it (Slack is not told)
    pushing --> slack : no device, only signed-out devices (they got the hint), or every push failed
    slack --> told_in_slack : Slack accepted the direct message (its thread now reaches the agent)
    slack --> not_told : Slack is not set up, the owner has no Slack person, or Slack refused for good
    slack --> retry : Slack or a push service failed in a passing way
    retry --> waiting_15s : a tell only, after 1, 2, 4 … 60 min
    retry --> not_told : an approval or alert_owner (one try)
```

Every event that sends a web push, with its exact words. The title is always the agent's name (its id if it has none); the icon is the app's; the notification's tag is the agent's id; pressing opens `/a/<id>`.

| Event | When | Push body | Slack, if Slack is told instead | Tried again |
| --- | --- | --- | --- | --- |
| An approval is asked for (any agent, a child too) | at once | "Waits for your approval of *tool*" with the tool's raw name, for example "Waits for your approval of superhuman_send_email". No arguments: not to whom, not what. | "*Cloud agent "name" wants to run `tool`*" with the arguments as JSON, "Agent `id` · Key `8 characters`", and the buttons "Approve" and "Refuse" | no; a failure is dropped silently |
| An owed run of a non-child agent ended asking (the judge said it needs an answer and was sure) | 15 s after the verdict, unless seen, told already, or running again | The judge's status line ("Asks whether to open a pull request"). If that line appears word for word in the answer, the answer's last paragraph instead. Bold and code marks removed, at most 900 characters. | the line in bold, a blank line, then the answer (its last 2,500 characters, "… " before them if cut); under it "*name* · reply in this message's thread to answer it" and, for the installation's first owner, "Open it" linking to the page | yes: after 1 min, doubling to 60 min, without end, while the outcome stands |
| An owed run of a non-child agent failed | 15 s after it failed, unless seen | "It stopped before it was done". The reason is not in the push. | "**It stopped before it was done**", then the reason in one line | yes, the same |
| The agent calls `alert_owner` (any agent, a child too; message up to 3,000 characters) | at once | The first paragraph if it is entirely bold; otherwise the **last** paragraph of the message | the message as Markdown, with the same footer | no; the agent gets the reason as an error ("*why*, so this did not reach your owner. Say so in your answer.") |
| The agent's files cannot be restored from the backup | at once, once per problem | the problem and, after it, "Send me a message to try again. To go back to the backup before it: cloud-agents use-previous-backup *id*" (one paragraph, so all of it up to 900 characters) | the problem, then that advice | at the next occasion, until one goes through |
| Turning the bell on | at once, this device only | title "Notifications are on", body "This device is told when an agent asks you something, fails or waits for your approval.", opens `/` | — | no; the device is forgotten |
| Any of the above, to a device whose sign-in has ended | the same | title "Agents", body "An agent has something for you. Sign in to see it.", opens `/` | sent as well | as the event |

Two messages go to Slack only, whatever the bell says: the daily "Cloudflare costs jumped" message ("*what jumped* An agent is finding out why: *link*") and alerts about watched jobs. Neither is a web push.

**When a push is held back because the page shows the agent.** Only the 15-second wait does this, and only for a run that asked or failed. If, within those 15 seconds (or before any retry), the owner's *seen through* reaches the run's last entry, nothing is sent. Seen means what it means everywhere ([agent-states](../foundations/agent-states.md#unread-and-needs-you)): the end of that conversation was on screen in a visible page with the chat settled, on any device, with or without anyone looking. "Read" by swipe and archiving count too, as they set the same mark. An approval and an `alert_owner` message are pushed at once regardless: with the chat open and the approval card on screen, the device still buzzes.

A tell is also dropped if the agent runs again before it is due (any message or wake deletes the outcome), if a Slack thread the run came from already got the answer, or if the agent used `alert_owner` successfully during that run.

What "took" means, and what follows:

- A push is "delivered" when the push service answers with success. The service then keeps it for up to a day for a device that is off or offline. The Worker cannot know whether it was shown.
- If at least one signed-in device's push was accepted, Slack gets nothing: no message, no Approve and Refuse buttons, no thread to reply in.
- If only signed-out devices accepted (the hint), or there are no devices, or all failed, Slack is told. If Slack then works, the run counts as told.
- "Told" is recorded per run (`told through`), so the same run is not told twice; an approval or alert has no such record and no retry.
- A user who has been disabled gets no push and no Slack message.

### When it ends: pressing, and what is left

Pressing a notification closes it and opens its address: if any window or tab of the page exists, the first one the browser lists is focused and told to go to the address (it goes there inside the page, adding a history entry); otherwise a new window opens at the address. The page accepts only `/` and `/a/<id>` from a notification.

- It opens the chat, at its end; not at the message, not Changes, not the approval card in particular.
- It does not mark anything read by itself; the chat does, as always, once its end is on screen.
- If a dialog or the palette is open in that window, the screen changes underneath and the dialog stays (seen, by sending the page the service worker's message while the palette was open).
- A draft in the message box of the agent that was showing is kept as a draft, as on any move.

Notifications are never taken back. Approving on the desktop, answering in the page, the agent running again, the approval expiring after 24 hours, reading on another device 16 seconds later: each leaves the notification on the phone until the owner dismisses it. The only removal is on sign-out. A second notification about the same agent replaces the first (same tag); the page does not ask for the replacement to alert again, so by the web platform's rule it replaces silently (inference from `showNotification` being called with `tag` and no `renotify`; not seen).

Source: `web/notifications.tsx` (`stateNow`, `turnOn`, `turnOff`, `renew`, `clear`, `useNotificationPresses`, `WORDS`), `web/public/notifications.js`, `web/main.tsx`, `src/index.ts` (the `push` routes), `src/access.ts` (`signedInUntil`), `src/control.ts` (`addPushDevice`, `#push`, `#pushTo`, `SIGNED_OUT_PUSH`, `PUSH_TIMEOUT_MS` 10 s, `#notify`, `requestApproval`, `#alert`, `alertOwner`, `alertUnlessSeen`, `#tellCloudflareJump`, the job watches' `send`), `src/web-push.ts` (`pushedWords`, `MOST_PUSHED` 900, `KEPT_SECONDS` 86,400, `pushedBy`, `parsePushDevice`), `src/owner-message.ts` (`tellOwner`, `deliverToOwner`, `agentPage`, `slackPerson`), `src/outcome.ts` (`tellAt`, `TELL_AFTER_MS`, `TELL_AGAIN_MS`, `afterTelling`, `outcomeAlert`, `MAX_TOLD`), `src/agent.ts` (`#tellOwner`, `#toldElsewhere`, `#noteTold`, the `alert_owner` tool, `#filesRestored`), `src/slack.ts` (`buildAlertBlocks`, `buildApprovalBlocks`), tests `web-push.test.ts`, `owner-message.test.ts`, `outcome.test.ts`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | The bell is per browser: a phone, a laptop and a second browser on the laptop are three devices. Narrow: the bell is on the list only. An iPhone or iPad must have the page on the Home Screen first ("install"). The installed page is named "Cloud agents" ("Agents" under the icon), opens at `/`, standalone, with no badge on its icon. Wide: the same popover under the bell. | A notification pressed on a narrow page lands in the chat with the back button to the list; on wide beside the list. |
| The agent's state | Asking (sure) or failed, owed, not a child: told after 15 s. Waiting for an approval: told at once. Asking but the judge was *unsure* (no small model, or it failed): the row shows "?" and counts in "Needs you", and **nothing is sent**. Finished without asking: nothing. Stopped: nothing. Archived: an archived agent's run restores it first, then as above. | If the agent runs again inside the 15 s, the tell is dropped. |
| Whose agent | Only the agent's owner is told. A member who prompted a shared agent is told nothing when it answers, asks or fails; the owner is told about a question that the member's prompt produced. | No effect. |
| Kind of agent | A child's ended run never tells (the parent gets the answer), even after the owner has written to the child (the test is "has a parent", not "owed"). A child's approval and `alert_owner` do notify, under the child's name. Sandbox or runner, project or none: no difference. | No effect. |
| Keys held | None. The bell and its popover are ordinary buttons; Escape closes the popover. While the popover is open, ⌘K and the other shortcuts are swallowed (it counts as a dialog). | — |

## Cancel and interrupt

"Before" is: the event has happened and nothing has been sent yet (the 15 s, or a retry wait). "While the agent works" is: the agent is busy.

| Event | Before it becomes a run (an event is waiting to be told) | While the agent works |
| --- | --- | --- |
| Stop | A stopped run records no outcome, so there is nothing to tell. Stopping does not withdraw a notification already sent. | An `alert_owner` already sent stays. An approval's notification stays although the approval ends with the run. |
| Sending another message meanwhile | A message accepted by the agent deletes the outcome: the pending tell is dropped. This is so for any message, also one from another agent. | No effect. |
| Going elsewhere in the page | Opening the agent so that its end is seen within the 15 s drops the tell. Going elsewhere does nothing. | No effect. |
| The agent finishes, asks or fails meanwhile | A newer run's outcome replaces the older; only the newest can be told. | The run's end is what starts a tell. |
| An approval or another agent's question arrives | Each agent's notification has its own tag, so they stack; two for one agent leave only the later. | The approval's push is sent at once while the agent is busy. |
| The agent is woken by something else | The pending tell is dropped with the outcome; the owner never hears about the question that was pending. If the new run ends asking, a new 15 s starts. | No effect. |
| Reload | The page renews this device's subscription quietly on load. No effect on what is pending on the Worker. | No effect. |
| The page is hidden or closed and shown again | A hidden page marks nothing seen, so the tell goes out. On return the open chat is marked seen; the notification already sent stays. | No effect. |
| The network is lost | The phone's push service holds a push for up to a day. If the Worker cannot reach the push service (10 s timeout) it counts as failed: a tell is retried after 1 min, doubling to 60; an approval's or alert's push is not retried, and Slack is tried in the same attempt. | The same. |
| The sign-in runs out | From the moment the device's recorded sign-in ends, it gets only the hint and Slack is told too. The page, when it finds itself signed out, clears the notifications showing. Nothing on the device says its notifications have been reduced. | The same. |
| Second device or tab, or another member | Every device with the bell on gets every push. Seeing the agent on any device within 15 s stops the tell for all. Reading it on one device later does not clear the notification on the others. | The same. |
| The target changes underneath | Archived by hand within 15 s: archiving marks the answer seen, so no tell. Renamed: later notifications carry the new name; one already shown keeps the old. An approval decided or expired: its notification stays. A notification for an agent that has since been archived opens its chat. | The same. |
| The window changes | No effect. | No effect. |

After a failure to tell: for a run, the Worker keeps retrying and nothing in the page shows that the owner was not reached. For `alert_owner`, the agent is told and asked to say so in its answer. For an approval, nobody is told that nobody was told; the card in the page and "Waits for your approval" on the row are the only signs.

## Interactions with other systems

**Access and sharing.** Notifications are the owner's. Another member gets none for an agent shared with them, whatever they did to it.

**What is kept, and where.** The Worker: per owner, each device's push address and keys and when its sign-in ends; one signing key pair per owner, made the first time a device asks; per agent, the entry through which the owner was told. This device: the browser's own subscription and the permission. Nothing in the tab.

**Parents and children.** See "Kind of agent". A parent that waits for an approval of its child's shows the child's name in the notification, and pressing opens the child.

**Archived agents.** An archived agent cannot have a tell pending (archiving marks it seen). Notifications already shown stay.

**Offline and reconnection.** A phone that was off gets what the push service kept, for a day, all at once on return; for one agent only the latest (the tag).

**Other devices and members.** No device knows about another. There is no "seen on your laptop, so not on your phone" beyond the 15 seconds.

**Notifications and unread.** A push does not change *unread* or *needs you*; they are computed from the same facts independently. The in-page signs of the same events are the row's mark, the filters' counts ("Needs you 6"), the approval card above the list, and on a narrow chat the back button's count ("All agents, 5 with news"). The tab's title is the open agent's name, or "Usage", "Settings", "Agents": no count and no state. No badge is set on the installed icon.

**Slack, the command line and Pi.** Slack is the fallback, and its message is richer than the push (the whole answer; Approve and Refuse buttons; a thread whose replies reach the agent). With the bell on, on any device that is still signed in, none of that is sent. The `alert_owner` tool tells the agent "Send your owner a message that reaches their phone, through Slack. Their reply reaches you": with the bell on it goes by push, and there is no thread for a reply. The CLI and Pi get no notifications; `cloud-agents approvals` lists approvals.

**Phone and desktop.** The same switch and words. iOS needs the page installed; a desktop browser must be running (or allowed to run in the background) to show a push.

**Keyboard and assistive technology.** The bell's label is "Notifications, on" or "Notifications, off"; "off" also stands for blocked, not installed, unsupported and not yet known. The popover has the dialog role with the title "Notifications".

## Edge cases

- **A laptop with the bell on silences Slack on the move.** The laptop's push service accepts the message while the lid is shut; the Worker counts the owner as told; the phone, whose bell was never turned on, relies on Slack and gets nothing.
- **`alert_owner` shows its end, not its start.** The tool asks for "the main point first"; the push shows the last paragraph unless the first is entirely bold. "The deploy failed.\n\nLogs are in /tmp/x." notifies as "Logs are in /tmp/x."
- **A question whose line is in the answer.** When the judge's line is a quotation from the answer, the push is the answer's last paragraph, up to 900 characters.
- **Unsure is silent.** With no small model for the agent's provider, no question ever notifies, while every one shows as "?".
- **The words on the bell leave things out.** They promise three events; `alert_owner` messages and a failed restore also arrive, and children's approvals.
- **A device that only gets hints still says "on".** The bell asks the Worker only whether the address is known.
- **Turning on can fail and come back.** See "Quiet renewal".
- **Two owners in one browser.** A subscription belongs to the browser; the address is stored under whoever turned it on. Not explored.
- **With no device and no Slack**, `alert_owner` fails with "Slack is not set up, so this did not reach your owner." (seen in the offline Worker); with a device whose push service fails, "A push service did not answer, so this did not reach your owner." (seen). Nothing suggests the bell.
- **The first owner only gets "Open it"** in Slack; other members' Slack alerts carry no link to the page.

## Open questions and verification

Seen in the preview (1440×900 and 390×844): the bell's place in the bar, "Notifications, off" and "on", the off and on words and buttons, Chrome's permission prompt ([picture](../pictures/global/wide-bell-permission-prompt.png)), the bell blue once on, ⌘K swallowed while the popover is open, the page going to `/a/<id>` and `/` on the service worker's message and refusing `/a/<id>/changes`, the palette staying open over it.

Seen in the offline Worker (1440×900): "The first notification could not be sent: A push service did not answer", the bell on after a reload all the same, `alert_owner` failing with each of the two reasons, no push and no Slack for a run the stand-in judge could not judge (unsure).

Not seen, read from code and tests: a notification actually drawn (this sandbox's desktop shows none, and `getNotifications()` came back empty after a simulated push); pressing one (the service worker's side); the hint to a signed-out device; the 15-second hold and its retries; Slack's messages; iOS and the installed page; the blocked, install and none states of the bell; replacement of a notification with the same tag.

Looks wrong (each is in [raw/global.md](../raw/global.md)):

- A bell that is on anywhere silences Slack, on the push service's word alone; with it go Slack's Approve and Refuse buttons and the reply thread that `alert_owner` promises.
- Turning the bell on can fail and then turn itself on at the next reload.
- `alert_owner`'s push shows the last paragraph of a message written main point first.
- An approval's push names a tool, not what is to be approved, and is tried once.
- A failure's push gives no reason.
- Notifications are never withdrawn: decided, answered, expired and read events stay on the phone.
- An approval and an alert notify even while the owner is looking at that agent.
- A question the judge was unsure about shows "?" and tells nobody.
- A device signed out for a day gets "An agent has something for you. Sign in to see it." for everything, and still says "on".
- A second notification for the same agent replaces the first without alerting again.
- The bell looks like an inbox and is a switch; "off" covers five states; there is no list of devices.
- The tab's title and the installed icon carry no count.
- A child the owner has written to can become unread and need them, but is never told.
- Cost jumps and job alerts go to Slack only; everything else prefers the push.

`main` was looked at for `web/notifications.tsx`, `web/public/notifications.js`, `src/web-push.ts`, `src/owner-message.ts`, `src/outcome.ts` and `src/control.ts`: unchanged from `503c472` when this was written.

Verified against tmustier/cloud-agents commit `503c472`
