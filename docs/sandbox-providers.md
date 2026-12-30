# Choosing a sandbox

A target answers **whose machine**. `runner:<id>` is still the owner's own machine: the runner supplies Pi's execution environment and owns its files, sign-ins and lifetime. `sandbox` means a managed Linux machine. A provider answers **who runs it**. Changing provider doesn't change what a bash call, a file edit or a terminal means.

## The seam

`Agent` uses `Sandbox` as before. `Sandbox` owns the first-use lock, active calls and idle alarm, owner and busy-program holds, lasting commands, terminal sessions, project setup, and rotating `/workspace` archives in R2. Its Pi client talks to `pi-env serve` over byte streams. A new provider implements a machine, not a new set of tools:

- Start or reconnect, report whether the machine is up, bound its lifetime even if the Worker disappears, and stop it. An idle stop can pause instead of destroy; an explicit stop discards the machine. A resumed machine keeps its processes and skips cold restore. A missing machine gets the same replacement notice and R2 recovery as today.
- Run an argument vector in a directory with an environment, streaming stdin, stdout, stderr, exit and cancellation. This carries Pi, scripts and backups. Optional port forwarding carries desktop and preview traffic.
- Describe its image, sizes, network and idle behaviour. Cloudflare maps sizes to container instances, binds Egress before boot, installs its CA, watches container exit and can cache snapshots. Snapshots are optional, tied to the provider and image; R2 remains the portable backup. A provider prices its own usage; the shared event log records starts, samples and stops. External estimates belong alongside, not inside, the Cloudflare bill.

## How to switch

**Settings → Sandbox** sets the default for new agents. To override it, use **Sandbox** when creating an agent. `cloud-agents sandbox-provider [cloudflare|e2b|sailbox]` reads or sets the default; `cloud-agents start --sandbox-provider sailbox "..."` picks one for a task. The HTTP equivalents are `GET /sandbox-provider`, `PUT /sandbox-provider` with `{"provider":"sailbox"}` and `POST /agents` with `sandboxProvider` alongside `task`. Child agents can choose in `agent_start` too.

The owner default starts at Cloudflare. Registration stores the resolved choice; old records still mean Cloudflare. A retry, a deploy or a settings change doesn't move existing work. Runners don't use a sandbox provider. If E2B or Sailbox is the default but a setup needs Cloudflare (Chrome profile, routed network or Antigravity), or the configured provider has no key, that new agent gets Cloudflare. An explicit incompatible choice gives an error. A startup failure doesn't move the agent elsewhere.

**Cloudflare** keeps the full managed image, outbound policy, delegated credentials, knowledge base, desktop, browser profiles and ports. **E2B** and **Sailbox** support files, bash, Pi, terminals, R2, memory-preserving idle pause, proxied HTTP(S), domain lists, request and environment secrets, GitHub repositories and the knowledge base. Existing E2B agents created with the earlier offline version stay offline. Choose Cloudflare for built-in skills, desktop, profiles, previews, paired-runner routing or Antigravity. Programs that ignore HTTP proxy settings have no direct internet in either. The E2B base image is different too: in December 2026 it had Git, gh, curl, Python 3.11 and Node 20, but no ripgrep. Some repositories, including this one, need a newer Node. Worker-side tools and the model still run outside the guest. The picker shows these limits before starting. A fresh E2B base image gets pi-env over stdin and installs a zstd shim and the kb launcher. A lease bounds running time if the Worker disappears. Explicit stop discards the VM; the next command restores the workspace, not RAM. Cost shows an estimate for active CPU and memory allocation, not the provider invoice.

Add an E2B API key in **Settings → Platform keys** or with `cloud-agents creds key e2b`. Control can also use an existing global request secret `E2B_API_KEY` scoped to `api.e2b.dev`, header `X-API-Key: {secret}`. The dedicated platform key takes precedence and isn't a guest request secret. Only Control and the stateless Egress Worker handle the account key and envd access token. The Agent stores a machine ID and lease, not either credential. The opt-in `SUITE=e2b-live node_modules/.bin/vp test run --test-timeout=180000` uses a real, billable E2B machine and a local `E2B_API_KEY`.

## Sailbox

Add a Sail API key in **Settings → Platform keys** or with `cloud-agents creds key sailbox`. No template build is needed. The service's original benchmark credential (`SAIL_API_KEY` scoped to `tmustier/cloud-agents` with bearer authentication on both Sail API hosts) moves to this key. That credential no longer authorizes shell requests to manage other machines. Control binds each agent ID to its own Sailbox ID; Egress authenticates management, command and file calls. Neither the Agent nor the guest receives the key.

The `cloud-agents-runtime` app uses Sail’s Devbox image, with Git, gh, Node 24, Python 3.11 and ripgrep when tested. It starts at 2 vCPUs and 2 GiB RAM, with the same 3, 4 and 6 GiB memory upgrades as E2B and a 16 GiB state disk (agent defaults, not requested). Sail forbids direct network access. Idle agents use `sleep` to retain memory and files. Provider autosleep remains active if the Worker disappears. Seven days of inactivity discard the machine (agent default, not requested); the next command restores the saved workspace. An explicit stop discards it immediately.

[Sail charges for usage](https://docs.sailresearch.com/sailboxes-pricing), not the configured limits. The bill includes used CPU time, RAM including file cache and local disk while running. Sleeping time is free. Cost shows metered usage, which can lag by several minutes.

## E2B machine sizes

Run `node scripts/e2b-templates.mjs` once per E2B account with its `E2B_API_KEY` available (a request secret works too). This builds or refreshes four private templates from E2B’s `base`, without additional layers. Egress checks that the selected template is private, ready and correctly sized before creating by ID. A new account needs these builds even if another account has templates with the same names.

E2B uses two vCPUs and the same memory choices as Cloudflare: 2 GiB to start, then 3, 4 or 6 GiB according to agent and project history. Disk is fixed. A paused VM keeps its RAM unless it needs more and its workspace has been saved; in that case the replacement restores `/workspace`, not running processes. At [E2B list prices](https://e2b.dev/pricing), these sizes cost $0.1332, $0.1494, $0.1656 and $0.198 per active hour. Estimates use the actual allocation returned by E2B.

## Portable networking

`MachineNetwork` supplies the same agent-scoped Egress binding, route and domain policy to every machine. Cloudflare intercepts at the host. E2B and Sailbox keep direct internet and public traffic disabled at the provider boundary. A local HTTP(S) proxy on loopback uses its own guest CA. Git, gh and curl reach it through their environment. The proxy sends HTTP messages over a private, bidirectional process stream, not a public port. Bypassing the proxy does not bypass policy.

The stateless Worker starts the proxy via the provider's process API. `guestTunnel` validates the frames, rebuilds each HTTP request and sends it through the existing Egress handler. That handler takes the agent identity from the Worker binding, checks domains and injects credentials on the upstream hop. Redirects return to the client and each hop is checked anew. The Agent gets a stream that reports whether the proxy is still alive, not the traffic. This keeps even the environment-secret download between Egress and the guest. The knowledge base takes a separate route: `Sandbox` streams the published snapshot from R2 and mounts it in the guest. E2B stages four ranges of one version in parallel, checks every length and installs the finished image under the same lock as Cloudflare. Sailbox streams the same object over its authenticated file API and mounts the verified-length image read-only with squashfuse. An unchanged snapshot is reused on resume. Pausing tears down the proxy stream; the next start reopens it with the same guest CA.

Another provider can implement the same process interface and reuse the guest proxy and tunnel. Ports can use a separate stream or authenticated provider forwarding. Desktop and profiles also need a compatible image.
