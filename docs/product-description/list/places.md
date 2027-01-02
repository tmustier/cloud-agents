# Focus, Threads, Scheduled and Archive

## Summary

The page has four places. **Focus** shows one thing at a time that the owner has to look at. **Threads** is [the list](list.md). **Scheduled** has what starts by itself. **Archive** has what was put away. Chats, Models, Cost, Settings and New thread open over the last place and go back to it.

## The simple case

Open the app while Rain alerts asks “Open a pull request for the rain alerts?”. It opens on Focus with that question on a card. Press “Open it” and the card leaves; the cloud hops and the next card comes. After the last one the cloud sleeps over “All clear”, with how many agents work.

## The interaction, event by event

### Opening

`/` is Threads. The app moves to Focus by itself only when it is opened there, or returns after ten minutes out of sight, and something needs the owner. Unread results alone do not trigger that switch. Any pointer press, key press or wheel scroll before the list arrives keeps the reader where they are, except pressing the opening cloud, which can be tapped or squished while the app loads.

### The menu

Below 860 px the menu lies under the place on screen.

- **Tap** the cloud (or the two-line menu button where the cloud sits elsewhere, as in Focus and Scheduled) to toggle the menu.
- **Hold or slide** from the menu button — hold for 260 ms, or slide 8 px with a mouse or 20 px by touch — to open the menu and highlight the destination level with the finger, entering it on release.
- **Swipe right** on a place — anywhere except inputs, the project strip, maps, `+`, flying clouds, the Focus hero, dialogs, or a Focus card that can flip back — to push the place aside. It stays under the finger until the finger lets go, in both directions, and the cloud and its dot go along. Once revealed past 35% of the menu’s width, sliding 18 px more up or down than sideways, or holding still (within 12 px) for 260 ms, also highlights the item level with the finger, which opens on release. Pulling back under 35%, or flicking the menu shut, lets go of the item. Sliding vertically on an already-open menu also picks an item.
- In a chat, swiping right goes back to the place it was opened from; another swipe right shows the menu. Pressing the dimmed edge or Escape closes it.

A chosen place replaces the previous one in the browser’s history. The cloud shows an amber dot while Focus has cards, and naps while no agent works.

A phone has one cloud. As the menu opens it stays where it is and grows while the place on screen moves out from under it, then flies to its spot in the place chosen next: the bar, the middle of a clear Focus, the present time in Scheduled, or behind a Focus card. Pressing it closes the menu. Its amber dot rides on its corner, leaves it for Focus as the place moves out of the way, and becomes the count there; closing sends it back. Off the cloud it stays beside the place that moves, never over what is read there, and a finger that stops half way sees it wait. The menu’s ground begins in the colour of the strip behind the phone’s clock, which iOS keeps as it was when the app opened, and grows darker below it. From Focus, whose button has no dot, the count pops in by itself.

In a browser that can put the page on a home screen or among a computer’s apps, the menu and Settings → Notifications offer “Add to home screen” or “Install as an app”: one press in Chrome and its relatives, short steps on an iPhone or iPad, where a page cannot prompt directly. An iPhone keeps the icon and name from when the app was added; to pick up a new icon, delete the app and add it again. The picture is in the page and in its manifest themselves: iOS 27 asks for an icon at an address without the page’s sign-in, so Cloudflare Access would refuse it and the app would show a letter.

Below the places, Search opens [Search](../global/palette-and-shortcuts.md) over the place on screen.

### The switch at the foot

On a phone, Focus and Threads each have a switch at bottom left: the icons of the two, the one on screen marked. Pressing the other shows it in place of this one, as the menu does. The two cross over in under half a second: the mark slides to the other icon, the cloud flies between its spot in Focus and the bar, and the sky fades over the list, which shows through at once. Nothing is blank in between, and pressing again on the way turns each part back from where it is. “See threads” under “All clear” does the same. Opening the menu or a thread meanwhile ends the crossing at once; with reduced motion there is none. In Threads, Focus has the number of its cards as a badge on its icon, so the switch is the same size in both places. It is there because most trips through the menu were between these two: 193 of 236 picks in four days of Thomas's use, each through the top-left corner and the top two lines of the menu. Scheduled and Archive have no switch; the menu leads back from them. On a phone on its side the switch stands upright at bottom left of Focus, with the pager above it. Narrower than 360 px the pager has its count without the arrows, and a swipe on the card turns it.

From 860 px there is no menu. Focus, Scheduled and Archive are links above the list, and Models, Cost and Settings sit below it.

### Focus

Focus gathers every active family that needs the owner (including pinned ones) first, then unread or returned families from Pinned and Ready:

