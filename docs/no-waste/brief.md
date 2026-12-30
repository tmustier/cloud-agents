# The work, for all of you

Thomas (tmustier) owns cloud-agents: the page and Worker he runs his agents with, used mostly on an iPhone. I lead this work (agent f0ecb3ea-f94b-4d8a-a148-f8a1bc78697a); seven others work beside you, one area each.

It began with him asking for playful clouds without costing battery. I found that clouds kept every screen redrawing 60 times a second, even behind a covered screen. Four causes, fixed in bc4918e: endless CSS animations on SVG shapes, which browsers can't hand to the compositor; animations going on where they are covered; React's own `animationiteration` listener waking the page each round; blinks as endless loops. Rest is now 4-11 wake-ups a second. His answer, in his words:

> "oh wow. i bet there are a bunch more unnecessary things like this. feel free to spin up as many 6.3-astra subagents on persistent mode as you like to find them all, properly and thoroughly root cause, and address together — there may be structural things we can do to fix / eliminate whole classes of issues at once and also do the same for the open items"

And before that: "let's create delight but not sacrifice performance!" So what he sees and enjoys stays; the waste behind it goes.

**The repository** is checked out in your workspace: read AGENTS.md first. Tools that exist already:
- `npm run page:cost` (new, scripts/page-cost.mjs): per screen at rest, how often it wakes, style, layout, paint and script time, requests and kB a minute, and which function set each timer. It takes `path => script to run first`, `--wide`, `--json`, `--url`. Improve it where you need more.
- `npm run speed:page` (scripts/page-speed.ts, by another agent today): how busy a phone slowed six times is, with 900 agents and a long chat, at rest, scrolling, typing and streaming.
- `node scripts/preview-page.mjs <port>`: the page with invented agents; `PREVIEW_READABLE=1` keeps function names for a profile.
- `npm run phone`: an iPhone simulator. Agents share about 1,900 free minutes.
- `sessions_sql` has every agent's transcripts and their `feedback` table, so you can see what others found or tried.

What I saw so far, as leads and not conclusions: the page reads the whole `/list` every 5 seconds (400 kB each time with 900 agents, and he has more than that); Scheduled fires 14 timers a second at rest; typing in a long chat keeps a slow phone 95% busy with pauses up to 0.8 s, and so does a streaming answer.

**How this goes**
1. *Find.* Go through your whole area rather than the first few finds. For each: what is wasted, measured (command and numbers, so that the same measurement can be taken after a fix); why it happens, down to the line and to why that line is there (git log and transcripts often say); how often it bites him in real use. Say what turned out fine too, so nobody looks again.
2. *Report to me.* End your turn with your findings, most costly first, and for each the fix you'd make. Above all: which of them share one cause, and what change of structure would make the whole class impossible, such as one place that owns polling, or a check that fails when it comes back. Prefer deleting or simplifying to adding machinery. Prototype what you need to be sure; put that on a branch `waste/<area>`.
3. *Fix together.* I put all reports side by side and come back to each of you with what to build, as some causes will reach over several areas. I merge the branches, test them together and release.

Others work on the page and Worker at the same time and main moves every few minutes, so look at `git log origin/main` and at agents_list for who is in the same files. 
You can start helpers of your own. If something needs a decision from Thomas, bring it to me.

Your area is in the message that started you.
