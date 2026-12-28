# Phone and desktop

Every difference between the narrow page (under 860 px) and the wide page (860 px and over), what else changes with touch, and what happens when a window crosses from one to the other. The difference tables come first; the template's sections follow.

How to read the sources in this document: **seen (touch 390)** means the preview or the offline Worker in Chrome with an emulated iPhone 14 (390×844, device pixel ratio 3, `pointer: coarse`, `hover: none`, touch events, an iPhone user agent); **seen (390)** means the same size with a mouse (`agent-browser set viewport 390 844 2`); **seen (1440)** and **seen (1000)** are a mouse at 1440×900 and 1000×800. "Preview" is `node scripts/preview-page.mjs`; "stress preview" is a copy of that script, run from `/tmp`, with one more invented family (a 98-character name, a 120-character status line, a 46-character branch, three 60-character replies, six chips, an approval with long arguments, a nine-column table); "offline" is `npm run dev:offline`. Swipes and drags were made by dispatching `TouchEvent`s and `PointerEvent`s from the page's own script, not by a finger. **Read** means from the code only.

## Summary

The page has one breakpoint in its own code (`width < 860px`, as `NARROW` in `web/hooks.ts` and as two media queries in `web/page.css`) and calls the two sides "one screen at a time, as on a phone" and the rest. That is not the whole of it. Seven separate conditions decide what a person gets, and they are independent of each other:

| Condition | Where | Decides |
| --- | --- | --- |
| width under 860 px | `web/hooks.ts` `NARROW`, `useNarrow`; `web/page.css` `@media (width < 860px)` and `(width >= 860px)`; `web/agent-list.tsx` `window.innerWidth >= 860` | one screen or two; slides; back buttons; swipe back; the bottom sheet or the ⋯ menu; where model, thinking and figures are; the round "+"; the search field; "Next *name* ›"; whether opening another agent adds a history entry |
| width of 1200 px and over | `web/page.css` `@media (width >= 1200px)` | whether Changes, Desktop or a portal sits beside the chat or replaces it |
| width under 480 px | `web/page.css` `@media (width < 480px)` | the cached column of the Usage tables |
| `pointer: coarse` (the main pointer is a finger) | `web/message-box.tsx` `touch`; `web/keyboard.ts` `TOUCH`; the three pickers; four blocks in `web/page.css` | what Enter does in the message box; keeping the keyboard up on the way to "New agent"; whether a picker's search field takes the focus; larger press areas |
| `pointer: fine` | `web/page.css` `.only-touch` | the "Keyboard" button on the Desktop screen |
| `hover: none` | `web/page.css` three blocks | shortcut hints; the "+" beside each project's heading; the link and time under one's own message |
| touch events and pointer events arriving at all (no media query) | `web/swipe.ts`, `web/agent-list.tsx` `useRowSwipes`, `web/drag-new.ts` | row swipes (any width); dragging "+" (any pointer, any width) |

Two more are read from the machine, not the window: `navigator.platform` matching `Mac|iPhone|iPad` (which keys the shortcuts use and how they are named, `web/shortcuts.ts`), and `navigator.userAgent` matching `iPhone|iPad` (what the bell says when notifications are not available, `web/notifications.tsx`). Nothing in the page reads `display-mode: standalone`: the installed page is the same page.

The combinations nobody chose are where most of what looks wrong sits: a narrow window with a mouse (no swipes, so no way to mark read, pin or archive from the list), a wide touch screen (row swipes work, swipe back does not, Enter does not send), a window between 860 and 1199 px (called wide, but Changes replaces the chat as on a phone), and a window that crosses 860 px with something open.

Source: `web/hooks.ts`, `web/page.css`, `web/message-box.tsx`, `web/keyboard.ts`, `web/swipe.ts`, `web/swipe-back.ts`, `web/drag-new.ts`, `web/agent-list.tsx`, `web/shortcuts.ts`, `web/notifications.tsx`.

## 1. Every difference

"Reason" quotes a comment or doc comment in the code where there is one; "none given" means the code says nothing. Reasons that are obvious from the layout (there is no room) are still marked "none given" when the code does not state them.

### 1a. By width (860 px)

