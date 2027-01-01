# Where agents' machines should go

Design, 1 January 2027, by agent 114fc0d9 for Thomas Mustier. Thomas agreed to step 1 on 1 January 2027, and it is built (section 4.1); the rest is not. Measurements are mine unless a source is named.

## 1. Decision

**Yes: machines should be throwaway and the workspace should last. But build it in layers, not as a lazy file system, and keep helpers to one command each.**

Three parts of the proposal change:

| Proposed | Recommended | Why |
|---|---|---|
| Open the workspace lazily, fetching each file on first read | Split the workspace: a **project image** shared by all agents of a repository (code and installed packages), plus each agent's own **small layer** | New agents were ready in 3–4 s on Cloudflare and 13 s on E2B, after the machine's own start. Lazy reading gave a fast first command, then made the work after it slower. |
| Helper machines that live beside the home machine | **One command on another machine**, which ends with the command | No forgotten machines, no second place to edit files, one tool to learn |
| Move the agent's brain next to its machine | Keep the brain where it is; put a small **machine object** beside each machine | Cloudflare can't move a Durable Object once it exists (it says that is planned) |

The chooser stays, as one small function that runs whenever a machine starts cold.

**Correction to the starting point.** We don't open the knowledge base lazily today. We download all 486 MB in parallel, then mount it without unpacking (`#loadKb` in `src/sandbox.ts`). The gain comes from not unpacking, and this design uses the same trick.

## 2. Is there a problem worth solving?

From our own records (`sessions_sql`), 28 December 19:15 to 1 January 01:00 UTC unless stated:

- **Preparing a machine is the avoidable wait.** Starts that prepared a project took 17 hours in total. Restoring backups took 3.3 hours over the same time.
- **New agents wait longest on the cheap providers.** Median time until the project was ready: Cloudflare 28 s (205 agents), Sailbox 136 s (46), E2B 146 s (52). Most of that is `npm ci` through our network relay.
- **Agents that come back without a Cloudflare snapshot wait too:** 36 s median (238 starts), as the packages are left out of the backup and installed again.
- **Big restores are rare but bad.** 574 of about 3,800 starts restored from R2. On Cloudflare the median was 5–11 s; the worst was 619 s. The one large restore on Sailbox took 483 s.
- **Few jobs need a bigger machine so far.** 18 of about 2,900 runs ran out of memory. CPU use has only been recorded since the last release: 6 of 18 runs kept every CPU busy for a minute or more.
- **Most of the waiting is tests.** Since 26 December, bash calls took 380 hours, and calls that run npm tests were 150 of those. GitHub's free runners now take the heavy suites for this public repository. Faster machine starts won't shorten a test.
- **Most agents are already helpers.** 1,437 of 1,665 agents since 26 December were started by another agent. So the start of a new agent matters more than moving an old one.

So the first thing to fix is how a machine gets its project, not how a 2 GB workspace moves. The same fix makes moving fast.

## 3. What I measured

Test workspace: cloud-agents with its packages plus ripgrep with its build folder. 2.5 GB, 109,000 files; 726 MB packed, 665 MB as a mountable image. It sat in R2, behind a throwaway test Worker. Each time includes the download. Medians of three rounds on Cloudflare (4 CPUs), one or two on E2B (2 CPUs) and Sailbox (4 CPUs).

### Ways to open the 2.5 GB workspace

Seconds until the first command, then until a fixed list of work was done (git status, a unit test, `npm run check`, two cargo builds):

| Way | Cloudflare | E2B | Sailbox* |
|---|---|---|---|
| Download and unpack, as today | 14.3, then 27.0 | 33.8, then 71.0 | 63.8, then 77.6 |
| 16 archives unpacked in parallel | 13.2, then 25.1 | 22.6, then 48.1 | 52.0, then 64.6 |
| **Download the image, mount it** | **2.9, then 22.6** | **17.2, then 54.1** | not measured |
| Mount at once, fill in the background | 0.4, then 23.1 | 2.2, then 56.6 | 3.4, then 53.6 |
| Purely lazy | 0.3, then 29.1 | 1.9, then 83.5 | 2.4, then 70.1 |

