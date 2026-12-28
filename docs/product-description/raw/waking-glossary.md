# Glossary additions: waking, portals and the Desktop

Terms used in [chat/watches-schedules-portals.md](../chat/watches-schedules-portals.md) and [chat/portal-and-desktop.md](../chat/portal-and-desktop.md) that the glossary does not have, or has more loosely.

**Event (row).** How a wake from a watch, a schedule or the watchdog shows in a conversation once the agent has taken it: one grey line, "*source*: *first line*", with the time, opening to the rest if there is more. The source is a link ("weather-app#41") for GitHub news, "Cloudflare" for a failing Worker, "Schedule" for a schedule. While the same wake is still waiting behind a run it is not an event row but a "Queued" bubble in the owner's style. The code says `event` (`chat-model.ts`); the page has no word.

**News.** What a watch delivers: one fact about the watched thing, told once ("All checks passed on 1a2b3c4 (5)", "octocat asked for changes", "It was merged"). *Final* news also ends the watch and says so: "You are no longer watching it." The row's eye sign is named "watching for news". Not to be confused with "with news" in the chat's back button, which counts agents that are unread or need you.

**Watch, by kind.** The glossary's *watch* covers four things with four lifetimes that the page shows as one chip and one sign: a *pull request watch* (checks, reviews, comments; ends when merged or closed), an *issue watch* (comments; ends when closed), a *commit watch* (checks; ends when all have finished), and a *Worker watch* (Cloudflare's alerts about one Worker; never ends by itself). The CLI's `jobs watch` and the *watchdog* are neither.

**One-off and repeating (schedule).** A *one-off* schedule has a single moment (`in_minutes`, or `at` with `date`), is shown as a bare date ("Sat 26 Dec, 20:44") and is removed when that moment has passed, whatever came of it. A *repeating* schedule (`every_minutes`, or `at` daily or on weekdays) stays until ended. `main` at `bb5958f` treats the two differently: a one-off is something the agent *awaits*; a repeating one is a *standing job*.

**Script (of a schedule).** Bash the agent attached to a schedule. When the schedule is due the Worker runs it in the sandbox, waking the sandbox but not the agent; the agent is woken only if it prints something, or fails for the first time since it last worked. The popover says "Wakes the agent only if this script prints something or fails:".

**Result (of a schedule).** What its last due time came to, kept one deep and shown only in the chip's popover: `woke` ("woke the agent"), `quiet` ("nothing to report"), `failed` ("the script failed"), `skipped` ("skipped, the agent was still busy"). *Skipped* means the wake this schedule sent the time before had not been answered yet; it does not mean the agent was busy with something else, in which case the wake queues.

**Kept (message).** The opposite of *withdrawn*: a waiting message that a Stop does not remove from the conversation. Watch news, schedule wakes and children's reports are kept.

**Awaited, and standing job** (`main` only, `clients/pi-roam/awaited.ts`). What an agent *awaits* is "the news on GitHub and the moments that come once and are then over": its GitHub watches and one-off schedules. A family that awaits something and has no stronger mark gets the *waiting* mark (a green ring, "waiting, goes on by itself") and, in its chat, a "Waiting for news of …" / "Waiting for the checks of …" / "Waiting until …" line. A Worker watch and a repeating schedule are a *standing job*, "never over", and keep only their chip and sign. Not at `503c472`.

**Sign (addition).** The calendar and the eye are about the row's own agent and are hidden while it is `running`. They carry no count. A portal has none.

**The Desktop.** The sandbox's whole screen (a Linux desktop with Chrome), streamed live to the page at `/a/<id>/desktop` for the owner to watch or use; and the screen of the page that shows it. Every sandbox agent has one; an agent on a runner has none. The page writes "Desktop" (title bar, bottom sheet, the screen's heading) and "Show its desktop" (palette). Not the same as "desktop" meaning a wide window, which these documents write in lower case.

**Portal view.** The page's screen for one portal at `/a/<id>/portal/<port>`: a bar (back, the portal's title, Reload, Copy address, Open in a new tab) over a frame showing the app. Distinct from the *portal* itself, which exists on the Worker whether or not anyone has it open, and from the portal's *address* (`https://<agent id>-<port>.<portal domain>/…`), where the same app answers the owner's browser directly.

**Entrance, ticket, session (of a portal).** To show a portal the page asks for an *entrance*: an address on `signin.<portal domain>` carrying a *ticket* good for one minute. Following it gives the browser a *session* for that one portal, a cookie lasting 24 hours, and lands on the app. Without a session a page load is sent through the page's own sign-in, except inside a frame, where it cannot be shown and a line with "Open in a new tab" appears instead.

**Pane.** Changes, the Desktop or a portal view when open. From 1200 px of width it is *beside the chat*; from 860 to 1199 px it is *instead of the chat* with the list still showing; under 860 px it is alone. The glossary's "beside the chat" names only the first.

**Held (Desktop).** The Desktop's picture has focus, so the pointer and every key go to the sandbox and the page's shortcuts are off. Nothing on screen shows it. (The glossary's *held* is about a row in the list; this is a different thing and the code has no name for it beyond "control".)

**Landing label.** The words a row shows for its family's landings: "Not pushed", "On *branch*, not merged", "PR 41 open", "PR 41 merged, not released", "PR 38 released", "PR 7 closed", or a count ("2 PRs open") when several branches are at the shown stage. It names no repository.