| Card | When | What it shows | What can be pressed |
| --- | --- | --- | --- |
| Tool call | An approval waits | The owner’s message, the approval card (with inline or full-screen email editing where supported) | Approve / Send / Approve edits, Decline, or what to change |
| Questions | Explicit questions are open | What was sent (when the questions have no visuals of their own), the question cards (choice, visual/paged, secret, sign-in or fill), then under “Latest in the thread” the owner’s message and the answer | Answer, Skip, or fill/connect/save; plus Reply, the thread’s name, Later |
| Said | Its answer asks something without options | The owner’s message, what was sent, the answer | Reply, Got it, Archive, the thread’s name, Later |
| Failure | A run failed | The owner’s message, “Stopped with an error” and the error text | Try again, Reply, the thread’s name, Later |
| Missed run | A schedule did not start | The job name or instructions, when it was due | Run it now, Pause it (repeating) or Skip it (one-shot), Reply, the thread’s name, Later |
| Result | Something unread or back from Later, after all of the above | The owner’s message, what was sent, the answer | Reply, Got it, Archive, the thread’s name, Later |

A card can be judged without opening its thread:

- **The owner’s message** is their last one, however much work came after it, clipped to its first lines until pressed. A helper’s card shows the message from the agent that asked it.
- **What was sent** is every picture, before-and-after, live page, map, desktop view and file of the last run that sent something since then (failed uploads or UI schema lookups do not erase the previous delivery). It is large when it came with the answer or its owner hasn’t seen it yet. What an earlier answer brought and they have seen is a small line with its age (“Shown 8h ago”), so that it isn’t taken for news; a press opens it whole. When nothing since then can be seen, what was shown up to three messages earlier stands above the owner’s message as such a line, so a short follow-up like “Release it” still has the visual it is about. Pressing an item opens it whole, and a live page can be tried there; anything picked in a live page waits behind “Reply with your pick”.
- **A question comes first** on its card: the question, why it is asked, its visual and its options, in that order, so that nothing needed to answer lies under the options. A long picture for which the first screen has no room stands small beside the reason, and a press opens it whole. The owner’s message and the answer follow under “Latest in the thread”, as they can be about something else than a question that was open before.
- **The answer** is the last one to a person: multipart replies to other agents and drafts returned by a second reader are left out.

**Replying.** Every card except an approval has “Reply…” at its foot, with “Got it” beside it where there is one, opening the thread’s own message box with its draft, files, dictation and voice call handoff. Once anything is written in the box (or a newer draft arrives for that thread), the box stays open even if the owner presses elsewhere or navigates away and comes back. Pressing outside controls beside an empty box closes it after 300 ms, and Escape rests it. Where the card has several questions, the answers settled so far go first (an option that was pressed, and what was given to a question the owner went on from), so that the reply doesn’t close them unanswered; the chat’s message box does the same. Sending dismisses the card immediately and advances to the next; if delivery fails, the card and text return with an error toast.

**Dismissals and undo.** Pressing “Got it”, replying, retrying a failure, or acting on a missed run dismisses that card for that specific occasion (keyed by the agent’s last answer and read mark, or its Later return time). If the agent later says something new or is marked unread again, a new card appears. The top row of every card has its thread’s name, which opens the thread, and “Later”, which puts its family off; a result has “Archive” there too. On a phone the line that takes an answer back stands at the foot of the screen, in place of the switch and the pager while it shows. An answer, skip, approval decision, deferral or archive can be undone during its hold window; Undo brings the card back to the front. A new card arriving while another is being read does not replace the current one. When that one’s agent goes on by itself, its result stays on screen; when it says more, asks something, or has only some of its questions answered, its own next card takes the place, not the first in line. Two helpers of one family that each ask produce two cards.

**Going between cards.** Swipe left for the next card and right for the one before (90 px, or a flick with 200 ms carry), or press the pager arrows, `J` or `K`. The pager shows dots up to eight cards, then “N of M”. Swiping past a card settles nothing. From the first card, swiping right opens the menu. Once a card is settled, the first unpassed card comes next, then those that were passed.

**The sky.** Up to three agents at work drift behind the card. Each holds a ball up in either paw and has a third on its head; every ten seconds or so they lower them, juggle a round at their own pace with eyes that follow the balls, send the last one high, catch it on the head and show all three, glad for a moment. When Focus is all clear, each shows its name underneath. They respond to touch and mouse:

- Tapping a cloud that holds its balls makes it juggle at once; one that juggles throws them higher. Further taps within a second speed it up, and on the fifth tap it drops them, looks startled, and gets new ones.
- Dragging picks a cloud up; letting go flings it in front of the card, bouncing off the edges, other clouds and the big cloud before floating back.
- The big cloud watches a thrown cloud and hops when bumped. Tapped, it hops (or ducks behind the card and peeks back out). Pressed and held, it squashes flatter with scrunched eyes; letting go pops it back with a gust that scatters the little clouds.

