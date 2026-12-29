# Focus, Threads, Scheduled and Archive

## Summary

The page has four places. **Focus** shows one thing at a time that the owner has to look at. **Threads** is [the list](list.md). **Scheduled** has what starts by itself. **Archive** has what was put away. Chats, Usage, Settings and New agent open over the last place and go back to it.

## The simple case

Open the app while Rain alerts asks “Open a pull request for the rain alerts?”. It opens on Focus with that question on a card. Press “Open it” and the card leaves; the cloud hops and the next card comes. After the last one the cloud sleeps over “All clear”, with who works and what is due next.

## The interaction, event by event

### Opening

“/” is Threads. The app moves on to Focus by itself only when it is opened there, or comes back after ten minutes out of sight, and something needs the owner. Unread results alone do not do that. Any press, key or scroll before the list has come keeps the reader where they are.

### The menu

Below 860 px the menu lies under the place on screen. Press the cloud, or swipe right on a place, anywhere but on the row of projects, to push the place aside. In a chat the same swipe goes back to the place it was opened from; another one shows the menu. A chosen place replaces the one before it in the browser’s history. The cloud has an amber dot while Focus has cards. In Focus the cloud is over the card, so the button has two lines instead.

In a browser that can put the page on a home screen or among a computer’s apps, the menu and Settings → Notifications have “Add to home screen” or “Install as an app”: one press in Chrome and its relatives, short steps on an iPhone or iPad, where a page can’t ask for it.

From 860 px there is no menu. Focus, Scheduled and Archive are links above the list, Usage and Settings below it.

### Focus

| Card | When | What can be pressed |
| --- | --- | --- |
| Tool call | An approval waits | Approve, Don’t, or what to change |
| Questions | Explicit questions are open | The same answers as in chat, and Skip |
| Said | Its answer asks something without options | Reply, Got it |
| Failure | A run failed | Try again |
| Missed run | A schedule did not start | Run it now, Pause it |
| Result | Something unread, after all of the above | Got it, Reply, Archive |

Every card has “Open thread” and “Later”. Sliding a card left puts its family off until the next morning at 08:00. An answer, a deferral and an archive can be undone; Undo brings the card back to the front. A card that comes in while another is being read does not replace it. Two helpers of one family that ask give two cards.

### Scheduled

First what repeats, then what comes once:

| Part | What is in it | On the left |
| --- | --- | --- |
| Through the day | Jobs that run more often than daily | How often |
| Every day | Daily jobs, by time of day | The time |
| Some days | Weekly jobs, weekdays, every few days | The time and the days |
| Coming up | Jobs that run once, and families put off with Later | The time, and the day under the first of each |
| When something fails | Worker watches | Nothing |
| Agents’ own checks | What helpers set without a name, once or more often than daily. Folded, unless one went wrong | How often, or when |

A job that repeats keeps its place, whichever is next, and also while it is paused. A row has the job’s name. Without one, a job that repeats has its thread’s name and what its instructions begin with; one that runs once has them the other way round. Only a run that failed or did not happen is told in the row, in amber. Press a row for its instructions, its last and next run, its thread, and Run now, Pause and End.

An agent’s checks on work it is in the middle of are not there: its thread stays under Working in Threads. That covers GitHub watches, one-offs set to within an hour of the last activity, and unnamed jobs more often than hourly that have run for less than a day.

### Archive

Archived families by when they were put away, with a search over names and activity. The button at the end of a row restores it.

```mermaid
stateDiagram-v2
    [*] --> Focus: something needs the owner
    [*] --> Threads: nothing does
    Focus --> Menu: swipe right
    Threads --> Menu: swipe right
    Menu --> Threads: choose
    Menu --> Focus: choose
    Focus --> Chat: open thread
    Chat --> Focus: swipe right
```

Source: `web/places.ts`, `web/menu.tsx`, `web/focus.ts`, `web/focus-view.tsx`, `web/scheduled.ts`, `web/scheduled-view.tsx`, `web/archive-view.tsx`, `web/main.tsx`, `web/places.css`.

## Edge cases

Every live thread is in Threads or Scheduled; `test/sections.test.ts` checks that over the combinations of states, schedules, watches and deferrals. An hourly check on its own work can be both Working and absent from Scheduled. Families shared by others are only in Threads. With reduced motion the clouds, cards and flights stand still.

## Verification

Seen in Chrome at 390 and 1280 px, light and dark, with touch events sent by a script. Not tried on a physical iPhone.