*Cargo didn't run on the Sailbox machine, so its second number leaves the cargo builds out. Compare it only within the column.

- **Not unpacking is the big win:** 14 s became 3 s on Cloudflare. Unpacking in parallel hardly helped there.
- **Lazy reading moves the wait, it doesn't remove it.** On E2B the first unit test took 16 s instead of 3 s, and the whole list 84 s instead of 54 s. It read 340 of 634 MB.
- **Lazy reading would use the slow road on Sailbox.** Reads from inside the machine go through our relay at about 15 MB/s. Our file upload from outside moved the 486 MB knowledge base there in 5.5 s (one sample), or about 88 MB/s.
- **"Mount now, fill in the background" is a fair later addition.** It uses the same image, so nothing has to be decided now.
- **A catch:** the image format keeps file times to the whole second, so Cargo rebuilt the one local crate once (about 5 s on Cloudflare, 11 s on E2B). EROFS and ext4 images had the same problem as I made them.

### The recommended way: project image plus the agent's layer

The image was of cloud-agents 60 commits back, with its packages: 422 MB. Three rounds each.

| | Cloudflare | E2B |
|---|---|---|
| Open image, fetch and check out the latest commit | 2.5–4.1 s | 12.7–13.3 s |
| Save the agent's layer (42 MB) | 2.1 s | 5–6 s |
| Open that save on a second, empty folder, to `git status` | 1.9–2.5 s | 12.4–13.0 s |

The first unit test passed every time. Machine start comes on top: median 1.4 s on Cloudflare, 7.8 s on E2B, 16.5 s on Sailbox (trial, since 31 December).

**From start to ready, old and new, as estimated before it was built (4.1 has what it came to):** Cloudflare 28 s → about 5 s. E2B 146 s → about 21 s. Sailbox 136 s → about 24 s, which I calculated from the file upload rate above and did not run.

An image stays useful for long: 52 of the last 2,550 commits changed the lock files or `.agents/setup`.

### Sailbox's own copies

I could not time these. Our key for Sail isn't usable by agents. Agent 8d039d5f timed one near-empty machine on 30 December: 2.0 s to save it and 1.5 s to start and check the copy, so about 3.5 s in all. Nobody has timed it with a real workspace in memory.

## 4. The design

```
Agent object (brain, conversation)            stays where it is
   │  one call for each tool
   ▼
Machine object  ── beside ──  home machine     one; it alone owns the workspace
   │
   └ Machine object ── helper machine          one command, then gone

R2:  project images (shared, read-only)   +   saves (one small layer for each agent)
```

### 4.1 Workspace store

```ts
/** A saved workspace. Never changed once written; any machine on any provider can open it. */
type Save = { id: string; base?: BaseId; layer: string; savedAt: number };

interface WorkspaceStore {
  /** The newest image whose setup inputs match this commit. */
  base(project: Project, commit: string): Promise<BaseId | undefined>;
  open(machine: SandboxMachine, save: Save | BaseId | undefined): Promise<void>;
  save(machine: SandboxMachine, previous?: Save): Promise<Save>;
}
```

