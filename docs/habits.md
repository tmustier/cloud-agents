# Habits: a page fitted to one person

The page can be fitted closely to whoever uses it, because their agents can see how they use it. What is fitted to one
person is kept apart from what suits everybody, so that another deployment can choose otherwise.

## Seeing how it is used

With "Record app activity" on (Settings), the page keeps what its person presses, where they go, what led there and
what took effect, for 30 days. It stays in their own deployment, only their own agents read it, and it holds nothing
they wrote. An agent gets it in two forms:

- `page_use` sums it up: time in each screen, the ways between screens and which are only passed through, what each
  thing that got done took in seconds, presses and scrolls, what is pressed most, and presses that lead nowhere. With
  `control` it also says what comes just before and after one control; with `from` and `to` it compares before and
  after a change. `tool_search` loads it.
- `app_events` in `sessions_sql` has the events themselves.

A control is named by the build, from the source alone: `focus-view/Card Archive` is the button that says "Archive" in
the component `Card` of `web/focus-view.tsx`. `node scripts/control-names.ts` lists every name with its line, so a name
in the report leads to the code, and one missing from it was never pressed. New controls need nothing to be named.

`page_use` is a feature like any other ([features.md](features.md)): a deployment leaves it out of its list to go
without it.

## Choosing otherwise

What the page does one way for one person, where another may want it otherwise, is a value in `web/habits/habits.ts`:

| | |
| --- | --- |
| `opensOnFocus` | whether the page, opened on Threads while something waits, goes on to Focus |
| `newestAtFoot` | whether a phone lists the newest thread at the foot of Threads and of Search, and the rest above it |
| `openedAgainMs` | how long out of sight counts as opening it again |
| `lookedAwayMs` | how long they look away before what came meanwhile is sorted in as new |
| `undoMs`, `undoYesMs` | how long an answer or an archive, and a yes to an approval, can be taken back |

`web/habits/standard.ts` is what cloud-agents comes with. For a page of your own, write

```ts
// my-habits.ts
import { STANDARD } from "<cloud-agents>/web/habits/standard.ts";

export const HABITS = { ...STANDARD, opensOnFocus: false, undoMs: 8000 };
```

and build with `CLOUD_AGENTS_HABITS=<path>/my-habits.ts` set, for `npm run dev` and for the deploy alike. The habits are
read when the page is built, so they are the same for all members of a deployment.

An improvement that most people would want needs no habit: a shorter way, a fixed fault. One that suits how one person
works and gets in another's way, such as a gesture with a new meaning or a screen left out, is a habit, with the
standard for those who didn't ask for it.
