# Glossary additions from the settings cluster

Terms met in [global/usage.md](../global/usage.md) and [global/settings.md](../global/settings.md) that the glossary does not define. Written in the glossary's style, to be merged.

**Sign-in.** Used by the product for three different things, and these documents should say which. (1) The *page's sign-in*: the person proving who they are to open the page (Cloudflare Access in the deployed product); when it runs out the page is *signed out*. (2) A *model sign-in*: the person's subscription or API key at a model provider, stored on the Worker and listed under "Models" in Settings; "Sign in", "Sign in again", "Sign out" on that screen mean this one. (3) A *connection's sign-in*: the OAuth grant or API key for an MCP service under "Connections". The page uses the bare words "Sign in" for all three: the notice button that reloads the page, the button under "Models", and "Sign in to Linear".

**Key.** A value stored by name on the Worker that agents never see: the GitHub token, and any other the person names ("slack-bot", "cloudflare-analytics"). The Worker uses a key itself or adds it to agents' requests outside their sandbox. Some names switch a feature on; the page does not list which. Not a *secret*, though both are "values that go in and are never shown again", and not an "API key" for a model, which the page files under "Models" although it is stored the same way.

**Secret.** A named value for agents' own work, for every agent or for the agents that start in one repository. Two kinds: *added to requests* (the Worker adds it as a header to HTTPS requests to named hosts; the agent can use it and cannot read it) and *in the environment* (a real environment variable the agent can read and leak). A repository's secret replaces an every-agent secret of the same name for that repository's agents.

**Connection** (the code says *connector*). An outside service agents reach through MCP as the person: five built in (Linear, Notion, Granola, Monaco, Superhuman) and any MCP server the person adds by address. Each has an access level fixed at creation: "Read only", "Ask first" (changes wait for an *approval*) or "No asking". The page says "connection" everywhere; the command line, the API and the system prompt say "connector".

**Part.** One of the six headed sections of the Settings screen: "Models", "GitHub and other keys", "Connections", "Secrets", "Projects", "Workspace". Each loads, fails and re-reads by itself.

**Risky button.** A text button in Settings that asks once more before acting: the first press turns "Remove" into an outlined "Remove?" with "Keep" beside it. Used for "Sign out", "Remove", "Disconnect" and "Disable". It has no timeout. Not the same control as the list's armed "Archive" button, which disarms after 3 seconds.

**List price.** What a model provider or Cloudflare would charge for the use at published prices, before anything a subscription or plan includes. Every cost the product shows (the chat's "Cost so far", "Tokens and cost", Usage, Slack, the CLI) is at list price; a person on a Claude subscription is not charged it. Usage also shows one figure that is not at list price: Cloudflare's "bill for this month so far", which is the $5 plan plus what went past the plan's allowances, computed by the Worker from prices written into the code.

**Account-wide.** In Usage's Project table, Cloudflare costs that belong to no agent of the reader's: the Worker's own requests, storage, builds, jobs, and other members' sandboxes.

**Recorded since.** The date this installation began keeping its ledger of use per day. Usage shows nothing from before it; the chat's "Cost so far" does, because it comes from the agent's own running total.

**Claude limits.** How much of a Claude subscription's 5-hour and weekly allowance was used when Anthropic last answered one of the person's agents, shown on Usage as "*N*% left, resets …" with "As of". Known only from those answers, so it ages while no agent runs and disappears when its window ends.

**Deployment owner** (the code says *primary*). The person named by the installation's `OWNER` setting: always an admin, cannot be disabled, and the one whose stored client secrets and Slack bot others fall back to. Distinct from *the owner* of an agent.

**Disabled.** A member who is refused at the page and the API. Their row stays in "Workspace"; their shared agents are shown to nobody but are not unshared. There is no deleting a member.