As built, in `src/project-image.ts` (the machine's side), `src/project-images.ts` (which images there are) and `src/sandbox.ts`:

- **Project image:** one squashfs file with the workspace after `.agents/setup`, mounted read-only with the agent's layer on top (overlayfs). `Control` keeps the latest for each repository, branch and provider; a branch without one starts from the repository's latest. After opening it the agent fetches its branch, and `.agents/setup` runs again only if something in `.agents/setup-inputs` differs.
- **Who makes it:** the first agent that had to prepare the workspace, not a helper machine as first planned. Right after the setup, its workspace is moved aside as the lower layer of an overlay, which takes under a second. From then on nothing the agent writes can get into the image, so it goes on while the image is packed and uploaded. Nothing is kept if anyone was on the machine before that.
- **Layer:** only what the agent changed, in today's archive format with large files kept apart. Each backup records the image it is on. Until the image is uploaded, its maker's backups hold the whole workspace.
- **Packages installed anew** are left out of the layer, as before. Setup runs when an agent comes back only if its lock files differ from the image's, or a folder that `.agents/setup-inputs` names is missing.
- **Getting it to the machine:** Cloudflare machines fetch eight ranges at once through Egress. E2B and Sailbox get it in parts through their file APIs, several at once; through the machine's tunnel it took E2B 19 to 31 s. Sailbox unpacks it, as its kernel can't mount squashfs: reading a whole workspace through FUSE took 80 s there, and unpacking it 4 s.
- **No repository, or one prepared in under 5 seconds** (agent default, not requested): no image, and a backup is the whole workspace, as before.
- **Keeping images:** an image stays while an agent's backups are on it, or new agents start from it. New agents start from none older than 72 hours (agent default from before, as in Amp).
- **Setups that write outside `/workspace`:** the image notes that, and setup then runs on every machine, as before.
- **Older backups** stay as they are: an agent that has one comes back as before.

**Measured in production on 1 January 2027**, on cloud-agents (image 422 MB), from start to ready; medians, with the number of starts:

| | New, set up from scratch | New, from the image | Coming back on a fresh machine |
|---|---|---|---|
| Cloudflare | 27 s (2) | 5.7 s (7) | 3.7 s (5, on a test copy) |
| E2B | 57 s (7) | 27.9 s (7) | 27 s (8), 20 to 36 s |
| Sailbox | 62 s (7) | 28.1 s (5) | 24.0 s (5) |

Most agents come back sooner than that, from Cloudflare's container snapshot (1 s) or the paused machine's memory (3 to 4 s), as before. Of E2B's 28 s, sending the image takes 15 to 23 s, as each connection from Europe carries 4 to 5 MB/s. Of Sailbox's, starting the machine and its tools takes 17 s.

A changed secret forgets a project's images, unless it is a card or a text for web forms. Several agents started at once without an image each set up from scratch, and each makes one.

### 4.2 Machine object

One Durable Object for each machine, created beside it. `Sandbox` moves into it out of `Agent`.

```ts
type MachineSpec = { provider: SandboxProvider; size: Size; role: "home" | "helper"; until?: number };

interface MachineHost {
  open(spec: MachineSpec, save?: Save | BaseId): Promise<void>;
  /** Bash, files and terminals, as the agent uses them now. */
  env(): ExecutionEnv;
  save(): Promise<Save>;
  close(): Promise<void>;
}
```

It is needed for two reasons:
- **Cloudflare ties one container to one object.** A second Cloudflare machine needs a second object in any case.
- **Distance.** [Durable Objects don't move after they are created](https://developers.cloudflare.com/durable-objects/reference/data-location/). Today one edit on Sailbox crosses the Atlantic several times and took 2.7 s, against 0.04 s on Cloudflare (8c8fdd22, before its fix). With the object beside the machine, each call crosses once, about 150 ms, however much it does there.

A new machine elsewhere gets a new object there, so the brain never has to move.

### 4.3 Helper: one command on another machine

An addition to `bash`, not a new tool:

```ts
bash({
  command: "cargo build --release",
  machine: { cpus: 8, memory: 16 },       // or { provider: "cloudflare" }
  bring: ["target/release/rg"],
  wake: true,                              // as now; several calls run in parallel
})
```

1. The home machine saves its layer, or reuses the last save if nothing changed.
2. The chooser picks a machine, which opens that save.
3. The command runs. Its output streams back as from any command.
4. Files named in `bring` are copied home.
5. The machine is closed.

**How results come back.** Only files named in `bring` return, and only the home machine writes to the workspace. If home changed the same file meanwhile, home's stays. The helper's goes to `.machines/<id>/`, and the result says so. There is no automatic merge.

**What it adds to a command:** about 6 s on Cloudflare and 25 s on E2B. These add up the parts above; I haven't run one from end to end. So it suits work of minutes.

**What it isn't for:**
- **More power on Sailbox:** the home machine grows while it runs, and Sail charges only for what is used.
- **Separate thinking:** that is a child agent, which starts faster with project images.
- **The desktop:** that stays a move of the home machine to Cloudflare, as today.

### 4.4 Chooser

One pure function, called only when a machine starts cold:

```ts
choose(need: Need, providers: ProviderState[], current?: SandboxProvider): MachineSpec
```

1. What the agent, the project or the owner picked wins, if that provider can do it.
2. Leave out providers that can't do the job (desktop, previews and Antigravity need Cloudflare), have no key or are failing.
3. Stay on the current provider if it still qualifies. It may hold the paused memory.
4. Otherwise take the cheapest by our own measured price.

"Failing" needs a threshold: three failed starts in ten minutes (agent default, not requested).

### 4.5 Moving home

There is no special mechanism: save, close, choose, open. Agents ask for it with a `provider` on `sandbox_stop`, which already changes the size. Amp does the same: it waits for running calls, holds the next ones, swaps, and carries on ([Amp docs](https://ampcode.com/docs/orbs/sizes-and-costs)). Running programs end, and the agent is told.

## 5. Alternatives, and why they lost

**One machine per agent, with fast moves.** Closest to the winner, and most of it is kept: one home, moves by save and open. Alone it can't run anything elsewhere, and it leaves the 136–146 s setups.

**Turn on Cloudflare's project snapshots we already have (`FAST_STARTS`).** It would speed up new agents there. But a snapshot [is tied to one image version](https://developers.cloudflare.com/containers/guides/snapshots/) and only Cloudflare has them, while the long waits are elsewhere.

**Go all in on one provider's copies.** Sailbox is the strongest case: memory comes along, machines grow to 64 CPUs, and it cost 9¢ per working hour in the last day of the trial, against 24¢ on Cloudflare. It lost as the foundation for three reasons:
- Checkpoints stay at Sail and [expire after seven days by default](https://docs.sailresearch.com/sailboxes-forking).
- We need Cloudflare anyway for the desktop.
- Customers of several providers report outages and failed starts, and want a second one ([x/2125013987951866361](https://x.com/jhleath/status/2125013987951866361)).

It is still useful as a cache: start from a native copy when there is one, and from our save when there isn't. Modal, Morph, Daytona, Fly and E2B offer similar copies with the same limit: each works only at home.

**Git as the only lasting state.** Amp does nearly this: it keeps uncommitted Git changes and one backup folder, and [drops the rest](https://ampcode.com/news/orb-cleanup). It is simple, but 755 of our agents have no repository, and ignored files would vanish.

**A lazy file system** (our own, JuiceFS, Archil, SOCI or eStargz). Measured above. The idea pays when little of the data is read: [SOCI's authors](https://github.com/awslabs/soci-snapshotter) cite 6.4% for container images, while our work read about half. JuiceFS also needs [a metadata database](https://juicefs.com/docs/community/architecture/). Cloudflare says its own R2 mount [doesn't give local-disk speed or full file system behaviour](https://developers.cloudflare.com/containers/examples/r2-fuse-mount/). dax asked sandbox makers for "fast disk, not networked" ([x/2077782888293040342](https://x.com/thdxr/status/2077782888293040342)).

**One bigger machine with parallel processes.** Right for most heavy work, and free to allow on Sailbox. It falls short when tests clash over ports or memory, or when a provider's feature is needed. That is what helpers are for.

**Several named machines at once.** Nanocode lets each call name a "hand", such as a laptop or build server ([works/making-every-machine-feel-as-one-386b935ae7.md](https://nanocode.xyz/experiments/hands)). It is elegant for machines you own. For rented ones it brings machines to stop, and files that differ between them. The `machine` argument could take a name later if agents need it.

### What others do

| Product | Lasting state | More power |
|---|---|---|
| [Amp](https://ampcode.com/docs/orbs/customizing) | Project snapshot for each size; Git changes and one folder across a swap | Swap the machine, mid-task since 3 December |
| [Cursor](https://cursor.com/docs/cloud-agent/builds.md) | Prepared snapshot of the repositories, built ahead | Not established |
| [Devin](https://docs.devin.ai/onboard-devin/environment/blueprints.md) | Each session boots a fresh copy of one snapshot, rebuilt about daily | Not established |
| [Claude Code on the web](https://code.claude.com/docs/en/cloud-environments) | File snapshot after setup, kept about two days | Not established |
| [Codex cloud](https://learn.chatgpt.com/docs/environments/cloud-environments) | Prepared environment; a task's machine is recoverable for about seven days | Two sizes (2f172901's survey) |
| [Perplexity](https://www.perplexity.ai/hub/blog/making-space-secure-and-efficient-runtimes-for-long-running-agents) | Shared template plus each sandbox's changes, in object storage | Not established |
| [Lovable](https://lovable.dev/blog/how-we-built-lovable-and-why-we-keep-rebuilding-it) | Memory, CPU state and disk, copied as one | Copies to try several approaches |
| Replit | Separate project copies for tasks (2f172901's survey) | Not established |

Nearly all start from a prepared project image. Perplexity's template plus changes is the closest to this design.

## 6. What changes in today's code

| Now | Then |
|---|---|
| `Sandbox` inside `Agent` (about 3,500 lines), one machine for each agent | `Sandbox` inside a new `Machine` object; `Agent` holds a reference to its home |
| `workspace-pack.ts` leaves out installed packages by rule | They sit in the project image, so most of those rules go |
| `project-snapshots.ts` and `FAST_STARTS`, Cloudflare only | Replaced by project images |
| Cloudflare's snapshots at each stop | Kept, as a cache for quick returns |
| `sandbox-provider.ts`, the trial and the Cloudflare fallback each decide | One `choose` function |
| `SandboxMachine` interface | Unchanged |

**Existing agents:** nothing moves on release day. Old backups stay readable as saves without an image. An agent switches to a machine object at its next cold start, when it opens a save anyway. The old path is deleted once no agent uses it.

## 7. When things go wrong

| What | What happens |
|---|---|
| Helper crashes or vanishes | The command reports that its outcome is unknown. Nothing reruns by itself. Home is untouched. |
| Both change a file | Home's stays; the helper's is put beside it and named in the result |
| Provider is down | New machines go elsewhere. A home there opens its last save elsewhere: at most about 10 minutes of files while active, plus running programs, are lost, and the agent is told. |
| The old machine comes back | Each home has a number that goes up with every move. Saves from an older number are refused. |
| Cost runs away | A helper ends with its command, and by 60 minutes unless the call says otherwise (agent default, not requested). The provider's own time limit backs that up. Cost shows per helper and per agent. |
| Secrets | A helper gets the same rules as its agent through Egress, and never a Chrome profile. Project images are built without an agent's files and never cross owners. |
| Project image is broken or missing | Setup runs as today |
| Overlay quirks (a folder deleted and reinstalled, large files copied on first change, a remount after a Cloudflare snapshot) | The layer grows but stays correct. Each needs a test before release. |

## 8. Build plan

Each step ships alone and is measured before the next.

1. **Project images and layers.** Goal: median ready time of 6 s or less on Cloudflare and 25 s or less on E2B and Sailbox, for new and returning agents. Stop here if it misses.
2. **Machine object.** Move `Sandbox` into it, and place it beside the machine. Goal: each tool call crosses the ocean once. 8c8fdd22's fixes come first and reduce what is left to gain.
3. **Chooser and moving home.** Agents and project rules can name a provider; an outage moves new starts. Goal: a move takes as long as a cold start.
4. **One-command helpers.** Goal: 10 s or less of overhead on Cloudflare.
5. **Only if the numbers ask for it:** mount while filling, native copies as caches, named helpers that stay.

Step 1 doesn't depend on the others. Steps 3 and 4 need step 2.

**Measure throughout:** time to ready by provider and by new or returning; size of saves; share of starts that found an image; helper runs, their overhead and cost; files kept beside home's; lost-work notices.

**What would change this plan:**
- Agents often need running programs on a second machine: use Sailbox's copies.
- Workspaces without a repository grow to gigabytes: add "mount while filling" sooner.
- Sail opens a European region: step 2 matters less.

## 9. Limits of the evidence

- One machine of each provider, on one evening. Network speeds vary.
- The project image wasn't run on Sailbox. The test machine's agent declined to run a second downloaded script without Thomas's own yes, and I left it at that. The first script did show that the image mounts and the layer works there.
- On Sailbox, cargo did not run and I didn't find out why.
- The layer was tested with one unit test and one edit, not with a long session.
- The helper's overhead is added up from parts.
- I read the docs of Amp, Cursor, Devin, Claude Code, Codex cloud, Sail and Cloudflare today. Replit and Codex sizes come from 2f172901's survey of 28 December.
