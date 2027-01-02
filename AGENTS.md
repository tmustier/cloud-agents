# cloud-agents

Durable Pi agents on Cloudflare Workers, Durable Objects and Containers (`cf 1.0` + plain TypeScript + Cloudflare `agents` SDK).

## Coding standards

- Stay in plain TypeScript. Do not introduce Effect or Alchemy unless the underlying runtime or multi-cloud infra explicitly requires it.
- Validate untrusted input once at the HTTP or RPC boundary and pass typed values inside.
- Avoid `any`, `as unknown as`, and non-null assertions where narrowing works. Handle errors explicitly instead of swallowing them.
- Keep platform credentials (provider keys, OAuth grants, GitHub and Cloudflare logins) and proxy secrets out of `Agent` Durable Objects and sandboxes. They live in `Control`; outbound requests from sandboxes and MCP clients get them injected in the stateless `Egress` entrypoint, and test copies' requests to Anthropic in the stateless Worker (`src/model-proxy.ts`). The exceptions are values the owner stores to be put in the sandbox on purpose, straight from `Egress`, never passing through an `Agent`: an environment secret (`secrets set --env`), and a secret typed into a page of its Chrome once the owner approves (`secrets set --card` or `--typed`).
- Deploy only to the Cloudflare account named by `CLOUDFLARE_ACCOUNT_ID` in the untracked `.env`; never override it or deploy elsewhere.

## Fitting the page to its owner

`page_use` (load it with `tool_search`) says how your owner uses the page: where their time goes, which ways they take most and what each costs them, and which presses lead nowhere. It tells a hot path from a guess before a change to a screen, and whether the change helped after it. What would suit one person and get in another's way goes in `web/habits/`, so that other deployments can choose otherwise. Both are in `docs/habits.md`.

## Words on screen

<!-- user-rule: 2027-01-01 — "pls can we use proper language in our menus" -->

Menus, buttons, headings and notes use proper, idiomatic English. Thomas has asked for it three times: also "“what gmail says” is not proper language" and "just call it cache warming jesus". What he means is labels that describe a thing in a roundabout way where a usual name exists: “All of what it is told” is “Instructions”, “What it used” is “Usage”, “Take it back” is “Unsend”. The name that other apps use for the same thing is mostly the right one, and the same thing has one name on every screen, in Slack and in Pi.

<!-- user-rule: 2027-01-02 — "please can we write normal copy - not “this device is told when” for notifications", "copy that personifies inanimate objects or software and replace it with normal things" -->

Software, devices and services don't hear, tell, want, wait, give up or go silent in copy. Say what happens, in the words other apps use: “This device is told when…” is “You’ll get a notification here when…”, “Nothing was heard” is “No speech detected”, “The server went silent” is “The server stopped responding”, “Google gave no code” is “Google didn’t return a code”, “It waits in Threads” is “It’s saved in Threads”. People and agents can still ask, answer and wait.

<!-- agent-rule (not a user rule): 2027-01-02 — Thomas picked “Thread” as the one name for what the page called an agent, a chat, a conversation and a thread -->

What people open, write in, share, rename and archive is a **thread** on every screen. An **agent** is who does the work in it: it asks, runs commands and can be stopped. `npm run check` fails for a label that says chat, conversation or “New agent” for it (`scripts/copy.ts`).

`docs/copy.txt` holds every string of the page, its notifications, Slack and Pi that a person may read, by file. `npm run check` fails while it is out of date and lists the lines that changed; read them as a person would, then `npm run copy` writes it. A file with new copy outside those it reads goes in `SOURCES` of `scripts/copy.ts`.

## Comments

Delete narration, banners, commented-out code, and prose explaining our own code. Keep comments only for:

- legal or licence headers;
- non-obvious behaviour forced by an external dependency, platform, vendor or protocol we cannot reshape;
- doc comments defining a public API contract;
- links to an issue or spec;
- `# agent-default` / `// agent-default (not a user rule): YYYY-MM-DD` markers for unrequested defaults;
- `// agent-rule (not a user rule): YYYY-MM-DD — why` and `// user-rule: YYYY-MM-DD — "his words"` markers for rules agents are given (below).

