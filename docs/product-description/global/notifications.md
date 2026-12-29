# Notifications

## Summary

“Notifications” in Settings is a switch for this device, not an inbox. Web push and Slack are not two guaranteed copies. If one signed-in device’s service accepts the full message, the Worker normally omits Slack.

## The simple case

Open Settings → Notifications and press “Turn on”. Give the browser permission. A first push says “Notifications are on”. Later, pressing a question notification opens that agent, not a particular message or an approval decision. One about several agents opens [Focus](../list/places.md).

## The interaction, event by event

### Starting

The page looks up the browser subscription and whether it is registered for this owner. The text below it distinguishes a browser that cannot notify, an iPhone or iPad needing Home Screen installation, permission blocked, available but off and on. “Turn off” removes that registration and unsubscribes here.

An app on a home screen, or installed on a computer, starts without a subscription of its own, also where the one it replaces had one. While it has none, the list and Focus show “Notifications are off” with “Turn on” and a cross. The cross, or turning notifications off in Settings, keeps the line away on that device. A browser tab doesn’t show it.

### Ending at once

Refusing permission does not switch on. A failed first notification removes the new registration. A quiet sign-in refresh only renews an already registered endpoint; it cannot silently enable one. A browser subscription alone is not proof of registration.

### Becoming a run

Turning on does not start an agent. Later events take different routes:

- A judged question or failure on an owed top-level run, or on a child the owner asked directly, can schedule a notification 15 seconds later. An uncertain judgement alone does not. Seeing that answer, receiving it in its Slack thread or getting the same question in a direct alert can prevent the send. An alert about another matter does not suppress it.
- A request for approval and a direct agent alert do not wait for that reading window. A failure to restore files can also use an alert.
- Slack-native replies can continue in their thread independently of the device switch.

### While the agent works

The Worker tries registered devices. An expired sign-in gets “An agent has something for you. Sign in to see it.” instead of the name and body. When no device accepts a full message, Slack is also attempted. A push service can accept for an offline device and keep the message for up to a day. Acceptance does not establish that the owner saw it.

The full title names the agent. A question’s body generally uses its bold headline or last paragraph. A direct alert starts at the beginning; failure text includes the reason where available. An approval uses its title and available fields. Bodies are shortened to 900 characters. Push has no inline decision buttons. A Slack message can include buttons and a reply thread.

On an iPhone or iPad, and on a computer that shows numbers on icons, the installed app's icon has the number of agents that need the owner: those that ask, failed, wait for approval or missed a run, each counted once with the agents below it, and none that is put off or shared by someone else. iOS shows it only once notifications are allowed and Badges is on for the app in the iPhone’s settings, which a page can’t see. The open page keeps the number current, sets it as notifications are turned on and as the app is left, and each notification that tells all brings the number of that moment. Browsers let no notification change it silently, so what the owner settles on another device stays in the number until the app is opened or notified again. A detected sign-out takes the number off.

### When it ends

A later notification for the same agent uses the same tag. Signed-out hints share one tag. Pressing closes the notification, prefers a window already showing that path, otherwise focuses another page or opens one. It closes Search and avoids adding a duplicate entry for the current path. An ordinary read in chat does not recall a delivered notification. A detected sign-out clears displayed notifications here.

```mermaid
stateDiagram-v2
    [*] --> Off
    Off --> Permission: Turn on
    Permission --> Off: blocked or failed
    Permission --> On: first push accepted
    On --> On: renew while signed in
    On --> Hint: sign-in expires
    Hint --> On: renew
    On --> Off: turn off
```

Source: `web/notifications.tsx`, `web/public/notifications.js`, `clients/pi-roam/needs-owner.ts`, `src/agent.ts`, `src/control.ts`, `src/approval-alert.ts`, `src/approval-alert-jobs.ts`, `src/outcome.ts`, `src/owner-message.ts`, `src/web-push.ts`, `test/owner-message.test.ts`, `test/web-push.test.ts`, `test/offline.e2e.test.ts`.

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | Supported device or install needed | The switch applies only here. |
| The agent’s state | Approval, direct alert or ended run | Delayed tells and immediate sends differ. |
| Whose agent | Owner registration | Workspace readers do not inherit it. |
| Kind of agent | A child reports to its parent | A question or failure after the owner addressed that child directly can alert them. Approval requests have their own route. |
| Keys held | Enter activates a focused button | The OS controls notification presses. |

## Cancel and interrupt

| | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | A stopped run need not produce an outcome | Stop does not recall a sent alert. |
| Another message | A newer run can supersede a pending tell | Already delivered messages remain. |
| Go elsewhere | Viewing the answer in time can suppress the tell | Leaving does not disable registration. |
| Agent finishes, asks or fails | The newer outcome can replace the earlier | A failure can qualify even without a question. |
| Another approval or question | A different agent gets another tag | Same-agent alerts can replace each other. |
| Another wake | A wake can supersede the pending outcome | A new run can qualify separately. |
| Reload | Quiet renewal checks registration | Outstanding Worker work is independent. |
| Hide and return | Hidden pages cannot establish a new read | The push service can accept while hidden. |
| Network loss | Turn-on failure can leave this device off | Transient outcome and approval alert failures retry. A permanently unavailable route does not. |
| Sign-in ends | Full delivery becomes a generic hint | Slack is tried unless another signed-in device took the message. |
| Another device or member | Any qualifying read can suppress the delayed tell | The switch on one phone does not switch off another. |
| Target changes | A later alert can use a new name | Previously shown text need not change. |
| Window or touch changes | No effect on registration | The opened page uses its own width. |

## Interactions with other systems

**Access and sharing.** The Worker addresses the agent’s owner. Disabled owners are not sent ordinary full pushes.

**What is kept, and where.** Browser subscription locally; endpoint, keys and sign-in expiry per owner on the Worker. The tab remembers a successful quiet refresh.

**Parents and children.** The child can be the named subject of an immediate request.

**Archived agents.** Archiving marks read but cannot recall a push.

**Offline and reconnection.** A gone subscription is removed. Until the push service reports it gone, a removed app's subscription can still accept messages, which keeps them from Slack. A transient delivery failure differs from no available route.

**Other devices and members.** There is no device inventory here. A laptop’s acceptance can silence Slack even while the laptop is shut.

**Notifications and unread.** Push delivery is separate from unread and Needs you. Ambiguous inferred questions need not generate a tell.

**Slack, the command line and Pi.** Slack is a fallback for the shared delivery path, not a mirror of every device message. CLI and Pi are not push destinations.

**Phone and desktop.** Installed iOS and a desktop browser use the same setting when supported.

**Keyboard and assistive technology.** The button says what it does, “Turn on” or “Turn off”.

## Edge cases

A delivered hint alone is not a full message. A direct alert’s failed delivery can describe both Slack and push. For an ended run or a first approval alert, transient failure starts a retry after a minute and backs off up to an hour. There are no reminders after acceptance. An approval retry stops on decision, withdrawal or expiry, even after a Worker restart. Direct alerts report failure to the agent instead. A selected agent behind another dialog can still be awkward to reach.

## Open questions and verification

The local Worker and a stand-in Slack API reproduced an outage, restart, one live and one stopped call, a direct child question, a repeated alert and a different question after an alert. Unit tests cover subscription status and retry timings. No real push service, Slack recipient, expired iPhone session or multiple OS windows were exercised.

Follow-up checked on `7ce1cba`.
