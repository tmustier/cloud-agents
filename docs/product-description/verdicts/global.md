| ID | Verdict | Reason and evidence |
| --- | --- | --- |
| G-1 | gone | rowsNow selects .list a[data-agent]. Ctrl+Alt+Down opened Notes in the wide preview. Stepping stops at the list boundary. |
| G-2 | fixed | In a chat, keyboard submission of an unselected slash word leaves the draft with a notice; Send still sends literal text. Verified /desktop in Chrome (web/message-box.tsx). |
| G-3 | kept | A full push accepted by one signed-in device intentionally suppresses Slack. Changing the routing contract would duplicate alerts; test/owner-message.test.ts asserts it. |
| G-4 | gone | The chat’s menu, icon and offered commands use one archive operation, including the busy choice and undo period (web/chat.tsx). |
| G-5 | fixed | Quiet renewal now refuses an unknown endpoint; it cannot undo a failed first push. Added an offline Worker regression (Control.addPushDevice). |
| G-6 | fixed | Direct alerts preserve the main point at the start rather than using a question’s closing paragraph (src/web-push.ts, test/web-push.test.ts). |
| G-7 | kept | Ordinary reads still do not recall notifications on every device. Only a press, replacement or detected sign-out clears them; cross-device recall needs another delivery mechanism. |
| G-8 | fixed | Control sends the approval title and fields. `src/approval-alert.ts` claims each attempt by agent, task and key before the network call. `test/approval-alert.test.ts` and an offline restart cover timing and retirement. |
| G-9 | kept | tellAt deliberately excludes uncertain verdicts; otherwise a missing judge would notify on every normal reply. Reading can clear this inferred need (src/outcome.ts). |
| G-10 | kept | Expired devices intentionally get a generic hint. On represents registration, not authentication. Disclosing content after expiry would defeat the sign-in boundary (Control.#pushTo). |
| G-11 | kept | Direct alerts and approvals are immediate; suppressing them while a tab is open would require a new seen/acknowledged contract. Only delayed outcomes check prior reads. |
| G-12 | kept | The service worker keeps one tag per agent without renotify. More interruptions for quick successive alerts are a preference change. |
| G-13 | fixed | Failure pushes include the reason after the first line, within the existing size limit (Control.#alert, test/web-push.test.ts). |
| G-14 | gone | The Keys panel and ? now list single-key shortcuts (web/keys.tsx). Slash commands, global actions and context-specific commands still have different scopes. |
| G-15 | kept | Named agent and matching message navigate to distinct destinations. Combining them or adding owner/status metadata would redesign SearchDialog results (web/palette.tsx). |
| G-16 | kept | Local metadata uses substrings while indexed conversation search uses word prefixes. Unifying them would change result sets (matching, src/said.ts). |
| G-17 | kept | Agent.#indexSaid waits for the run to end. Live indexing would change when incomplete responses enter the stored index. |
| G-18 | kept | SaidIndex returns the newest hit per agent. Full stepping and in-chat match highlighting are new search features. |
| G-19 | kept | On phones Search is on the list; Ctrl or ⌘K remains available with a keyboard. No new control added to the chat header. |
| G-20 | kept | focusOf treats role=dialog as modal, including some popovers. Allowing global keys behind all dialogs would change protected focus behaviour (web/shortcuts.ts). |
| G-21 | fixed | Notification presses close Search before routing. Agent-scoped native dialogs unmount with the old chat, and the same path is not pushed twice (web/notifications.tsx, web/main.tsx). |
| G-22 | gone | Notifications is now a named menu item whose expanded copy explains blocked, unsupported and installation states. It is not a device inventory (web/notifications.tsx). |
| G-23 | kept | No OS badge or global unread tab count. A new badge needs a product choice between requests, messages and families. |
| G-24 | fixed | `#runAsked` records direct owner input separately from messages owed to other writers. `tellAt` includes the child whose owner wrote to it, not a routine answer to a parent. Tested through the offline Slack service and `test/outcome.test.ts`. |
| G-25 | kept | Slack-native thread replies are a separate channel from fallback alerts; disabling those replies from a browser switch would change Slack behaviour. |
| G-26 | fixed | Both delivery failures are returned together and the tool text describes signed-in push with Slack fallback (src/owner-message.ts, src/agent.ts). |
| G-27 | kept | Recent agents means most recently updated, not navigation history. The page does not keep a separate visited-agent list (Results). |
| G-28 | fixed | Long palette titles can shrink and wrap within their result rather than pushing the shortcut out of bounds (web/page.css). |
| G-29 | duplicate | ST9. The palette’s project actions use represented projects too; the picker and Settings still expose empty projects. |
| G-30 | fixed | Alt+Enter in Search is no longer consumed by New agent’s global accelerator; the dialog gets the event (web/palette.tsx). |
| G-31 | fixed | New: the global New agent accelerator swallowed Alt+Enter before an available chat queue could receive it. The pending Send button now indicates when to pass it through. Offline queue test passed. |
