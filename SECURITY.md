# Security Policy

## Trust Model

`cloud-agents` is designed as a self-hosted agent control plane for an individual owner or a small trusted workspace. Understanding where the boundaries lie is essential before connecting credentials:

### What the platform protects

- **Credential storage:** Model keys, OAuth tokens, connector tokens, and `--host` request secrets live in per-owner `Control` Durable Objects and are injected on outbound HTTPS requests by the stateless `Egress` Worker. They are not passed into `Agent` Durable Objects or sandbox environment variables (except explicit `--env` secrets).
- **Cloudflare deploy guard (`src/cloudflare-deploy.ts`):** When a `cloudflare-deploy` token is configured, `Egress` blocks requests targeting the live `cloud-agents` Worker, its R2 buckets, container SSH, KV values, and protected Worker content/secrets, while allowing test copies (`cloud-agents-test-*`) and other Workers in the same account. Service-repo agents can read live Worker logs and clean up inactive test copies; `test_copy_login` lends a revocable scoped `/model-proxy/` token (3 hours / 2,000 requests) rather than raw credentials.
- **Workers Builds guard (`src/egress-policy.ts`):** If `CLOUDFLARE_BUILDS_TOKEN` is stored, `Egress` restricts requests to `GET`, `HEAD`, and build retries (blocking config mutation).
- **Approval cards:** Sensitive actions (email sends on `Asks first` connectors, payment cards via `type_secret` by default, global/overwrite `keep_secret`, and Antigravity agents starting work on paired `runner:*` machines) wait for explicit owner approval tied to the exact agent, call, and arguments.
- **Untrusted web & HTML isolation:** Agent Markdown strips active content; uploaded HTML/SVG downloads with sandbox headers; live HTML cards run in sandboxed opaque-origin iframes and require trusted user interaction to populate the reply box.
- **Personal-plan models:** Workspace members other than the owner cannot prompt agents running on personal-plan OAuth models.

### What is NOT a security boundary

- **Prompt injection & untrusted code in a sandbox:** Hostile code or a prompt-injected agent inside a sandbox can _use_ any credential injected by `Egress` for that sandbox, read `--env` secrets, read attached Chrome profiles, read Antigravity sign-in files, and read form values while Chrome holds them during `type_secret`. Use fine-grained repository-scoped GitHub tokens, low-limit payment cards, and keep `Ask me each time` enabled on cards.
- **Repository `.agents/setup` hooks:** Starting an agent in a repository executes `.agents/setup` and `.agents/resume` automatically. Do not run untrusted repositories (or strangers' pull requests) inside sandboxes that hold production release credentials.
- **One Cloudflare account with other Workers:** If you grant `cloudflare-deploy`, run `cloud-agents` in a dedicated Cloudflare account so sandboxes cannot modify unrelated production Workers.
- **Paired runners (`runner:<id>`):** Runners execute directly on the paired machine as your local OS user and do not enforce `allowedDomains`.
- **Sharing an agent with `prompt`:** A member with `prompt` access operates that agent with the owner's credentials, tools, money, and transcript query access (`sessions_sql`).
- **`workers.dev` bootstrap token:** The `workers.dev` origin bypasses Cloudflare Access by design and relies solely on `API_TOKEN`. Always generate a random 32-byte token (`openssl rand -hex 32`) and treat it as root admin access.
- **`ACCESS_EMAILS`:** Any email listed in `ACCESS_EMAILS` that is not mapped to a workspace member authenticates as the primary admin owner.
- **Third-party MCP servers:** Whether a tool is classified as read-only for `Read only` or `Asks first` modes relies in part on the MCP server's own tool annotations and naming. Connect only MCP servers you trust.

## Supported Versions

Security fixes are applied to the latest commit on `main`. Older commits and forks are not backported.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Report vulnerabilities privately through GitHub's **Security Advisories** ("Report a vulnerability" in the repository's Security tab). Include:

- A description of the issue and the affected files or endpoints.
- Steps to reproduce (an offline reproduction against `npm run dev:offline` is ideal).
- Your assessment of the impact and any suggested fix.

Expect an acknowledgement within 7 days and a follow-up plan once reproduced.
