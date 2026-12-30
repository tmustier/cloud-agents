# What must hold, whatever happens

Thomas, 30 December 2026: "i imagine there are many areas we can apply a similar property based testing approach? lets find them all and do it".

An example says what comes of one input that somebody thought of. A property says what is so for every input and every order of events, and a machine makes those up. When one fails, it is made as small as it goes, so that what is printed is the bug itself.

## The tools

| What varies | Tool | Where |
| --- | --- | --- |
| Values, sequences of calls, the order in which answers come | [fast-check](https://fast-check.dev), through `test/property.ts` | `test/<area>.property.test.ts` |
| What a finger does on the page | Bombadil, `npm run test:ui` | `test/ui/page.rules.ts` |
| When answers come, on every screen | `npm run test:loads` | `test/ui/watch-loads.ts`, `test/ui/screens.ts` |
| Every order there is, of a small model | everystate, `npm run check:specs` | `specs/` |

`npm test` runs each property with the same 100 cases every time, so that it fails for a change and not by chance. `npm run test:properties -- [part of a file's name]` goes on with new cases for 20 seconds each (`PROPERTY_SECONDS`). It goes on by rounds of as many cases as `npm test` tries, and ends a round before it stops. A failure prints a seed and a path; `PROPERTY_SEED=… PROPERTY_PATH=… npm test -- <file> -t '<name>'` runs that case alone.

## What has worked

- **Properties come from what goes wrong.** The fixes in the git history of an area, `docs/product-description/state-machines.md` and what Thomas reported say what broke. A property that would have caught several of those is worth more than one that restates the code.
- **A few shapes cover most:** what is written reads back the same; two ways to the same place agree, such as a whole read and the updates one by one; doing it twice is doing it once; the order of what is independent doesn't matter; a small model (a map, a list, a counter) and the real thing agree after any commands (`fc.commands`); nothing is lost and nothing comes twice when a call fails, repeats, or the object restarts at any point; answers may come in any order (`fc.scheduler`); no input makes it throw, or answer 500.
- **It has to be able to fail.** Break the code on purpose, or take back an old fix, and see the property find it.
- **Inputs like the real ones.** Mostly plausible, some at the edge: empty, one, many, very long, emoji and combined characters, right to left, `__proto__`, the same time twice, a clock that goes back, a change to summer time.
- **Let the real code run.** Replace the network, the clock and the platform, not the part that is tested.
- **It stays quick.** All of `npm test` takes about a minute; a property file that takes a second or two there is no burden, and `test:properties` goes deeper.
- **Long runs release each case.** Vitest keeps a hook and stack for every `.resolves` or `.rejects` until the test ends. `expect(await result)` and `await rejects(result, /message/)` from `node:assert/strict` avoid that. With `vi.spyOn` on a freshly loaded module, `vi.restoreAllMocks()` after each case releases the module; `spy.mockRestore()` alone leaves it on Vitest’s restore list.

A test that needs a page without a browser goes in `test/dom/`, which has the browser's types, and starts with `// @vitest-environment jsdom`.

Each area has a file here that says what holds and where it is tested.
