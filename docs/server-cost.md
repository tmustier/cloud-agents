# What the server costs an isolate

Every isolate that runs the Worker loads the same code: on Cloudflare each one that serves requests or holds Durable
Objects, on a host of our own each program. `npm run server:cost` measures it as workerd runs the offline build: the
files loaded before the first answer, the time of a start, and what a heap snapshot holds after a collection.

## 2 January 2027: three causes fixed

Measured on the offline build, before (`b6c4142f`) and after. Under workerd with `npm run server:cost`; on the Node host
of the `host-layer-spike` branch with its `hosts/node/trials` (Postgres, `lean.sh`'s flags, jemalloc).

| Under workerd                       | Before  | After   |
| ----------------------------------- | ------- | ------- |
| Loaded before the first answer      | 6.97 MB | 2.74 MB |
| A start                             | 350 ms  | 190 ms  |
| Heap, no agents yet                 | 25.4 MB | 10.2 MB |
| Heap, 8 agents worked               | 35.7 MB | 18.0 MB |
| Heap, 88 agents worked              | 64.0 MB | 33.4 MB |
| An agent with five tool calls       | 205 ms  | 185 ms  |

| On the Node host                           | Before  | After   |
| ------------------------------------------ | ------- | ------- |
| Its own memory, no agents yet              | 57 MB   | 39 MB   |
| Its own memory, 8 agents at rest           | 83 MB   | 59 MB   |
| Heap, 8 agents at rest                     | 53.7 MB | 36.2 MB |
| Heap, 88 agents in memory                  | 110 MB  | 64 MB   |
| The entry loads in                         | 347 ms  | 188 ms  |
| An agent with five tool calls              | 290 ms  | 272 ms  |

Of the start, 66 ms before was a megabyte that the offline inbox filled as it loaded, and so was 1 MB of each heap
before: production never had those. The times of five tool calls vary by 20 ms between runs.

The production build loads 3.13 MB before the first answer instead of 7.32 MB. Cloudflare says how long a start took it
at each deploy, and that varies twofold between deploys of the same code: over seven deploys of each to a test copy,
148 to 356 ms with a median of 185 ms before, and 146 to 237 ms with a median of 157 ms after.

What each cause held, in the heap with 8 agents at rest (Node, then workerd):

| Cause | Fix | Node | workerd |
| ----- | --- | ---- | ------- |
| V8 keeps a file's text at two bytes a character from its first one outside Latin-1; the bundle had 1,100 among 13 million | The build minifies and escapes (`vite.config.ts`), and fails for a character it has to leave | 53.7 to 43.0 MB | 35.6 to 24.8 MB |
| `src/models.ts` imported Pi's `providers/all`, which reads and flattens every provider's models as it loads, and each agent registered all forty under nine wrappers | A provider is a part of the build that loads on first use (`src/builtin-providers.ts`); an agent has those its owner is signed in to, and that of its own model | 43.0 to 38.6 MB, and 0.3 MB for each agent in memory | 24.8 to 20.2 MB |
| Parts that a few requests use were in what every isolate loads | The trials of tool descriptions, the MCP server, Antigravity's bridge, the phone-number library and the checks on a deploy load on first use; a constant is in the build once | 38.6 to 37.2 MB | 20.2 to 19.0 MB |

Escaping without minifying left 939 characters, all in comments, which the minifier drops. Full mangling of names gained
0.3 MB more than keeping the names of functions and classes, which stack traces and the `agents` package read, so they
stay.

## What is left

Emptying every function that never ran in the workload above (on a copy, by V8's coverage) took 4.6 MB off Node's heap
and 4.2 MB off workerd's: that is all that loading parts later can gain for that workload, and a real one runs more of
the code. It changed the 15 MB of code metadata on Node (7 MB under workerd) by 0.3 MB: those belong to functions that
ran, and shrink only where an isolate collects bytecode it hasn't used lately.

- **The MCP client and zod**: 0.39 MB of the 2.74 MB, and about 40 ms of Node's start, in which
  `@modelcontextprotocol/client` builds about 2,800 schemas of two versions of the protocol as it loads. `Control`
  installs the client in its lifecycle as it is constructed, so loading it later means installing it later.
- **One entry for every Durable Object class**: an isolate that only routes requests loads `Agent`, `Control` and Pi's
  loop too (1.58 MB, 0.63 MB and 0.33 MB). Cloudflare wants the classes exported by the entry.
- **In Pi**: a provider's module reads its models as it loads, so what Settings shows of all forty is a table that
  `npm run providers` writes and a test keeps current. A list of providers without their models would replace it.
- Google's list of models (18 KB) still loads at the start, for Antigravity's prices.