None of this settles or opens anything, and with reduced motion the clouds keep still.

**Clouds at rest.** All that clouds do by themselves happens in the same four seconds or so, anywhere in the app: those at work juggle, each blinks at a moment of its own, one that asks waves, those that wait breathe, and the sleeping one at the foot of the list breathes out a z. Then all keep still for seven seconds, but for one blink half way, so that a phone’s screen can rest (`docs/battery/README.md`). A cloud at work that comes into sight juggles at once if the last time is over a second and a half ago. Screens covered by another view stay still.

**Starting from Focus.** On a phone, the `+` button sits under the card in the same spot as in Threads, with the pager between it and the switch: tap to open New thread, hold or slide up to pick a project, or pull left to talk (using “Choose for me”, then switching to Threads once sent). Back returns to Focus. The `+`, the pager and the switch make room while writing in a card’s reply box. On a wide screen, `+` is in the list bar beside Search.

### Scheduled

Scheduled lists everything that wakes by itself, ordered through the day, then upcoming days, then timeless items:

| Part | What is in it | On the left |
| --- | --- | --- |
| Today | What ran today and what is still to come, for jobs that run daily or less often, and families put off until later today | The time (24-hour local clock) |
| Tomorrow | What starts tomorrow, unless it already ran today | The time |
| Later | What starts after tomorrow, and families put off until they have news | Short weekday within 6 days, else date |
| Throughout the day | Jobs that run more often than daily, most frequent first | Next run time |
| On failure | Cloudflare Worker failure watches | Nothing |
| Paused | Jobs paused by the owner | The time, for daily/weekly ones |
| Agent checks | Unnamed one-shot or sub-daily jobs created by child agents. Folded unless one missed or failed | When next |

Today runs along a vertical line tinted with the sky’s colours for each hour, and automatically scrolls on open so the current time (plus 80 px below it) is in view. The app’s cloud sits on the line at the present time with a countdown to the next run (or “Nothing more today”); tapping it pokes the cloud. A daily job that already ran today keeps its place with a filled dot, quiet name, and outcome (“Done”, “Nothing new”, or “Skipped, agent was busy”). A run that failed or did not happen is amber. Repeating sub-daily jobs show a ring that fills toward their next run.

Each row has the job’s name and a one-line summary. Without a name, a repeating job uses its thread’s name and the opening clause of its instructions; a one-shot job reverses them. Pressing a row expands its instructions, last and next run, a link to its thread, and controls (“Run now”, “Pause” / “Resume”, “Delete” for jobs; “Stop watching” for watches; “Move back to Threads” for Later).

An agent’s checks on work it is in the middle of stay under Working in Threads instead of Scheduled: GitHub watches, one-shots due within an hour of the agent’s last activity, and unnamed sub-hourly repeating jobs that have run for less than a day.

### Archive

Archived families are grouped by when they were put away (`Today`, `Yesterday`, `Last 7 days`, then months), showing the first 60 with “Show N more” for the rest. Search finds them among all threads, labelled “Archived”; on a phone its button floats at bottom right. The restore button at the end of a row brings the family back (cancelling a held archive if it is still within its undo window).

```mermaid
stateDiagram-v2
    [*] --> Focus: something needs the owner
    [*] --> Threads: nothing does
    Focus --> Menu: swipe right or button
    Threads --> Menu: swipe right or button
    Scheduled --> Menu: swipe right or button
    Archive --> Menu: swipe right or button
    Menu --> Threads: choose
    Menu --> Focus: choose
    Menu --> Scheduled: choose
    Menu --> Archive: choose
    Focus --> Chat: open thread
    Chat --> Focus: swipe right
```

Source: `web/places.ts`, `web/menu.tsx`, `web/menu-cloud.ts`, `web/crossing.ts`, `web/flight.ts`, `web/focus.ts`, `web/focus-view.tsx`, `web/card-reply.tsx`, `web/since-asked.ts`, `src/since-asked.ts`, `web/scheduled.ts`, `web/scheduled-view.tsx`, `web/sky.tsx`, `web/sky-motion.ts`, `web/sky-colors.ts`, `web/archive-view.tsx`, `web/main.tsx`, `web/places.css`.

## Edge cases

Without a connection, a Focus card shows whatever of its thread is cached on the device. Every live owned family appears in Threads or Scheduled; `test/sections.test.ts` checks this across combinations of states, schedules, watches and deferrals. An hourly check on an agent’s own work can be both Working in Threads and absent from Scheduled. Families shared by others appear only in Threads. With reduced motion enabled, clouds, card flips and flights stay still.
