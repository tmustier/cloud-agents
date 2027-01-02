# What a host is for, and what it must promise

A proposal. The spike beside it (`node/`) was written before this list and is measured against it below.

## What cloud-agents is trying to achieve

Anyone can run their own cloud agents, on the machines they choose, at the size they need, and swap any part. Thomas's
own setup is one such choice of parts, and stays the best-tuned one.

In the order in which they win when two of them clash (this order is an agent's proposal):

1. **No lost work, no leaked secret.** Whatever happens to a machine.
2. **Thomas's setup keeps working as today**, on Cloudflare.
3. **Someone new is running in minutes**, from his setup minus what is personal.
4. **Any part can be swapped**: where it runs, where its data lives, the agents' machines, tools, wake-ups, every part of
   the web app. Parts are chosen when a setup is deployed.
5. **One small machine or many servers, with the same code.** The design has no ceiling of its own.
6. **It works with Pi Roam**: Pi Roam shows and steers cloud agents, and one plugin serves both.

Thomas's answers on 2 January 2027: one setup is "One owner or team", and the host layer gives "What cloud-agents
needs". Of both he asked whether they rule out serving many customers later. They don't: see "Room for many customers".

## What went wrong in the spike

It aimed at "today's tests pass on plain Node". Those tests run one server, so nothing asked for more than one, and the
result was reported as a design. Two causes:

- What a host must promise was never written down. "Behave as Cloudflare does" can't be checked for what is missing:
  each promise turned up only when a test tripped over it (two alarms of one object at once, for one).
- Cloudflare keeps some promises that no test of ours asks for: any number of servers, agents at rest that cost
  nothing, a new version without a stop.

## What any host must promise

|     | Promise                                                                                                                                                                            | How it is tested                                                                |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 1   | **One live copy.** An agent runs in one place at a time; two copies can never both write.                                                                                          | Two servers take the same agent; one lets go of it.                             |
| 2   | **Nothing confirmed is lost.** What anybody was told outlives any machine and its disk.                                                                                            | Servers killed and their disks deleted at random moments.                       |
| 3   | **Reached by name from anywhere.** A call or a connection finds the agent on whichever server it lives.                                                                            | Every call of the suite goes in through a server that doesn't hold the agent.   |
| 4   | **Wake-ups fire.** Also when the server that set them is gone, and never two at once for one agent.                                                                                | A server dies with wake-ups pending.                                            |
| 5   | **Any number of servers.** One more takes its share; one fewer and the rest take over within seconds. No job that only one of them can do. A new version replaces them one by one. | The whole suite on three servers, of which one is killed or replaced at random. |
| 6   | **Rest costs nothing.** An agent nobody talks to takes no memory and no processor, and is back when called.                                                                        | 10,000 agents at rest; memory stays flat.                                       |
| 7   | **Secrets stay outside.** Credentials are added outside agents and their machines.                                                                                                 | The checks of today, on every host.                                             |
| 8   | **It says what it can't do.** A host without desktop, previews or dictation says so, and the core and the web app go by that.                                                      | A setup with every optional part missing passes the suite.                      |

Three servers and 10,000 agents are agent defaults, not requested. One server is the same code with the number one.

## Where it stands against these promises

The first column of results is the one-server spike; the second is what is built now, run as three servers.

|                                 | Cloudflare | One-server spike                   | Now, three servers                                                    |
| ------------------------------- | ---------- | ---------------------------------- | --------------------------------------------------------------------- |
| 1 One live copy                 | yes        | only while servers replace whole   | yes: an agent's own log says who has it                               |
| 2 Nothing confirmed is lost     | yes        | yes: 0 of 1,430                    | yes: see "Trials" below                                               |
| 3 Reached by name from anywhere | yes        | no: inside one program             | yes: the whole suite goes in through a server picked at random        |
| 4 Wake-ups fire                 | yes        | on one server                      | yes: a dead server's list is taken over, its agents woken             |
| 5 Any number of servers         | yes        | no                                 | yes for more, fewer and killed; replacing one by one is not a test yet |
| 6 Rest costs nothing            | yes        | no: about 2 MB each, for good      | yes: 10,011 agents at rest, memory back to where it began             |
| 7 Secrets stay outside          | yes        | same code; E2B, Sailbox not tried  | unchanged                                                             |
| 8 Says what it can't do         | not needed | no: the core assumes Cloudflare    | not started                                                           |

## The design

### Three kinds of parts

- **Host**: where agents run. Cloudflare, or servers of our own.
- **Store**, for servers of our own: where their data lives. S3 and the like, Postgres, Rivet; a disk for one server.
- **Machines**: where agents' commands run. Cloudflare's containers, E2B, Sailbox, one's own computer.

Each says what it can do (promise 8).

### Servers of our own: by agent, not by server

Each agent has a log in the store. Its SQLite is local and answers at once; what it writes before it next waits for
the world is one numbered entry; the first writer of a number wins; and nobody is told anything before its entry is
stored. A store stays `append`, `read`, `rebase` and files.

1. **An agent's log says who holds it.** A server takes an agent by writing a claim as its next entry. Whoever held it
   before fails at its own next write and lets go of that agent alone. A server only takes an agent from one that is
   there if that one doesn't answer when asked. Nothing here goes by a clock.
2. **Any server takes any request.** If the agent is live on it, it answers. Otherwise it asks a small log per agent
   (`who/…`, a hint, never the authority) and passes the call on, or opens the agent itself when nobody has it. A
   server asked for an agent it doesn't have says who does.
3. **Calls between servers go over one connection that stays open** (`wire.ts`): 73 µs for a small call, where a
   request over HTTP each time took 434 µs. Streams, answers with a body and WebSockets pass through.
4. **Each server has a list of its own** in the store: the agents that are live on it, and those at rest that it is to
   wake. While an agent is live its wake-up time is in its own storage and in memory, so setting one costs no write of
   its own. Servers write a sign of life each second. When one falls silent, another takes over its list and wakes what
   was live there. Being wrong about who is alive costs a moment and never data, because of 1.
5. **Agents at rest are closed**, after 10 seconds without work (agent default, not requested). Their log is all of
   them. The next call or wake-up opens them on whichever server it reaches, so load spreads without anything that
   moves agents about.
6. **No file that one server owns,** and nothing besides the store: no coordinator, no queue.
7. **A reader of a log finds no gap,** whatever another server appends or folds into a base meanwhile. Every store has
   to pass a test for that (`ports.test.ts`); the first S3 and Postgres code failed it, which showed as servers that
   took each other for gone.

### The short list the core may use

The core keeps Cloudflare's names, as the `agents` SDK it builds on has them. What it uses of them is short: SQL that
answers at once, keys and values, wake-ups, open connections, calls to another object by name, work after an answer,
files, and the web app's files. That list becomes a type the core is compiled against, so that it can't come to rely
on more without a host being asked for it.

## Room for many customers

Serving customers who are strangers to each other would then be many setups on shared servers and one store, each
setup with processes of its own, so that the operating system keeps them apart and not our code. Three things keep
that open, and cost little now:

- **Every name in the store begins with the setup's name.** Adding it later would mean moving every log.
- **Which servers may hold an agent is a rule that can be set.** Today's is "any of them".
- **A server process serves one setup**, and shares nothing with another but the store.

Strangers inside one process would be a ninth promise and a change to the core, on Cloudflare as well: it has one
main owner for each setup (`OWNER`) and single objects by fixed names, such as `control` and `directory`.

## What a program costs

Memory that no other program on the machine can share, on 2 January 2027 (`node/trials/maps.sh`; one server on
Postgres, a stand-in model). Node's own code, about 60 MB, is loaded once for all programs and not counted.

|                               | Before | Host layer fixed (`node/lean.sh`) | And the server's build, on a changed copy |
| ----------------------------- | ------ | --------------------------------- | ----------------------------------------- |
| No agents yet                 | 85 MB  | 57 MB                             | 43 MB                                     |
| 88 agents in use              | 362 MB | 176 MB                            | 135 MB                                    |
| For each agent in use         | 3.1 MB | 1.35 MB                           | 1.05 MB                                   |
| 88 agents ran, all at rest    | 244 MB | 70 MB                             | 57 MB                                     |
| An agent with five tool calls | 189 ms | 190 ms                            | not measured                              |

Node alone holds 10 MB. Of what this server loads, 52% ran when agents worked (`trials/cover.sh`). So the least a
program of its own can hold is near 25 MB: Node, the code that runs, and what is in use. An agent's own data was
0.24 MB.

What was wrong, each found by measuring and fixed where the numbers say so:

| Cause                                                                                                  | Cost                                 | Fix                                                           |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------ | ------------------------------------------------------------- |
| TypeScript was compiled at every start                                                                 | 16 MB                                | built first                                                   |
| The young generation grew to 32 MB for a burst and stayed                                              | up to 28 MB                          | `--max-semi-space-size=1`; no speed lost                      |
| Freed memory stayed with the allocator                                                                 | 100 MB after 88 agents               | jemalloc with a thread that gives it back                     |
| Nothing collected what resting objects left behind                                                     | until the next burst                 | a collection when objects went to rest and nothing is at work |
| Pages and prepared statements of SQLite were kept for objects that nobody asked                        | 0.75 MB an agent                     | given back after a sweep without work (`quiet`)               |
| Timers of an object outlived it, and so did all it held                                                | 0.5 MB an agent for a minute or more | they end with it                                              |
| The server's text has 700 characters outside Latin-1, so V8 keeps two bytes for each of its 11 million | about 8 MB                           | in the build: ASCII only, minified                            |
| The model lists of every provider are read when the first agent starts                                 | 20 MB                                | in the server: only those in use                              |
| Half the code that is loaded never runs                                                                | about 10 MB                          | in the server: a part loads when first used                   |

Tried and dropped: `--lite-mode` saved 9 MB and made an agent 55% slower; giving pages back at every commit, or
statements at the end of every call, cost 10%.

The last three rows are in the server and its build, and hold on Cloudflare too; they were measured on a copy of the
build and are not done. Below Node's 10 MB a program of its own can't go: for less, setups have to share one.

## Known limits

- Each owner's list, settings and sign-ins are one object, on Cloudflare too. More servers spread agents, not that.
- The store has to be close: 30 ms away, five tool calls took 1.5 s instead of 0.2 s.
- A disk as the store means one server.
- An object with an open connection stays in memory: connections that outlive their object are not built.
- Within one server all agents share a process. A fault there pauses them until another server has them.
- A holder that was replaced can answer a question from its own copy until its next write or sign of life.
- Desktop, previews and dictation exist on Cloudflare alone until someone writes those parts.

## Not built, not known

Everything under "What changes". Calls between servers and the sharing out of agents are the hard part. What hosted
S3 or Postgres cost for each write is not measured.