| # | What differs | Where | Narrow (under 860 px) | Wide (860 px and over) | Reason in the code |
| --- | --- | --- | --- | --- | --- |
| W1 | How many screens show | `page.css` `main`, `main > :not(.list)`, `main[data-inside]`, `@media (width >= 860px) main` | One: the list, or one of chat, new agent, Usage, Settings, Changes, Desktop, portal | The list in a fixed 300 px column on the left with a border; the other screen in the rest | `hooks.ts` `useNarrow`: "Whether one screen shows at a time, as on a phone." |
| W2 | What `/` shows | `main.tsx` (the new-agent screen is always drawn at `/`), `page.css` `main > :not(.list) { display: none }` | The list. The new-agent screen is in the page but not shown | The list and "New agent" with the cursor in "Describe a task" | none given |
| W3 | Where the owner lands after "Mark as unread", after archiving from the chat, and after "Archive" in the next steps with no other agent with news | `chat.tsx` (`go("/")`, `toList()`), W2 | The list | "New agent", with the cursor in "Describe a task". Seen (1440): history gains an entry `{inside: true, from: "/a/notes"}` | none given |
| W4 | Movement between screens | `hooks.ts` `tell`; `page.css` `html[data-nav]…`, `@keyframes enter-front` etc. | A 220 ms slide: forward, the new screen comes in from the right over the old one, which moves 25 % left and fades to 0.6; back is the reverse. Not with "reduce motion", not in a browser without view transitions, not when the browser's own back gesture or button was used | None; the right side is replaced at once | `hooks.ts`: "on a phone the next screen slides in `towards` it"; "A phone's browser slides the page itself when a swipe goes back, so only the page's own way back slides here." |
| W5 | Back button in the bar of chat, new agent, Usage, Settings | `.only-narrow` in `chat.tsx`, `new-agent.tsx`, `usage.tsx`, `settings.tsx` | Chat: "All agents" or "All agents, *N* with news" with *N* in a blue badge. New agent: "Back". Usage, Settings: "All agents" | None | none given |
| W6 | Back button in Changes, Desktop, portal | `changes.tsx`, `desktop.tsx`, `portal.tsx` (no `only-narrow`) | "Back to the chat" | The same button, also at 1200 px and over where the chat is still showing beside it; there it closes the right-hand column | none given |
| W7 | Swipe from left to right to go back | `swipe-back.ts` `useSwipeBack` (`!narrow` returns) | With touch events: the screen follows the finger, the list (or the chat) shows under it with a shadow; past 35 % of the width, or a flick of at least 40 px faster than 0.5 px/ms, it goes back after 180 ms | None, also on a wide touch screen | "On a phone, lets a swipe to the right take the screen that shows with it and go back to `to`" |
| W8 | Whether opening another agent adds a history entry | `agent-list.tsx` row `onClick`: `go(…, selected !== undefined && window.innerWidth >= 860)` | Always adds one | Replaces the entry when an agent is already open, so browser Back leaves all agents at once | none given |
| W9 | The list's heading | `page.css` `.list .bar`, `.list .bar h1` | "Agents" at 22 px, no line under the bar | "Agents" at 16 px, a line under the bar | none given |
| W10 | "+" (new agent) | `agent-list.tsx`: `.new.only-narrow.drags`, `.icon.only-wide.drags` | A round 56×56 px button fixed at the bottom right of the list, over the rows; no title | A 44×44 px "+" at the right of the list's bar with the title "New agent. Drag it onto a project to start one there." | none given |
| W11 | Room under the last row | `page.css` `.list > .scroll { padding-block-end: calc(88px + env(safe-area-inset-bottom)) }` | 88 px plus the safe area, so the last row can be scrolled clear of the round "+" | None | none given |
| W12 | Search | `agent-list.tsx` `.icon.only-narrow` "Search"; `palette.tsx` `SearchTrigger` `.search.only-wide` | A magnifier in the list's bar | A 252×44 px "Search" field above the filters with the key hint ("Ctrl K" or "⌘ K") | none given |
| W13 | The palette's field and shape | `palette.tsx` (`placeholder={narrow ? …}`), `page.css` `.palette` in the narrow block | Placeholder "Search". 8 px from the top and sides (374 px wide at 390), as tall as the page less 16 px, 14 px corners, the ✕ has a press area 10 px larger each way | Placeholder "Search agents, actions and what was said". 768 px wide, 48 px from the top (seen at 1440) | none given. Commit `8eee8a9` is titled "… and give search the phone's screen" |
| W14 | Commands offered in the palette | `palette.tsx` `REPEATED`, `!(narrow && REPEATED.has(name))` | No "Next agent in the list", no "Previous agent in the list" | Both listed, with "Ctrl Alt ↓" and "Ctrl Alt ↑" | `REPEATED`: "The commands that a held key runs again." (Both do nothing at this commit; see open questions.) |
| W15 | Height of a row with no status line | `page.css` `.list a { min-block-size: 48px }`, wide block `38px` | 48 px | 38 px. (A row with a status line is 55.5 px on both, measured.) | none given |
| W16 | Width the list gets | W1 | The whole window: 390 px on the phone | 300 px, always. Names and status lines are cut shorter on a 1440 px screen than on a 390 px phone (picture in section 4) | none given |
| W17 | Height of the chat's bar | `page.css` `.chat > .bar` in the narrow block | At least 52 px (64 px when a parent's name is above the name) | At least 48 px | none given |
| W18 | Line under the agent's name | `chat.tsx` `{narrow && <button className="under">…}` | A grey line that is a button to the bottom sheet: "477.3K/1M · $12.23 · Opus 5.5 med" once the chat is live; before that the agent's status line, or its repository, or a blank | None | none given. `test/phone.test.ts`: "gives the context and the cost, then the model briefly" |
| W19 | "Desktop" in the bar | `chat.tsx` `hasDesktop && !narrow` | Not in the bar; a "Desktop" door in the bottom sheet | A monitor icon titled "Desktop" | none given |
| W20 | What "More" (⋯) opens | `chat.tsx` `narrow ? <button … setShowMore> : <Menu>`; `page.css` `.sheet`, `.menu` | The bottom sheet: grab bar; name; "*project* · *repository*"; for another member's agent "*Name*’s agent, shared with the workspace to read." or "…to prompt. It works with their sign-ins and at their cost."; model pill and thinking levels; the figures card; "Desktop" and "Changes" doors; then the actions, each 46 px tall, "Archive" or "Restore" last under a line, "Stop it and its agents" in red | A popover of the actions only, each 44 px tall, fixed 50 px from the top and 8 px from the right edge of the window | none given |
| W21 | "Tokens and cost" | `chat.tsx` sheet: `item.name !== "usage" \|\| models === undefined \|\| live === undefined` | Not among the actions once the chat is live: pressing the figures card opens it. The card does not say so on screen (its accessible name is "Tokens and cost by model and tool. …") | An item of the menu; also "By model and tool" in the figures popover | none given |
| W22 | Model and thinking pickers | `chat.tsx` `footer={!narrow && … pickers}`, sheet `.picks`; `model-picker.tsx` `levelsInRow={narrow}` | In the bottom sheet. Thinking is a row of every level ("off", "low", "med", "high"), one press each | Under the message box. Thinking is a dropdown showing the current level | Prop `levelsInRow`: "Shows every thinking level, one press away, where there is room for them." |
| W23 | Context, cache and cost | `chat.tsx` `{!narrow && <Figures>}`, `<FigureCard>` in the sheet; `figures.tsx` | In the line under the name (context, cost, model, level; no cache rate) and as a card in the sheet: a bar, "Context 477.3K of 1M tokens (48%)", "Read from cache 93%", "Cost so far $12.23" | Under the box at the right: a 48 px bar, "84K/1M", "CH 93%", "$1.27"; pressing opens a popover with the same three lines and "By model and tool" | none given |
| W24 | The next steps | `page.css` `.steps` and the wide block (`flex-wrap: wrap; overflow: visible; mask-image: none`) | One line that scrolls sideways, no scrollbar, the last 20 px fading out | Wraps onto as many lines as it needs | none given |
| W25 | "Next *name* ›" | `chat.tsx` `next={narrow && agent?.needsYou === undefined ? news[0] : undefined}`; `next-steps.tsx` `onward` | At the right of the next steps when this agent does not need the owner and no reply is offered: "Next overnight-devloop ›" opens the next agent with news, replacing this one in history | Never | Prop `next`: "Another agent with news, offered once this one asks nothing." |
| W26 | Side padding of the dock | `page.css` `.box`, `.steps`, `.next .notice` | 12 px | 16 px | none given |
| W27 | Changes, Desktop, a portal | `page.css` `.agent[data-beside] > .chat { display: none }`, `@media (width >= 1200px)` | Replace the chat | 860 to 1199 px: replace the chat, the list stays. 1200 px and over: a second column, the chat and it each half of what the list leaves (570 px each at 1440) | none given |
| W28 | Before-and-after pictures wider than tall | `page.css` `@media (width < 860px) .change[data-shape="wide"] .sides` | One above the other | Side by side | `before-after.tsx`: "…and on a narrow screen when they are wider than tall." |
| W29 | Sideways touches in a chat or in Changes | `page.css` narrow block `.chat .scroll, .changes .scroll { touch-action: pan-y }` | Left to the page (for swipe back) | Left to the browser | none given |

### 1b. By the kind of pointer and by hover