If our own code needs a comment to explain something surprising, rename or restructure the code instead. Do not silence real lint or type errors with suppressions; only suppress a rule when it is pedantic or style-only and explain why.

## Rules for agents

What agents are told (prompt, tool descriptions, refusals, skills) says what there is and how it works, and leaves the rest to their judgement. Thomas: "we should remove these arbitrary rules". So don't add ones he didn't state: no "never", "stop at", "only if asked", approval or number of attempts because it seems prudent. Say the fact behind it instead: "your owner can take over in the desktop", not "stop at a sign-in".

When a rule is needed all the same, it goes in `src/agent-rules.ts`, with a marker above it that says whose it is: `user-rule` with his words, or `agent-rule` with the reason. An option he picked or a plan he agreed to is still in an agent's words: mark it `agent-rule` and say what he agreed to. Tell him in your last message about an `agent-rule` you added, so that he can overturn it. One you find elsewhere, unmarked, is not his: remove it, or move it there. A rule that code enforces, such as an approval, gets the same marker where it is set.

## Checks and tests

`tmustier/cloud-agents` is a public repository (commits, branches, pull requests, issues, and comments are public), so GitHub runs its tests for nothing, on many machines at once: every suite of a page change in about 3 minutes, where a sandbox takes 30 to 50.

- **While you edit**, run here what you are at: `npm run check`, `npx vp test run test/<file>.test.ts`, `npm run test:offline -- -t "<words of a test>"`.
- **For whole suites**, `npm run ci`. It takes the files as they are here, committed or not (untracked ones aside, which it names), and picks the suites that the changes since `main` ask for; or name them: `npm run ci -- check unit offline`, and `ui loads layout` for the page, `clients` for Pi, `specs` for the models. Call `github_watch` on the `owner/repo@sha` it prints, and go on or end your turn.
- **When the news says that something failed**, `npm run ci -- result` prints each failure once with its error, what is known of the case, and the time of each part. It puts receipts and traces in `.wrangler/checks`, where `npm run failing` and `test:ui -- --reproduce` find them. When all passed there is nothing to look up or clean up.
- **When a case fails that your change doesn't explain**, `npm run ci -- <suite> --times 20 --at <commit>` runs it over and over on one commit, and `npm run ci -- result <run>` says how often each case failed.

A private fork pays GitHub for these minutes; there, run the commands below instead. Live `e2e` or `smoke` on Actions needs a separate GitHub Actions test environment; without it use the sandbox sign-in below.

```sh
npm run check       # regenerates cf types, runs oxfmt check + type-aware oxlint + tsc via Vite+
npm run check:specs # model-checks TLA+ specs under specs/ with everystate
npm run test:state  # both models plus fast race, replay and recovery checks against the code
npm test            # fast unit tests (Vitest via Vite+)
npm run test:properties # what must hold for any input or order of events, with new cases for 20 s each (docs/properties/README.md)
npm run test:offline # the Worker and its page here, with a stand-in model; no Docker or sign-in
npm run test:ui     # explores the page like a finger for two minutes and says which rules of test/ui broke
npm run test:loads  # opens every screen while answers come late, and says what moved or loaded twice; no sign-in
npm run test:layout # measures every screen, also on an iPhone's side, a Duo and iPads, about 5 minutes; no sign-in
npm run page:cost   # what each screen costs while nobody touches it: how often it wakes and draws, why, and what it asks for
npm run server:cost # what the server costs an isolate: what it loads at the start, how long workerd takes to start it, and its heap
npm run speed:page  # how long the page keeps a slowed-down phone busy, with 900 agents and a long chat
npm run dev:pi      # a Pi with the plugin in clients/pi-roam, signed in to that Worker, to look at in a browser
npm run phone       # an iPhone simulator to try the page on: tap, drag, type, record; its `compare` takes the same steps before and after a change
npm run test:e2e    # deploys to a test Worker it keeps for the next run, and runs real agents
npm run test:e2e:smoke # page and docs only; still deploys and runs real agents
npm run test:e2e:delete # deletes the test copy the live tests kept in this checkout
npm run fmt         # formats code with oxfmt via Vite+
npm run copy        # writes docs/copy.txt, every string a person may read, after a change to copy
npm run context     # what this checkout sends every new agent, in tokens by part and tool; `-- main` adds what changed since (docs/starting-context.md)
npm run providers   # writes src/builtin-providers.ts, Pi's model providers, after an update of Pi
```

