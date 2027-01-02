# Starting context

What fills an agent's context before it has done anything: the first model request, by part. The platform records it for every agent, so that nobody has to investigate why a first request is 13,000 tokens on one model and 28,000 on another.

## Where it shows

- **In the page**: a chat's menu, **Tokens and cost**, **Starting context**. One row for each kind of part; a kind with several parts opens to show them, the tools one by one.
- **For agents**: the `context_parts` view of `sessions_sql`, a row for each part of each agent's first request, with the provider's count of the whole. `GET /agents/<id>/usage` has the same as `start`.
- **In the repository**: `npm run context` counts what this checkout sends every new agent, for Claude, GPT and Gemini; `npm run context -- main` (any commit or branch) adds what changed since, by part and by tool. For seeing what a change to the prompt or to a tool's description costs before it is released.

## What is measured and what is estimated

The **total** is the provider's own count of the first request: uncached input plus cache reads and writes, from the usage of the first response. For the Antigravity CLI it is the first of the requests it lists for its first answer.

Each **part** is an estimate from its length, marked `~` in the page. The parts are what the Worker hands the provider (`src/context-parts.ts`): each section of the instructions, each tool in the shape that provider is sent it, and the first message. Counting is [contextimate](https://github.com/tmustier/pine-of-glass/tree/main/extensions/pi-contextimate)'s, through its plain-data interface (`pine-of-glass/dist/pi-contextimate/estimate.js`): characters divided by a number measured for the model's family, and for OpenAI a render of each tool as OpenAI shows it to the model.

Contextimate's numbers are for what Pi sends. The same tokenizer gives 2.5 to 3.4 characters to a token on Claude depending on the text, so the platform's own texts, which are the same for every agent, use figures measured on them (2 January 2027):

| | Claude 4.7 and later | GPT (`o200k_base`) | Gemini through Antigravity |
|---|---:|---:|---:|
| Platform instructions | 3.17 | 4.48 | 4.34 |
| Skills | 2.89 | 4.53 | 4.34 |
| Tools | 2.83 | rendered | 3.6, and 59 tokens a tool, and 229 for the list |
| Other text | 2.6 (contextimate) | 4.4 (contextimate) | 4 (contextimate) |

- Instructions and skills were each sent alone with `model-call`, less a request without them. Claude Opus 4.8, Opus 5, Fable 5, Haiku 5.5, Opus 5.6 and Fable 5.2 gave identical counts; GPT-6.3 Astra gave exactly those of `o200k_base`.
- Claude's tools were measured by a change: the 36 tools of `75a6216c` against the 22 of `9c775c11`, 17,760 characters apart as Anthropic is sent them, made the same first request 6,268 tokens smaller on Claude Opus 5.6 (`scripts/tool-choice.ts`). The same change made it 3,673 smaller on GPT-6.3 Astra, where contextimate's render needed no correction.
- Gemini's figures come from the Antigravity CLI itself, below.
- Other text (an owner's instructions, a project's AGENTS.md, a first message) differs from one owner and repository to the next and keeps contextimate's number. On Claude, this repository's AGENTS.md measures 2.82 characters to a token and pine-of-glass's 2.61; plain prose measures up to 3.4, so such a part can be overestimated by a fifth.

The parts' sum against the measured total is the check, and the live tests fail when a real agent's parts are more than a tenth from the provider's count (agent default, not requested; `test/agent.e2e.test.ts`). On 2 January 2027 that agent's parts added up to 20,097 tokens where Anthropic counted 20,425, 1.6% under, and those of three real agents were 0.6% over (Claude Opus 5.6 in this project, 29,760), 1.1% under (the same without a project, 22,513) and 0.4% under (GPT-6.3 Astra, 14,176). What the total holds beyond the parts shows as **Unattributed**: the provider's own framing (Anthropic adds a system prompt of its own when a request has tools, and a sign-in with a Claude subscription adds a line), pictures in the first message, and estimation error. When the parts add up to more than the total, the difference shows as **Overestimated**.

## The Antigravity CLI

An agent on an `antigravity/…` model runs Google's `agy` CLI, which sends a system prompt and tools of its own that nothing here can read. The platform's instructions are appended to its system prompt, and the platform's tools are offered on an MCP server, without `read`, `write`, `edit`, `bash` and `view_image`, which the CLI has its own of (`docs/antigravity/README.md`). So the parts count what the CLI is given, and **Antigravity CLI** is the total less those parts: each agent's figure is known only by that difference, and carries the estimation error of the others.

What the CLI sends by itself was measured once, on 2 January 2027, with CLI 1.6.7 and Gemini 4 Neon: fresh sessions of an unmodified `agy acp`, each asked for one word, with and without what the platform gives it.

| The CLI was given | Input tokens | More than nothing |
|---|---:|---:|
| Nothing | 11,649 | |
| Half of the instructions (9,984 characters) | 13,973 | 2,324 |
| The instructions (19,969 characters) | 16,251 | 4,602 |
| One tool | 12,214 | 565 |
| 9 tools | 17,412 | 5,763 |
| 18 tools | 20,923 | 9,274 |
| The instructions and 18 tools | 25,525 | 13,876, exactly 4,602 + 9,274 |

So the CLI's own prompt and its 17 tools (`read_file`, `write_file`, `edit_file`, `run_command`, `manage_task`, `update_steps`, `send_message`, `schedule`, `invoke_subagent`, `define_subagent`, `manage_subagents`, `search_web`, `run_workflow`, `swarm`, `ask_question`, `list_resources`, `read_resource`) are 11,649 tokens, text appended to its prompt is a token to 4.34 characters, and the three counts with tools fit 229 tokens for having an MCP server's tools at all (**List of tools** in the page), 59 for each tool and a token to 3.6 characters of its declaration. A real agent's CLI share comes out a few hundred tokens above 11,649: the CLI adds to a real session what the probe's didn't have, and the owner's instructions are counted at contextimate's 4.

The CLI has no way to count tokens without a request, and Google's terms don't allow sending its sign-in anywhere else, so this takes eight small requests from inside a Neon agent's sandbox, the one place where the CLI is signed in. A new version of the CLI may change it.