| # | What differs | Where | With a finger | With a mouse | Reason in the code |
| --- | --- | --- | --- | --- | --- |
| T1 | Enter in the message box (chat and new agent) | `message-box.tsx` `submitShortcut={touch.matches ? "mod-enter" : "enter"}` | Enter makes a new line; ⌘Enter sends (Ctrl+Enter on a machine that is not Apple's). The Send button sends. Seen (touch 390, offline): Enter added a line; Meta+Enter started the agent; Ctrl+Enter did nothing, because the emulated phone says it is an iPhone | Enter sends; Shift+Enter makes a new line | none given |
| T2 | The keyboard on the way to "New agent" | `keyboard.ts` `holdKeyboard`, called by `hooks.ts` `go` when the next address is `/new` | An invisible field takes the focus during the press and the message box takes it over | Nothing | "A phone opens its keyboard only for a field focused during a press, and the next screen focuses its box after the press, once it has slid in. A hidden field takes the focus during the press; the box then takes it over with the keyboard already open." |
| T3 | Focus when a model, project or repository picker opens | `model-picker.tsx`, `project-picker.tsx`, `repository-picker.tsx`: `initialFocus={…(pointer: coarse)… ? popup : undefined}` | The list itself; the search field is there but not focused | The search field | "A focused search raises a phone's keyboard over the list." |
| T4 | "Approve", "Refuse" and the one-line summary in an approval card | `page.css` `@media (pointer: coarse) .approval button { min-block-size: 44px; padding-inline: 18px }` | 44 px tall. The rule catches every button in the card, so the two-line summary of the arguments is also pushed in 18 px from the left, out of line with the tool's name above it | 32 px tall; the summary is flush left | none given |
| T5 | Chips under a chat | `page.css` `@media (pointer: coarse) .watches…` | 16 px between rows of chips; each × has a press area of 44×40 px around its 24×24 px | 8 px between rows; × is 24×24 px | none given |
| T6 | Copy, quote and link under an answer | `page.css` `@media (pointer: coarse) .acts [data-icon-button]::after { inset: -10px -2px }` | Press area 28×44 px around 24×24 px | 24×24 px | none given |
| T7 | Heights of the model pill, the "*N* agents" line, a group's heading | same block: `.footer .pick, .started, .group h2 button { min-block-size: 40px }` | 40 px | 26 px (pill), 32 px, 36 px | none given |
| T8 | Options in dropdowns | same block: `[role="option"] { min-block-size: 44px }` | 44 px | 32 px | none given |
| T9 | "Keyboard" on the Desktop screen | `desktop.tsx` `.only-touch`; `page.css` `@media (pointer: fine) .only-touch { display: none }` | A keyboard icon in the bar that raises the on-screen keyboard to type into the agent's desktop; disabled until the desktop is live | Not shown | none given |
| H1 | Shortcut hints | `palette.tsx` `KeysView` `.only-keys`; `page.css` `@media (hover: none) .only-keys { display: none }` | Hidden: no "Alt ⏎" beside "New agent", no "Ctrl K" | Shown, also in a narrow window | none given |
| H2 | "+" beside a project's heading ("New agent in *project*") | `page.css` `.group .add { opacity: 0 }`, shown on `.head:hover`, `:focus-visible`, `[data-drop]`; `@media (hover: none) .group .add { opacity: 1 }` | Always visible, 32×32 px | Invisible until the pointer is over the heading or the button has keyboard focus. Seen (1440): opacity 0, then 1 on hover | none given |
| H3 | Link and time under one's own message | `page.css` `@media (hover: none) .said:not([data-acts]) > .acts { display: none }`; `chat-rows.tsx` `Said` (`onClick` toggles `data-acts`) | Hidden until the bubble is pressed; pressing again hides them | Always shown | none given |
| H4 | Hover feedback | `page.css` `@media (hover: hover) .step:hover, .stat:hover`; ungated `:hover` on `.days button`, `.group .add`, `.used a`, `.used button.link`, `.diff > [data-asks]` | None. A diff line gives no sign that pressing it opens a comment field | A darker pill; a blue edge at the left of a diff line that can be commented on; an underline on Usage's links | none given |
| H5 | `title` tooltips | attributes in `agent-list.tsx`, `chat.tsx`, `archive-button.tsx`, `portal.tsx`, `watch-chips.tsx`, `chat-rows.tsx` `Clock`, `usage.tsx` | Never shown | Shown on hover. They carry text that is nowhere else: see section 2 | none given |

### 1c. With touch events, whatever the width

| # | What | Where | Behaviour | Reason in the code |
| --- | --- | --- | --- | --- |
| E1 | Swiping a row left | `agent-list.tsx` `useRowSwipes`, `swipe.ts` | Reveals "Pin" or "Unpin" and "Archive" or "Restore", 84 px each. It stays open when released past half their width or flicked; the next press anywhere else closes it, and a press on a row within 400 ms of that does not open the agent | "Swipes on the list's rows: to the left for a row's buttons, to the right to mark it read or unread. One row at a time; a press anywhere else puts it back." |
| E2 | Swiping a row right | same | Shows "Read" or "Unread" on a blue ground; released past 84 px it marks the agent so | same |
| E3 | What a swipe leaves alone | `swipe.ts` | The outer 24 px at each side of the window; two fingers; a move of under 10 px; a move that is not at least 1.5 times as far sideways as up or down | `EDGE`: "the screen's edges belong to the browser's own way back and forward." |
| E4 | Dragging "+" | `drag-new.ts` `useDragNew`, both "+" | After 8 px the "+" follows the pointer (finger, mouse or pen) as a round blue button; the project group under it gets a blue outline and a grey ground; within 56 px of the list's top or bottom the list scrolls 10 px a frame; releasing over a group opens "New agent" in that project; Escape or a cancelled touch drops it | "Lets a + be dragged, with a mouse or a finger, onto a group of the list…" |

Seen (1440, dispatched touch events): a row swiped left opened onto "Pin" and "Archive" in the 300 px list; a row swiped right was marked read. So a touch laptop or a tablet in landscape has row swipes and no swipe back.

### 1d. By machine

| # | What | Where | Apple (`navigator.platform` matches `Mac\|iPhone\|iPad`) | Others | Reason |
| --- | --- | --- | --- | --- | --- |
| M1 | Shortcut keys and their names | `shortcuts.ts` `isMac`, `keyNames`, `isPressed` | ⌘K; ⌥⏎; ⇧⌥⏎; ⌃⌥↑ and ⌃⌥↓; ⇧⌘E | Ctrl K; Alt ⏎; Alt Shift ⏎; Ctrl Alt ↑ and ↓; Ctrl Shift E | "The keys as this machine names them, such as ⌘ and K." |
| M2 | What the bell says where notifications cannot work | `notifications.tsx` `stateNow` (`/iPhone\|iPad/.test(navigator.userAgent)`) | On an iPhone or iPad that is not installed: "On an iPhone or iPad, add this page to the Home Screen first (Share, then Add to Home Screen) and turn notifications on from there." | "This browser can't notify for a page." | none given |

### 1e. The same on both, though one might expect otherwise

- The approval card, "Yes" and "No" under a row, the filters, groups and folds, the Archive button's two presses, the Send and Stop button, steering and stopping, drafts, chips, and every dialog (Rename, share, move, tokens and cost) behave the same. Seen (touch 390, offline): a message sent while the agent worked showed "Sending to the running agent"; Stop returned the text "queued steer" to the box.
- Opening a chat does not put the cursor in the message box on either layout. Only "New agent" does.
- A line comment in Changes is added with ⌘Enter or Ctrl+Enter on every device, and Enter is a new line there (`web/diff.tsx` `CommentForm`). With a mouse that is the opposite of the message box.
- The shortcuts are not tied to the width. Seen (390, mouse): Ctrl+K opened the palette, Alt+Enter opened "New agent", Ctrl+Shift+E archived the open agent.
- Text in the bars, the list, summaries and buttons cannot be selected on either layout (`page.css` `user-select: none; -webkit-touch-callout: none` on `.bar, .list, .facts, summary, button`), so an agent's name or status line cannot be copied from the list, and a long press on a row brings no link menu on a phone.

Source: `web/page.css` (every block named), `web/hooks.ts`, `web/chat.tsx`, `web/agent-list.tsx`, `web/palette.tsx`, `web/next-steps.tsx`, `web/model-picker.tsx`, `web/figures.tsx`, `web/message-box.tsx`, `web/keyboard.ts`, `web/swipe.ts`, `web/swipe-back.ts`, `web/drag-new.ts`, `web/desktop.tsx`, `web/chat-rows.tsx`, `web/shortcuts.ts`, `web/notifications.tsx`, `test/phone.test.ts`.

## 2. Reachable on one and not the other

### Only on narrow

| Thing | Where it is | On wide instead |
| --- | --- | --- |
| "Next *name* ›" | the next steps | Nothing. The list is beside the chat; there is no "next with news" control, and the two commands that would step through the list do nothing |
| "All agents, *N* with news" and its badge | the back button | Nothing counts single agents with news; the filters count families |
| Every thinking level one press away | the bottom sheet | A dropdown: two presses |
| The agent's project and repository, and whose agent it is, in the chat | the bottom sheet | Not stated anywhere in the chat (also raw/header.md H-21) |
| A "Changes" button when nothing has changed | the bottom sheet's "Changes" door is always there | Seen (1440, "Notes on the launch"): the bar has "Desktop", "Archive", "More" and no way to Changes. Only the palette's "Show changed files" or the address |
| Swipe back | any inner screen, with touch | The list is already there; from Changes, Desktop and a portal only the back button |
| Slides | every move | None |

### Only on wide

| Thing | Where it is | On narrow instead |
| --- | --- | --- |
| The search field with its key hint | above the filters | The magnifier |
| "Next agent in the list", "Previous agent in the list" in the palette | palette | Left out of the list of actions; the keys are not disabled. (They do nothing on either.) |
| The cache rate at a glance ("CH 93%") | under the message box | In the sheet's card, one press away |
| The figures popover and "By model and tool" | under the message box | The card in the sheet, which is the button |
| The list while reading a chat | always | The back button's count only |
| Chat and Changes, Desktop or a portal at once | from 1200 px | Never; a line comment is added to a message box that is not on screen, with "Added to your message: …" under the line (seen at 1000; also raw/header.md H-9) |

### Only with a mouse or trackpad (hover)

| Thing | Text |
| --- | --- |
| The whole status line of a row, when it is cut | the row's `title`: every part joined by " · ", for instance "On onboarding-emails-australia-new-zealand-march, not merged · Asks whether to send the three drafts to marketing now or wait for the legal review to finish on Thursday afternoon first" |
| That "+" can be dragged | the wide "+" only: "New agent. Drag it onto a project to start one there." The round "+" has no title and nothing else says it |
| The full date and time of a message or answer | `title` of the time under it (`toLocaleString`); the visible text is the time, with the day and month only when not today, never the year |
| The address a watch chip points at | `title` of "Watching weather-app#41" |
| A day's amount on Usage without pressing it | `title` of each column: "Sun 20 Dec: $38.73, $4.33 of it Cloudflare". A press selects the day instead |
| "Desktop", "Archive", "Reload", "Open in a new tab", "New agent in *project*" | names of icon buttons |
| That a diff line can be commented on | the blue edge on hover |

### Only with touch

| Thing | Without touch |
| --- | --- |
| Mark an agent read without opening it (swipe right, "Read") | No way on any layout. Opening it is the only way |
| Mark an agent unread from the list (swipe right, "Unread") | "Mark as unread" in the ⋯ menu or sheet, from inside the chat |
| "Pin", "Unpin", "Archive", "Restore" from the list (swipe left) | From inside the chat; "Archive done" for done families; nothing for the rest |
| Swipe back | The back button |
| "Keyboard" on the Desktop screen | A real keyboard |

A narrow window on a computer with a mouse therefore has the phone's layout and none of the phone's gestures: the list offers no action on a row except opening it.

### Only with a keyboard

All five shortcuts and ⌘K. On a phone the same commands are in the palette (magnifier), without their key hints; "New agent in *project*" is also the "+" beside a heading. Sending with a key needs ⌘ or Ctrl on a touch device (T1).

Source: `web/chat.tsx`, `web/agent-list.tsx` (`Row` `title`, `useRowSwipes`), `web/palette.tsx`, `web/chat-rows.tsx` (`Clock`), `web/watch-chips.tsx`, `web/usage.tsx`, `web/diff.tsx`, `web/page.css`.

## 3. Touch targets at 390 px

Measured with `getBoundingClientRect` in the preview and the stress preview at 390×844 with the emulated phone (so the `pointer: coarse` rules apply). "Press area" is the box plus an invisible `::after` that the stylesheet stretches around some controls; it is computed from the pseudo-element's insets, not measured by pressing. Everything at 44×44 px or more is listed at the end.

| Place | Control | Box (px) | Press area (px) | Note |
| --- | --- | --- | --- | --- |
| Approval card above the list | the agent's name (a link in the sentence) | 133×21 | — | |
| | "Show all of it" | 123×36 | — | `.approval .plain` overrides the 44 px of T4 |
| Filters | "Needs you 6" | 89×32 | — | 5 px apart |
| | "Unread 4" | 71×32 | — | |
| | "Working 1" | 76×32 | — | |
| Group heading | the heading ("weather-app ⌄") | 350×40 | — | 36 px with a mouse |
| | "+" beside it | 32×32 | — | 8 px from the right edge |
| Under a row | "*N* agents · …" | 390×40 | — | |
| | "↑ Yes", "↑ No" | 69×36, 65×36 | 69×44, 65×44 | 8 px apart |
| Resting fold | "1 quiet", "2 done" | 390×36, 280×36 | — | |
| | "Archive done" | 110×36 | — | acts at one press |
| Chat bar | the parent's name (a link) | 155×19 | — | directly above the name |
| | the line under the name | 155×16 | 155×46 | its press area covers the name above it, so pressing the name opens the sheet |
| | Changes ("+25 −15") | 73×30 | 73×44 | |
| Conversation | "Worked for 6 minutes ›" | 358×32 | — | |
| | copy, quote, link under an answer | 24×24 each | 28×44 | three in a row, 4 px apart |
| | "Copy" on a code block | 24×24 | — | |
| | a link in an answer | 21 tall | — | |
| Chips | a portal's or schedule's label | 20 tall | 36 tall | |
| | "Watching weather-app#41" (a link) | 165×18 | — | opens GitHub in a new tab |
| | × of any chip | 24×24 | 44×40 | the area reaches 10 px over the label and 10 px outside the chip; chips sit 8 px apart, so two neighbours' areas can overlap (inference from the insets) |
| Dock | "Scroll to the end" | 36×36 | 44×44 | |
| | next-step pills ("Ship", "↑ Review", replies) | 36 tall; "Ship" 58 wide | 44 tall | |
| | attach, Send, Stop | 36×36 | 44×44 | |
| Bottom sheet | the model pill | 168×36 | 168×44 | |
| | thinking levels "off", "low", "med", "high" | 35×32, 40×32, 48×32, 47×32 | — | side by side with no gap; a press changes the model's thinking at once |
| New agent | project, model, thinking pills | 109×40, 154×40, 66×40 | 48 tall | |
| Portal bar | "Copy address" | 24×24 | — | between two 44×44 px buttons |
| Changes | a line of a diff (the whole line opens a comment field) | 390×19.5 | — | the number at its left is 40×19.5 |
| Usage | "Cost", "Tokens", "7d", "14d", "30d", "90d" | 34 to 66 wide, 28 tall | — | |
| | a day's column at "90d" | 4×140 | — | 90 buttons in 358 px ([picture](../pictures/phone-and-desktop/390-usage-90-days-columns-4px-wide.png)); 51 px wide at "7d" |
| | a project (a text button), an agent (a link) in the tables | 23 tall, 21 tall | — | |
| Settings | radio buttons | 20×20 | — | each inside a 44 px label |

At 44×44 px or more: every icon in the list's bar and the chat's bar (back, search, bell, Usage, Settings, Archive, More); the round "+" (56×56); a row (390×55.5, or 48 without a status line); "Approve" and "Refuse" (91×44, 81×44); the sheet's card, doors (175×48) and actions (382×46); results in the palette (45 tall); a file's heading in Changes (390×44); options in pickers (44 tall); "Back to the chat", "Reload", "Open in a new tab", "Keyboard".

For comparison, with a mouse at 1440: "Approve" and "Refuse" are 32 px tall, a group heading 36, the "*N* agents" line 32, the model pill 26 (press area 34), dropdown options 32.

Source: measured; `web/page.css` (`.icon`, `.stat::after`, `.under::after`, `.step::after`, `.field > button::after`, `.to-end::after`, `.filters button`, `.group .add`, `.resting button`, the four `pointer: coarse` blocks).

## 4. Clipped, cut or overlapping at 390 px

| What | What happens | Seen | Picture |
| --- | --- | --- | --- |
| The round "+" over the list | It covers a 56×56 px square 16 px from the right and bottom edges. Whatever row is under it loses its time ("2m" reads "m") and the end of its status line. Only the very end of the list can be scrolled clear of it | touch 390, preview | [long branch…](../pictures/phone-and-desktop/390-long-branch-hides-the-question-child-row-cut-plus-over-time.png) |
| The round "+" over "Archive done" | When a resting fold is at that height the "+" covers the middle of "Archive done"; a press there starts a new agent | touch 390, preview | [picture](../pictures/phone-and-desktop/390-round-plus-over-archive-done.png) |
| The round "+" over "Archive" of a swiped row | A row swiped open at that height shows "Pin" and, where "Archive" should be, the "+": it spans 318 to 374 px across, "Archive" 306 to 390, both in the same blue, so the word is hidden and the press starts a new agent | touch 390, preview, dispatched touch | [picture](../pictures/phone-and-desktop/390-round-plus-over-archive-of-a-swiped-row.png) |
| A long name in a row | One line, cut with "…": "Rewrite the onboarding emails for …" (259 px of 741). The calendar and eye signs and the time take 69 px first | touch 390, stress preview | [long branch…](../pictures/phone-and-desktop/390-long-branch-hides-the-question-child-row-cut-plus-over-time.png) |
| A long status line | One line, cut with "…". The landing label comes first, so a long branch name takes the whole line: "On onboarding-emails-australia-new-zealand-marc…" and the question after it ("Asks whether to send…") is not visible at all. On touch nothing shows the rest. The same row at 1440 shows less ("On onboarding-emails-australia-ne…") | touch 390 and 1440, stress preview | same; [1440](../pictures/phone-and-desktop/1440-list-300px-long-name-and-branch-hide-the-status-line.png) |
| A child's row in an opened fold | Name and status line share one line: the name gets up to 60 %, the line what is left: "Check every link in the onbo… Checked … 6m" (71 px for the line) | touch 390, stress preview | same |
| The name in the chat's bar | One line in 155 to 163 px when the agent has changes and can be archived (back 44, Changes 73, Archive 44, More 44): "Rewrite the onboarding …" | touch 390, stress preview | [picture](../pictures/phone-and-desktop/390-long-approval-chips-and-cut-reply.png) |
| The line under the name | Cut to "477.3K/1M · $12.23 · O…" whenever the Changes button is in the bar: the model and level are lost (also raw/header.md H-13) | touch 390, preview | [picture](../pictures/phone-and-desktop/390-next-steps-ship-review-off-screen-and-title-line-cut.png) |
| The bar with a parent's name | Three cut lines in 155 px: "Rewrite the onboarding …", "Check every link in…", "84K/1M · $1.27 · Opus …"; the bar grows to 64 px | touch 390, stress preview | [picture](../pictures/phone-and-desktop/390-title-bar-with-parent-three-cut-lines.png) |
| The bar while Archive is armed | The "Archive" pill is 107 px; the name's space drops to 92 px and the line under it reads "84K/1M · $1.…" | touch 390, preview | [picture](../pictures/phone-and-desktop/390-archive-armed-squeezes-title.png) |
| The name in the bottom sheet | Also one cut line (358 px of 826), so a long name cannot be read in full anywhere on a phone except in the Rename field | touch 390, stress preview | — |
| Next steps with three replies | 673 px of content in 390: "Merge PR #12", "Show me the skipped tests", then "Ho" fading out. "Hold, not yet", the rule, "Ship" and "Review" are off screen (from 360, 489 and 555 px). Nothing but the fade says there is more | touch 390, preview | [picture](../pictures/phone-and-desktop/390-next-steps-ship-review-off-screen-and-title-line-cut.png) |
| A long reply | A pill is at most 78 % of the window or 420 px: 304 px at 390. A 60-character reply, the longest the judge may write, reads "Send all three drafts to marketing now …". At 1440 it is cut too ("…and copy legal on…", 420 px) and three of them take three lines | touch 390 and 1440, stress preview | [390](../pictures/phone-and-desktop/390-long-approval-chips-and-cut-reply.png), [1440](../pictures/phone-and-desktop/1440-list-300px-long-name-and-branch-hide-the-status-line.png) |
| "Press again to ship" | The pill grows from 58 to 174 px to the right and pushes "Review" to 353 to 446 px, partly off screen | touch 390, preview | — |
| Approval cards above the list | Two cards put the filters at 535 px of 844 and the first row at about 620. A long tool name breaks in the middle of a word ("…very_long_t / ool_name…"); the agent's name wraps to three lines | touch 390, stress preview | [picture](../pictures/phone-and-desktop/390-touch-two-approval-cards-fill-the-list-gist-indented.png) |
| Long approval arguments in the chat | The arguments scroll inside the card, which is at most half the window tall, inside the conversation, which scrolls too. The cut falls mid-line (`"tracking": {` is sliced) and nothing shows that the box scrolls. A long address wraps at any character. A list of addresses shows as JSON (`["venue@example.com"]`) here and as plain text in the collapsed card | touch 390, stress preview | [picture](../pictures/phone-and-desktop/390-long-approval-chips-and-cut-reply.png) |
| A wide table in an answer | Scrolls sideways in its own box with a fade at the right; four of nine columns show | touch 390, stress preview | [picture](../pictures/phone-and-desktop/390-wide-table-code-and-long-links-in-an-answer.png) |
| A long line of code in an answer | The block scrolls sideways; its "Copy" button stays over the right end of the first line | touch 390, both previews | same |
| A long address or long inline code in an answer or a message | Wraps at any character; nothing overflows | touch 390, stress preview | same |
| Chips | Wrap; a long portal title is cut inside its chip ("Onboarding email preview for Australia and N…"). Six chips take five lines, 330 px | touch 390, stress preview | [picture](../pictures/phone-and-desktop/390-long-approval-chips-and-cut-reply.png) |
| "Scroll to the end" | A 36 px round button 12 px from the right, 48 px above the dock, over the text | touch 390, stress preview | [picture](../pictures/phone-and-desktop/390-wide-table-code-and-long-links-in-an-answer.png) |
| The group under a dragged "+" | Its grey ground is the same grey as the "Yes" and "No" pills, which lose their shape; rows keep their own ground, so the highlight shows only between them | touch 390, preview | [picture](../pictures/phone-and-desktop/390-dragging-plus-drop-highlight-hides-yes-no-pills.png) |
| Usage at "90d" | 90 columns of 4 px | touch 390, preview | [picture](../pictures/phone-and-desktop/390-usage-90-days-columns-4px-wide.png) |
| Usage tables | The "cached" column is dropped under 480 px; an agent's long name wraps to two lines; nothing overflows | touch 390, preview | — |
| Settings | Nothing overflows the window | touch 390, preview | — |

Wide has its own: at 1200 px and over with Changes beside the chat, the ⋯ menu opens at the right edge of the window, 346 px from its button and over Changes ([picture](../pictures/phone-and-desktop/1440-more-menu-opens-over-changes-far-from-its-button.png); also raw/header.md H-22).

Source: seen as marked; `web/page.css` (`.new`, `.name, .line`, `.list ul ul a`, `.title`, `.under`, `.steps`, `.step`, `.approval dl`, `.gist-of`, `.menu`), `web/agent-list.tsx` (`Row`), `web/approvals.tsx` (`words`, `gistOf`).

## 5. The on-screen keyboard

**Which key sends.** With a finger as the main pointer, Enter is a new line and only ⌘Enter (or Ctrl+Enter off Apple machines) or the Send button sends; with a mouse, Enter sends (T1). The test is the pointer, not whether a keyboard is attached: a tablet with a keyboard case gets the phone's rule, and a touch laptop whose main pointer is the trackpad gets the desktop's. Nothing on screen says which rule is in force; the placeholder is "Message this agent" on both. The choice is read when the box is drawn, so attaching a mouse to a tablet changes it at the next redraw of the box.

**Keeping the keyboard up for "New agent" (`holdKeyboard`).** On a touch device, any move to `/new` (the round "+", a "+" beside a heading, a "+" dropped on a project, "New agent" in the palette, a shortcut) first puts the focus in an invisible 1 px field at the top left of the page, so that the phone opens its keyboard during the press. When the new-agent screen has drawn, its message box takes the focus and the stand-in removes itself; if nothing takes the focus it gives up after 2 seconds. Seen (touch 390, offline): the stand-in was added at the press, "Describe a task" had the focus 85 ms later, the stand-in was gone at 128 ms. Whether a real phone's keyboard stays up through that hand-over could not be seen here.

Nothing else is held: opening a chat does not focus its box, so the keyboard does not open until the owner presses the box. Pressing a suggested reply that is not "Yes" or "No", or "Quote answer", puts the text in the box and focuses it within the press, which is the case a phone allows. After a new agent starts, the new-agent box is replaced by the chat's and the focus is gone (read).

**Following the keyboard (`followKeyboard`, `--page-height`).** The page is as tall as the visual viewport: on every resize or scroll of the visual viewport the page sets `--page-height` to its height times its zoom, and `main` and the palette use that instead of `100dvh`; when the zoom is 1 it also scrolls the window back to the top. The reason given: "iOS lays the page out under its keyboard; only the visual viewport knows what is left." The page also asks, in `index.html`, for `interactive-widget=resizes-content`, which makes Chrome on Android shrink the layout itself. `--page-height` is set on every device, a desktop included (seen: `--page-height: 900px` at 1440×900).

Simulated by shrinking the window to 390×500 with the cursor in the message box (preview):

- The page became 500 px tall; the bar stayed at the top; the dock moved up with the bottom edge; the conversation kept its end in view (350 px of it showed).
- With a 14-line draft the box stopped growing at about 218 px (eight lines in view, the rest scrolling inside it); the conversation kept 230 px; the next steps were hidden, as they are whenever the box has text ([picture](../pictures/phone-and-desktop/390x500-keyboard-simulated-long-draft.png)). At full height the same draft shows 12 lines.
- The bottom sheet, opened then, was 476 px tall from 24 px down and scrolled inside; its last action ("Archive") was below the fold. Opening it took the focus from the message box, which on a phone closes the keyboard.
- The palette was 484 px tall from 8 px down.

Not simulated: the iOS case the code is written for (the visual viewport shrinking while the layout does not), pinch zoom, the keyboard's own animation, the bar a phone's keyboard adds above itself, and the native Rename, share and move dialogs under a real keyboard (they are centred in the layout, not in what the keyboard leaves; read).

**Fields that would make a phone zoom.** Inputs in Settings and the line-comment field are set to 16 px with the comment "A smaller text makes a phone zoom in on the field."

Source: `web/message-box.tsx`, `web/keyboard.ts`, `web/hooks.ts` (`go`), `web/main.tsx` (`followKeyboard`), `index.html`, `web/page.css` (`main`, `.palette`, `.sheet`, `.keyboard-hold`, `.fields input`, `.comment textarea`).

## 6. The installed page

All of this is read from the files; no phone was available to install the page on.

- **What installing gives.** `web/public/manifest.webmanifest`: name "Cloud agents", short name "Agents", `start_url` "/", `display` "standalone", `background_color` and `theme_color` "#fcfcfc", one icon (`/icon.png`, 512×512, no maskable variant). `index.html` adds `mobile-web-app-capable`, `apple-mobile-web-app-title` "Agents", the same icon as the Apple touch icon, and two `theme-color`s (light "#fcfcfc", dark "#181818"). The manifest has only the light colours, so the splash is light in dark mode (inference).
- **Display mode.** The stylesheet and the scripts never ask whether the page is installed. An installed page has no browser bar, so no address, no reload button and no back button of the browser's; the page's own back buttons and the swipe back are the only way back, and there is no way to reload by hand: the page does not scroll as a whole (`html, body { overflow: hidden }`, `.scroll { overscroll-behavior: contain }`), so there is no pull to refresh either (inference).
- **Safe areas.** `viewport-fit=cover` lets the page draw under notches and the home indicator, and it pads for them: the top of every bar (`.bar`, plus 48 or 52 px), the left and right of the whole page (`main`), the bottom of the message box (`max(8px, inset)`), the round "+" (16 px plus inset), the list's end (88 px plus inset), the bottom sheet (top limit and bottom padding), the Desktop screen, the "read only" line, the palette's top and the ⋯ menu's top. Seen with Chrome's emulated insets (top 47, bottom 34): bar 99 px tall, message box padded 34 px, round "+" from 738 to 794 of 844. Not padded at the bottom: Changes (24 px of padding, the list of files runs to the edge), a portal (the app's frame runs to 844), Usage and Settings (20 px; the last line of Settings ended at 824, inside the 34 px zone), and the palette.
- **What a notification press opens.** The page's service worker (`web/public/notifications.js`) shows what the Worker pushes: the agent's name as the title, the words as the body, the icon, and a tag that is the agent's id, so a newer notification about the same agent replaces the older one. A device whose sign-in has run out gets "Agents": "An agent has something for you. Sign in to see it.", which opens `/`. On a press the notification closes; if any window of the page exists, the first one the browser lists is focused and told to open `/a/<id>`, and it does so as a move inside the page (a history entry is added; on narrow it slides in). If none exists, a new window opens at that address. The address is only ever `/` or `/a/<id>`, never a message or a filter.
- **What closing the installed page loses.** The list as last read and a message on its way are kept per tab (`sessionStorage`); up to 30 chats are kept in the page's memory. An installed page that is put away and thrown out by the phone starts again at `/`: the list says "Loading…" until it is read, no chat opens at once, the agent that was open is not reopened, and the filter, scroll positions and an open sheet are gone. Drafts survive: they are saved to the Worker after 0.7 s and again when the page is hidden or put away (`web/device.ts` `tidyDevice`). A message that was "Sending…" when the page was thrown out is not kept anywhere on that path. Which groups and folds are open and the last model and project chosen are kept on the device and survive.

Source: `web/public/manifest.webmanifest`, `web/public/notifications.js`, `index.html`, `web/notifications.tsx` (`useNotificationPresses`), `src/control.ts` (`#push`, `SIGNED_OUT_PUSH`), `web/kept.ts`, `web/device.ts`, `web/page.css` (every `env(safe-area-inset-*)`).

## 7. Crossing 860 px in the middle of something

A phone turned on its side stays narrow (844 px). A tablet turned, a window dragged, or a split view can cross. Seen by resizing between 390×844 and 1440×900 in the previews and the offline Worker unless marked read.

| What was happening | Narrow to wide | Wide to narrow |
| --- | --- | --- |
| At `/` | "New agent" appears on the right beside the list. The cursor is not put in its box, though it is when the page is loaded wide at `/` | "New agent" vanishes; the list fills the window. A task being typed is out of sight (it is kept as the draft and is there again behind "+") |
| A chat open | The list appears on the left with this agent's row marked. The back button, the line under the name and "Next *name* ›" go; "Desktop", the pickers and the figures appear. Next steps re-wrap | The reverse. The list is gone; the back button counts agents with news |
| A draft typed | Kept, cursor and all: 16 lines stayed in the box both ways | Kept |
| The bottom sheet open | It vanishes with its dimming; no menu opens in its place | It opens again by itself: the page remembers "More was pressed" through the wide spell. Seen: sheet open at 390, widened to 1440 (gone), narrowed to 390 (open again, no press) |
| The ⋯ menu open | — | The menu's popover is removed with its button (read) |
| Changes, Desktop or a portal open | Under 1200 px the list appears and the chat stays hidden; from 1200 px the chat appears beside it | It replaces the chat; "Back to the chat" goes back in history if this page opened it, else replaces the address with the chat's |
| A row swiped open | It stays open in the 300 px list, with "Pin" and "Archive" showing, until the next press anywhere ([picture](../pictures/phone-and-desktop/1440-row-left-swiped-open-after-widening.png)) | It stays open |
| A swipe back half made (finger down, the list peeking) | The chat snaps back to its place and the peek ends; the draft stays. Seen with a dispatched touch held at 270 px | — |
| "+" being dragged | The round "+" disappears (it is narrow-only) but the drag goes on: the group stays outlined, the cursor shows "grabbing" everywhere, and letting go anywhere, over the chat too, opens "New agent" in that project. Seen with dispatched pointer events | The same, with the bar's "+" |
| A slide in progress (220 ms) | Not seen; the slide could not be timed against a resize. Read: the slide's rules live inside the narrow media query, so the rest of it would run as the browser's plain cross-fade | Not seen |
| An agent opened on wide after another (history replaced), then narrowed | — | The back button returns to the list in one step |
| Ship armed, Archive armed, a dialog open, a picker open | Stay as they are (read: none depends on the width) | Stay |
| The keyboard-height variable | Recomputed on every resize | Recomputed |

Crossing 1200 px with Changes open moves the chat in or out beside it and nothing else. Crossing 480 px adds or drops Usage's cached column.

```mermaid
stateDiagram-v2
    [*] --> narrow : width under 860
    [*] --> middle : 860 to 1199
    [*] --> broad : 1200 and over
    state narrow {
        [*] --> list_only : at /
        list_only --> one_inner_screen : open anything (slides in)
        one_inner_screen --> list_only : back button, swipe back, browser back
        one_inner_screen --> one_inner_screen : Changes, Desktop, portal replace the chat
        one_inner_screen --> sheet : More, or the line under the name
        sheet --> one_inner_screen : a press outside, Escape, an action
    }
    state middle {
        [*] --> list_and_right
        list_and_right --> list_and_right : Changes, Desktop, portal replace the chat
    }
    state broad {
        [*] --> list_and_chat
        list_and_chat --> list_chat_and_beside : Changes, Desktop, portal
        list_chat_and_beside --> list_and_chat : "Back to the chat", the Changes button
    }
    narrow --> middle : widen (sheet hidden but remembered, swiped row stays, drag goes on)
    middle --> narrow : narrow (sheet reopens if remembered)
    middle --> broad : widen past 1200
    broad --> middle : narrow past 1200 (chat hidden if something is beside it)
```

Source: seen as described; `web/chat.tsx` (`showMore`, `narrow && <Drawer.Root>`), `web/agent-list.tsx` (`swiped`), `web/swipe-back.ts` (the effect's clean-up), `web/drag-new.ts` (`finish`, listeners on `window`), `web/hooks.ts` (`tell`, `back`), `web/new-agent.tsx` (`focused`), `web/message-box.tsx`.

## The simple case

On a phone the owner sees the list: "Agents", four icons, any approval cards, the filters, the groups, a round "+". They press a row; the chat slides in from the right with a back arrow carrying a count of other agents with news, the name, a grey line of figures, and the conversation ending at the dock. They read, press a reply or type and press Send, and swipe from left to right to return to the list.

On a desktop the same list is a 300 px column that never leaves. Pressing a row shows the chat beside it; the model, thinking level and figures are under the message box; Enter sends; the list updates beside the chat while the agent works.

## The interaction, event by event

The "turn" here is one visit to an agent, since the layout does not change what a run is.

### Starting

Narrow: a press on a row adds a history entry and slides the chat in; the list stops being drawn on screen but stays in the page and keeps refreshing every 5 seconds. The four most recent unread chats were fetched ahead, so they open at once on both layouts. Wide: a press on a row replaces the entry of the agent that was open. On neither does the message box take the focus.

For a new agent: narrow, a press on the round "+" (the keyboard is held, T2) slides in "New agent" with the cursor in the box; wide, "New agent" is already what `/` shows.

### Ending at once

Narrow: the back button, a swipe back, or the browser's back return to the list with nothing sent; a draft is kept. A swipe that is released before 35 % of the width, or cancelled by the phone, settles back in 180 ms. Wide: there is nothing to leave; the owner presses another row.

### Becoming a run

The same press on both: Send, a reply, "Ship" twice, "Review", "Yes" or "No" under a row. With a finger Enter does not send (T1). On narrow the next steps may hide "Ship" and "Review" off the right edge (section 4).

### While the agent works

Narrow: the owner sees either the chat or the list, never both. In the chat, "Working…" and the steps; in the list, the row's pulsing dot and line. The back button's count changes as other agents get news. Wide: both at once. Stop, steering, the chips and the approval card are the same. Changes, Desktop and a portal take the chat's place under 1200 px, so the owner cannot watch the conversation and the desktop together on a phone or on a small laptop window.

### When it ends

Narrow: if the owner is in the chat, the turn folds and the next steps appear; when this agent asks nothing and another has news, "Next *name* ›" is at the right of the next steps. If the owner is in the list, the row changes at the next read. After archiving from the chat the owner is in the list. Wide: the same without "Next"; after archiving from the chat, or "Mark as unread", the right side shows "New agent" (W3).

```mermaid
stateDiagram-v2
    [*] --> resting
    resting --> undecided : one finger down on the shown screen, 24 px or more from each edge, not on the message box, the desktop, a field, a role=dialog, a sideways scroller, and with no text selected
    undecided --> resting : under 10 px, or not 1.5 times more sideways than vertical, or leftwards
    undecided --> peeking : rightwards (the list, or the chat, shows under the screen)
    peeking --> peeking : the finger moves
    peeking --> settling_back : released short and slow, a second finger, or the touch is cancelled
    peeking --> leaving : released past 35 % of the width, or flicked 40 px or more
    settling_back --> resting : 180 ms
    leaving --> [*] : 180 ms, then back in history (or the address is replaced), without a slide
    peeking --> resting : the window becomes wide
```

Source: `web/hooks.ts`, `web/swipe-back.ts`, `web/swipe.ts`, `web/agent-list.tsx`, `web/chat.tsx`, `web/next-steps.tsx`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Sections 1 to 6. The four cases the code does not name: narrow with a mouse (phone layout, no gestures, Enter sends, shortcuts work, hover titles work); wide with touch (row swipes, no swipe back, Enter is a new line, "+" beside headings always visible, own messages' link and time hidden until pressed); 860 to 1199 px (wide list, but Changes, Desktop and a portal replace the chat); installed (the same page without a browser bar) | Section 7. The pointer and hover conditions are live in the stylesheet; the Enter rule follows at the box's next redraw; the swipe-back handlers are attached and removed as the width crosses 860 px |
| The agent's state | Working: no difference by layout except that the list's dot and the chat's "Working…" are not visible together on narrow. At rest: the next steps scroll (narrow) or wrap (wide); "Next *name* ›" on narrow only when the agent does not need the owner. Needs you with an approval: the card is 44 px-buttoned on touch; above the list it can take most of a phone's first screen. Stopped: no difference. Archived: on narrow "Restore" is the last action in the sheet and the label of the row's swipe button; on wide it is in the menu only | When a run ends while the owner is on the narrow list, nothing but the row tells them; on wide the open chat also changes beside it |
| Whose agent | Own: everything above. Shared to read: the sheet says "*Name*’s agent, shared with the workspace to read." and has only the figures card (once live) and the "Changes" door; on wide the ⋯ menu has the single item "Tokens and cost" and nothing says whose it is; the row cannot be acted on by swiping, yet a left swipe still slides it 84 px over an empty blue block ([picture](../pictures/phone-and-desktop/390-shared-row-swiped-left-opens-onto-nothing.png)). Shared to prompt: the same, with the message box | No effect |
| Kind of agent | A child: on narrow the parent's name is a link above the name in a 155 px column (section 4); in the list its row is one line. On a runner: no "Desktop" button (wide) and no "Desktop" door (narrow). In a project: the "+" beside the heading is always visible on touch, on hover otherwise | No effect |
| Keys held | Enter: sends with a mouse, new line with a finger (T1). Shift+Enter: new line on both. ⌘/Ctrl+Enter: sends on both (and with a finger is the only key that does); in a line comment it is the only key that adds. Escape: closes the sheet, the menu, the palette, a picker, a dialog; drops a dragged "+" | A held shortcut repeats only for "Next" and "Previous agent in the list" |

## Cancel and interrupt

What each interrupt does differently by layout. "Before it becomes a run" is while the owner is composing or about to press; "while the agent works" is after.

| Event | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | No difference: the Stop button replaces Send in the same 36 px spot (press area 44) on both. "Stop it and its agents" is not offered at rest on either. | The Stop button is the same. "Stop it and its agents" is in red among the sheet's actions on narrow and an unmarked item of the menu on wide. With a finger there is no key to stop. |
| Sending another message meanwhile | With a finger, Enter adds a line where a mouse user's Enter would send; a long draft hides the next steps on both and on a phone leaves little of the conversation (230 px at a 500 px viewport). | The same on both: the message steers. Seen (touch 390, offline): "Sending to the running agent" under the bubble; Send held its place 0.7 s before turning into Stop. |
| Going elsewhere in the page | Narrow: back, swipe back or the browser's back leave the chat; the draft is kept; a swipe back cannot start on the message box, so a finger resting in a long draft does not leave. A swipe back that starts on the dimmed area around an open Rename, share or move dialog does leave, and takes the dialog with it ([picture](../pictures/phone-and-desktop/390-swipe-back-under-open-rename-dialog.png)). Wide: pressing another row replaces the chat; the draft is kept; the palette and shortcuts are the only other ways out. | Narrow: the owner cannot watch the chat and the list together; leaving the chat stops its live link and the row is then read every 5 s. Wide: the chat stays live beside the list. |
| The agent finishes, asks or fails while the owner is in the middle of this | Not applicable at rest. | Narrow, in the chat: the turn folds and the next steps appear, possibly with "Ship" and "Review" off screen. Narrow, in the list: only the row changes; rows reorder under the finger at a read on both layouts. Wide: both happen side by side. If the owner has text in the box the next steps stay hidden on both. |
| An approval or another agent's question arrives | Narrow, in a chat: the back button's count rises by one and nothing else shows; the card for another agent is in the list, out of sight. Narrow, in the list: the card appears above the filters and pushes every row down by its height (about 200 px for a short one: 187 px and its margins, measured with touch) under the finger. Wide: the card appears at the top of the list column beside the chat and pushes the rows down there. | The same. For the open agent's own approval the card is in the conversation on both. |
| The agent is woken by something else | No difference. The chips that would show a watch or schedule are at the end of the conversation on both. | No difference. |
| Reload | Narrow: the page comes back at the same address showing that one screen; the back button then replaces the address with the list instead of going back (the page was opened here). Wide: the same address, list beside it. The bottom sheet, an open row, the filter and an armed button are gone on both. A draft is kept. | The same; the chat shows from the Worker again. |
| The page is hidden or closed and shown again | A phone locks or the installed page is put away: drafts are saved to the Worker at that moment; on return the list is read at once. If the phone threw the installed page out, it starts at `/`, the list (section 6). A desktop tab in the background: the same reads on return; nothing is thrown out. | The run goes on. On return a narrow chat reopens its link if it heard nothing for 5 s. A notification press opens the agent in the first window the browser lists. |
| The network is lost | No difference in behaviour. The list's notice ("Can't reach the server.") is above the rows: on narrow it is out of sight while a chat is open, so a phone user in a chat sees no sign at all until they press something; on wide it is visible beside the chat. | The same; a chat that is cut off shows nothing on either. |
| The sign-in runs out | The page reloads itself unless the cursor is in a field. On a phone the keyboard being open means the cursor is in a field, so it waits. An installed page has no browser bar in which to see or redo the sign-in; the sign-in happens inside the installed page's own window (inference). A device with the bell on is then told only "An agent has something for you. Sign in to see it." | The same. |
| The same agent is open on a second device or tab, or another member prompts it | A draft typed on the phone appears in the desktop's box when that box is opened untouched, and the reverse. Seen-state is shared: reading on one clears the dot on the other at its next list read. What is per device and so differs between a phone and a desktop: open groups and folds, the last model and project, notifications on or off. | Both show the run; the wide one shows it in list and chat at once. |
| The target changes underneath | Archived elsewhere: on narrow the open chat stays as it is and the back button leads to a list without the row; on wide the row leaves the list beside the open chat. Renamed: the bar's name changes on both; the sheet's name too. Moved: the row changes group. Stopped by its parent, sandbox replaced: no difference. | The same. |
| The window changes | Section 7: a draft is kept; the sheet hides and comes back; a swiped row stays open; a dragged "+" goes on dragging. The keyboard opening shrinks the page to what is left (section 5). A cancelled touch ends a swipe back or a row swipe as if released at the start, and ends a drag of "+" without starting anything. | The same; a run is not affected by the window. |

## Interactions with other systems

**Access and sharing.** A member sees the same two layouts with less in them. On narrow the sheet states whose agent it is and how it is shared; on wide nothing in the chat does, apart from the placeholder "Message *Name*’s agent" or the read-only line. A shared row gives no swipe actions.

**What is kept, and where.** Nothing about the layout is kept. Per device: open groups and folds, last model, project and repository. Per tab or installed page: the list and a message on its way. In memory: the sheet being open, the swiped row, the filter, up to 30 chats. On the Worker: drafts, seen, pinned.

**Parents and children.** On narrow a child's chat shows its parent's name above its own, both cut to about 155 px; the "*N* agents" fold is 40 px tall on touch and 32 px with a mouse; a child's row is one line on both.

**Archived agents.** The swipe button reads "Restore" and the sheet's last action is "Restore". Archiving from the chat leaves a narrow owner in the list and a wide owner on "New agent".

**Offline and reconnection.** Neither layout has a connection indicator. The only notice is in the list, which a narrow owner in a chat cannot see.

**Other devices and members.** See the interrupt table. A phone and a desktop open at once disagree only about what is per device or per tab.

**Notifications and unread.** The bell is in the list's bar on both. On an iPhone or iPad the page must be installed first and the bell says so. A notification opens `/a/<id>`; on narrow that is the chat alone, and back leads wherever the page was before. Marking read or unread without opening is a swipe, so touch-only (section 2). The back button's "*N* with news" exists only on narrow.

**Slack, the command line and Pi.** Not affected by the page's layout. The row and group model is shared with Pi (`clients/pi-roam/agent-groups.ts`); the swipes, the sheet and the breakpoints are the page's alone.

**Phone and desktop.** This document.

**Keyboard and assistive technology.** The back button's accessible name carries the count ("All agents, 6 with news"). The line under the name is a button named "About this agent: …". The sheet is a dialog with the agent's name as its title; the wide menu is a native popover with no name. Controls hidden by `only-narrow`, `only-wide`, `only-keys` and `only-touch` are `display: none`, so they are out of the accessibility tree too. The "+" beside a heading is invisible with a mouse until hovered but always reachable by Tab, when it shows. Swipes have no keyboard or screen-reader equivalent for "Read"; the others have menu items. The new-agent screen is in the page, hidden, whenever a narrow owner is at `/`.

## Edge cases

- **Between 860 and 1199 px** the page is "wide" by its own test, so there is no back button on the chat, no sheet, and the figures are under the box; but Changes, Desktop and a portal hide the chat as on a phone. A line comment made there goes to a box that is not on screen.
- **"Back to the chat" at 1200 px and over** is shown while the chat is in view; it closes the column.
- **A swipe back does not start** on the message box, on the agent's desktop, in a field, on something that scrolls sideways (a wide table, a long code line, the next steps when they overflow), inside the bottom sheet or the palette, or with text selected. Seen (touch 390, dispatched): from a code block that overflows, nothing; from a table that fits, back; from the next steps of "Rain alerts" (which fit), back; from those of "overnight-devloop" (which overflow), nothing. So the same gesture on the same row of pills goes back or does not, depending on how many there are. In a portal the app's own frame takes the touches, so only the 48 px bar can start a swipe back (inference).
- **A swipe back does start** on the dimmed area around the Rename, share or move dialog, because those are native dialogs inside the chat and the rule excludes only `[role='dialog']`. The chat slides away under the dialog and the dialog is discarded on release. Seen for Rename (touch 390, dispatched).
- **A shared agent's row swiped left** has no buttons and still opens 84 px onto an empty blue block until the next press. Seen (touch 390, dispatched).
- **A row marked read by a swipe can vanish.** "Dark mode for the charts" (unread, its pull request released) was swiped right; it became done and moved into "1 done" at once. Seen (1440, dispatched touch).
- **The round "+" is on top of whatever is under it**, including "Archive done" and a swiped row's "Archive" (section 4).
- **The wide ⋯ menu is placed against the window**, not its button.
- **"Archive" is two presses in the bar and one in the sheet, the menu and behind a swiped row** on both layouts (read; also raw/header.md H-17). On a phone the one-press forms are the ones nearest the thumb.
- **The sheet comes back** after a wide spell (section 7).
- **Reduced motion** removes the slides and nothing else; swipe back still drags the screen.
- **A browser without view transitions** shows no slides; the page is otherwise the same.
- **A notification pressed for the agent already open** adds a second history entry for the same address, so the first press of Back appears to do nothing (read: `go` always pushes).
- **Two classes in the wide figures (`only-wide` on the bar and on "CH 93%") can never apply**, because the figures are drawn only when the page is wide (read).
- **Zooming a desktop browser** changes the width in CSS pixels: a 1440 px window at 175 % is 823 px and becomes narrow (inference from the media query).

## Open questions and verification

Seen, and where:

- Touch 390 (emulated iPhone 14), preview and stress preview: the list, an opened chat, the bottom sheet, the approval card in both places, chips, next steps, the child's bar, Changes, a portal, the Desktop screen (its bar and "Trying again: …"; the preview has no desktop), the palette, Usage, Settings, the model picker (the list had the focus, not "Search models"; options 44 px), "Press again to ship", the armed Archive button; every measurement in section 3.
- Touch 390, offline Worker: "+" with the keyboard stand-in's timings; Enter, Ctrl+Enter and Meta+Enter; starting an agent; steering; Stop returning the steer to the box.
- Dispatched touch and pointer events (not a finger): swipe back (peek, release far, release short, flick, cancel, the 24 px edge, the message box, sideways scrollers, a native dialog); row swipes left and right, on a shared row, cancelled, and at 1440; dragging both "+"s, the drop, Escape, and a drag carried across 860 px.
- 1440 and 1000, mouse: the list beside the chat, the menu, the figures popover, the search field, Ctrl+K, Alt+Enter, Ctrl+Shift+E, "Mark as unread", hover on a group's heading, Changes beside and instead of the chat, a line comment at 1000, the menu's position with Changes beside.
- Crossing 860 px: every row of section 7 not marked read.
- Emulated safe-area insets (Chrome's `Emulation.setSafeAreaInsetsOverride`, top 47, bottom 34): the bars, the message box, the round "+", the sheet, Changes, a portal, Settings.

Only read: everything in section 6 except the insets; a real on-screen keyboard and the iOS visual viewport; whether `holdKeyboard` keeps a real keyboard up; a slide interrupted by a resize; the press within 400 ms of closing a swiped row; the notification press; what an installed page shows after the phone threw it out; the ⋯ popover on narrowing.

No test states any of this. `test/phone.test.ts` covers five helpers (the order of agents with news, a message's arrival, the figures line, the 30 kept chats, the "*N* agents" words); `test/offline.e2e.test.ts` takes one picture of the chat and one of Settings at 390×844 with a mouse; `test/web.test.ts` is about sign-in and routes. Swipes, the drag, the keyboard stand-in, the Enter rule, the three breakpoints and the crossing have no test.

`main` moved during this work: at `b918d4b`, `web/model-picker.tsx` no longer shows the row of thinking levels when a model has a "persistent" level, `web/page.css` has a further `pointer: coarse` block, and `web/watch-chips.tsx` is largely rewritten. This document describes `503c472`.

What looks wrong (each is in [raw/phone-and-desktop.md](../raw/phone-and-desktop.md) with steps):

- The round "+" covers the times of rows, "Archive done" and a swiped row's "Archive", and takes their presses.
- On a phone "Ship" and "Review" are off the right edge whenever there are three replies, with only a fade to say so.
- A swipe back under an open Rename, share or move dialog leaves the chat and discards the dialog.
- "Mark as unread" and archiving from the chat leave a wide owner on "New agent" with the cursor in the task box.
- A long branch name pushes the question out of the row's line on both layouts; the full line is a hover title only.
- Without touch there is no way to mark an agent read without opening it, or to pin or archive from the list; with a mouse in a narrow window the list has no row actions at all.
- On wide there is no button to Changes when nothing has changed; on narrow there always is.
- The Enter rule follows the pointer, not the keyboard, and nothing on screen says which is in force.
- Between 860 and 1199 px the page is wide but Changes, Desktop and a portal replace the chat.
- The bottom sheet reopens by itself; a swiped row and a dragged "+" survive a change of layout.
- A shared row swipes open onto nothing.
- On a phone a long name cannot be read in full anywhere, and the line under the name loses the model whenever the agent has changes.
- A 60-character reply does not fit its pill on either layout.
- The touch rule for approval buttons indents the summary of the arguments.
- Press targets under 44 px: the filters (32), the "+" beside a heading (32), the fold lines (36), the icons under an answer (28 wide), the thinking levels (32), "Copy address" (24), Usage's columns at "90d" (4).
- The wide list is 300 px however wide the window, so it shows less of each line than a phone does.
- Two approval cards take the first two thirds of a phone's list.
- The wide ⋯ menu opens at the window's corner, over Changes when that is beside the chat.
- Changes, a portal, Usage and Settings do not pad for the home indicator.
- "Next agent in the list" and "Previous agent in the list" do nothing on either layout (also raw/global.md G-1).
- The installed page has light colours only in its manifest, one icon with no maskable variant, no way to reload by hand, and reopens at the list.

Verified against tmustier/cloud-agents commit `503c472`