In a cloud sandbox, run what takes minutes, such as `test:e2e`, with `wake: true` in the bash tool and end your turn once nothing else is left to do. The machine stays up for it, and one message brings the exit code, the duration and the end of the output. A program left behind with `&` has neither: its machine may stop under it, and nobody tells you.

There `npm run test:e2e` finds the account and owner without `.env`. From the checkout, with `wake: true`: `mkdir -p .wrangler; set -o pipefail; npm run test:e2e 2>&1 | tee .wrangler/e2e.log`. Then, also with `wake: true`, `node scripts/e2e-wait.mjs --until-signed-in` (pass the log path if different). If it prints a request for `test_copy_login`, call that. The end of the run wakes you. It keeps its test copy for the next run in the checkout, which deploys over it; `npm run test:e2e:delete` deletes it, at the end of your work. For Wrangler in that shell, `. scripts/test-cloudflare.sh` sets the login placeholder and account.

A test that fails without your change being the cause gets one issue and one thread, not a feedback report, which is read once a day: `npm run failing -- "<case, or a part of it>"` says who is on it, or what to start. Such failures have often been real faults of the product.

After a change, have `check` and `unit` pass; `offline` too after one to the Worker or page, and `ui`, `loads` and `layout` after one to the page. `npm run ci` picks these by itself. Before deploying to production, run `npm run test:e2e`. Only if all changes since the previous release are confined to the page (`web/`, `index.html`) or documentation may `npm run test:e2e:smoke` replace it. Worker, sandbox, credential, shared code and build changes always need the full suite.

Corners and text sizes have names at the top of `web/page.css`, with what each is for. `test/style-values.test.ts` and `npm run test:layout` fail for a corner that isn't that of its kind of thing, or that doesn't follow the one it lies close to ([layout](docs/properties/layout.md)).

On a phone's width `npm run test:ui` puts `test/ui/iphone.js` in the page, a stand-in for an iPhone's keyboard and for how its page follows a finger. One of its rules, `nothingShakes`, follows where things stand in every frame. Another, `noTimerHoldsATap`, finds a `setTimeout` of up to 400 ms that begins as a finger lands: iOS holds the click back for it, so use `whenRested` (`web/rest-timer.ts`). What iOS turns out to do besides belongs in that stand-in, so that the explorer finds it from then on.

Nobody here uses an iPad, an iPhone Duo or a phone on its side day to day, so `npm run test:layout` looks at those: it takes every screen through the shapes in `test/ui/devices.ts`. `LAYOUT_SHOTS=/tmp/shots npm run test:layout -- "on devices"` saves a picture of each. How many panes a page has comes from `web/panes.ts` alone (docs/properties/layout.md).

