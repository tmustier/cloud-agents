# Features: what a deployment's agents can do

cloud-agents is a core and a list of features. The core is an agent and its turns, its owner's credentials kept out of
agents, messages, questions and approvals, and the API with its events. A feature is one thing agents can do on top:
report what got in their way, listen to a recording. A deployment has the features in its list, and can add its own.

This is the first cut of that split. Three features are behind it (`feedback`, `audio`, `page-use`); the rest of what agents
can do is still in `src/agent.ts` and moves one by one. A fourth, `track-record`, is written and not yet in the list.

## A feature

```ts
// src/features/feedback.ts
export const feedback = defineFeature({
  name: "feedback",
  adds: ({ target }) => ({ tools: [feedbackTool(target)] }),
});
```

`adds` answers what the feature gives one agent, in Pi Durable's own terms: `tools`, `sections` of the system prompt,
`hooks`, `wraps` and `tasks` (an extension without its name, which is the feature's). `undefined` leaves that agent
without it. It is given the agent's host (`src/features/feature.ts`):

| | |
| --- | --- |
| `agent` | its id, its owner, and the agent that started it |
| `target` | `sandbox` or `runner`: where its commands run |
| `file(path, context)` | a file on its machine |
| `pageUse(window)` | how the owner used the web page, from what it recorded ([habits.md](habits.md)) |
| `trackRecord()` | how the owner decided before this agent started, counted by kind ([decisions.md](decisions.md)) |
| `kept` | `get`, `put` and `delete` of the feature's own JSON values, kept with the agent; no other feature reads them |

A feature gets no credentials. What it needs from outside, it has the agent fetch from its machine, where the owner's
secrets are added on the way out.

## A deployment's own list

`src/features/standard.ts` is what cloud-agents comes with. To add a feature of your own, write it and a list beside
it, anywhere:

```ts
// my-features.ts
import { STANDARD } from "<cloud-agents>/src/features/standard.ts";
import { notes } from "./notes.ts";

export const FEATURES = [...STANDARD, notes];
```

and build the Worker with `CLOUD_AGENTS_FEATURES=<path>/my-features.ts` set, for `npm run dev` and for the deploy
alike. Leave a feature out of the list to go without it. The list is read when the Worker is built: changing it takes
a deploy, and every agent has the new list from its next start.

`test/features/notes.ts` is a whole feature from outside: an agent keeps notes for itself with a tool, and reads them
at the top of every request. `test/features.test.ts` runs it in an agent's harness.

## What a feature can't do yet

- Run something when no turn does (a watch, a schedule): the agent's background jobs are not behind this joint yet.
- Add a route to the API, a part to the web page or a card to Pi: those have no joint yet either. How the page behaves
  has one for choices ([habits.md](habits.md)). The Pi plugins have
  their own ([clients/pi-roam](../clients/pi-roam/README.md)).
- Load a Pi Roam plugin's agent part (`worker.ts`) as it is. That code calls Pi's server; a feature is written
  against Pi Durable and this host.