Once an iPhone was turned, `visualViewport.height` says nothing about its keyboard, and no simulator shows that (https://bugs.webkit.org/show_bug.cgi?id=259902). On its side the page doesn't ask for it: what is written in has the top 27% to itself (`web/keyboard-room.ts`). Checks go by `keyboardTop()` of `test/ui/keyboard-top.ts`, where the stand-in's keyboard truly begins, and `test:layout -- "written in"` tries every field with each wrong height that a real iPhone gave.

Chrome doesn't show how iOS scrolls, where its keyboard goes or how Safari colours its bars; `npm run phone -- start 4173` does, with the page of `node scripts/preview-page.mjs 4173` opened from the Home Screen as Thomas uses it. `--device duo` or `--device ipad` starts one of those instead; `turn`, `fold` and `unfold` do that to it. After a change to how the page looks or moves on a phone, show him a before and after from an iPhone (agent rule; he agreed to it on 30 December 2026). `npm run phone -- compare <steps file> <before> [<after>]` makes them on GitHub's Macs, which are free for a public repository: pictures and a recording of the same steps for both commits, in about a quarter of an hour and while your machine sleeps. Its finger can rest before it drags and the keyboard stays on the screen, which isn't so with `start`; that one shows what each touch did within seconds, for finding out where things are and what to try. `npm run phone -- compare --help` has the steps. Both are a simulator: it has no haptics, and pulling a short list on `c406292` didn't show the jitter that his iPhone did. All agents share the 1,200 free minutes a month of `start`, from Revyl, and two iPhones at once: with both in use, `start` waits for one. Those of the service before it lasted 12 hours, on 30 December 2026: 63 agents used 833 minutes in 231 goes, a third of them in the 19 goes of 8 minutes or more. Opening the app takes most of the first minute, so have the page served and the steps ready before `start`, do the before and the after in one go (`reopen` once the other build is served at that port), and `end` it before you think about what you saw. While there are none, `start` says so in one line and there is nothing to report: use `compare`, or look at the page in Chrome at 402 by 874, served with `PREVIEW_IPHONE=1 node scripts/preview-page.mjs`, and say in your answer that it was Chrome and not an iPhone.

## Releasing

External contributors should open a pull request (see `CONTRIBUTING.md`). On `tmustier/cloud-agents`, push finished work to `main` directly and release finished work without waiting to be asked (Thomas: "we should release by default"); use a branch while something is unfinished or waiting for a decision. On forks or other deployments, follow the repository owner's release policy.

To release, commit your work and run, with `wake: true` and a timeout that leaves room for the turns before yours, such as 7200, `mkdir -p .wrangler; set -o pipefail; npm run release 2>&1 | tee .wrangler/release.log`, then, also with `wake: true` as it may wait in line for long, `node scripts/e2e-wait.mjs .wrangler/release.log --until-signed-in`, and `test_copy_login` if it asks. The end of each wakes you. It puts your commits on `main`, waits for the release turn, runs on `main`'s tip the suites the paragraph above asks for the changes since the last release, and moves `release` to exactly that commit if nobody moved it meanwhile. Agents take turns, so `release` only gets commits that were tested as they are:

- The turn is the branch `release-turn`, whose commit names its holder and since when. The holder renews it every minute; one not renewed for 10 minutes (agent default, not requested) passes on. Those waiting line up in `release-queue/<checkout>` branches and get the turn in the order they came.
- When `main` has a container image that isn't published yet, a release has Cloudflare build it and waits, about 6 minutes. To try such a change before it is on `main`: commit it and run `npm run images -- --publish` (`docs/reference.md`, "Building an image before testing").
- If your commits reached `release` in someone else's turn while you waited, you are done and nothing more runs.
- Each suite that passes is kept as a receipt in the git notes `refs/notes/releases` on the commit, so a turn that tests the same commit again skips it. `npm run release -- --status` shows the turn and the receipts of the released commit.
- In a public repository all but the live suite run on GitHub as `npm run ci` does, and those that passed there on the same commit before count. `RELEASE_SUITES=here` runs them on your machine, as in a private fork. The live suite runs beside them from a checkout of its own, `.wrangler/release`, which keeps its own test copy. The log says how long each took.
- When cases fail that each have an open issue someone is on (`npm run failing`), they run once more alone on the same commit; if they pass, the release goes on and its receipt names them with their issues. Other failures stop it, and the next turn on the same commit starts with the suites that hadn't passed.

In an emergency, `git push origin <commit>:refs/heads/release` still moves it by hand; a release in progress then stops without moving it. See `docs/reference.md` ("Deploy") for verification steps and rollback. A sandbox's requests to the Cloudflare API get the owner's deploy login added by `Egress`, which lets agents manage test copies and other Workers in that account, never `cloud-agents` itself.
