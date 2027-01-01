# What a build is trusted to do

A package runs with the permissions of the process that imports it. A login proxy can keep a token out of that process without limiting what the process can ask the proxy to do. This matters in three places: tests, releases and the machines agents use.

## Installing or updating packages

Use the Node version in `.node-version`. Run `.agents/setup` for the root and Pi client, or `npm ci --ignore-scripts` in either project. The two `.npmrc` files turn off dependency lifecycle scripts even for an automatic `npm clean-install` in Workers Builds. An explicit command such as `npm run deploy` still runs. Keep the first install script-free too: a later clean install can't undo earlier scripts. Check that build settings don't override the project files.

The two projects and both container tool manifests use npm's three-day release-age filter for new resolutions (agent default, not requested). `npm ci` installs the committed versions, not a new selection based on age. For an urgent fix, use a one-command exception for the exact version, for example `npm install --save-exact --min-release-age=0 <package>@<version>`. Check the entire lockfile diff, including transitive changes, and record why the update couldn't wait. No standing exceptions are needed.

The unit suite checks registry URLs and SHA-512 integrity fields in all four npm lockfiles. This is a check on the record, not on publisher identity or behaviour. The spec checker is a locked dev dependency. Build, deploy and maintenance scripts use installed tools from this checkout. GitHub image checks pin actions to commit IDs; update the IDs from reviewed releases.

## Images and releases

`scripts/images.mjs` tags the build context and deploys registry digests. The digest identifies the selected image. The context tag alone does not identify the versions fetched by a fresh build. See [how to refresh image inputs](image-inputs.md). When refreshing tools, compare both images with the last working release and run the full end-to-end suite against the new digests. Keep the previous digests available for compatible rollbacks.

An agent may use ordinary repositories and paired Macs. A paired Mac runs commands with its local user's permissions. A repository name or an agent's starting directory is not proof of permission to publish the service. Moving `release` triggers Workers Builds with its own login. The ancestry check in `scripts/deploy.sh` helps prevent accidental rollbacks; it does not authorise the person or program moving the branch.

## Operator controls, not installed by this checkout

- For independent release authority, give ordinary work an installation selected for ordinary repositories, without repository administration. Keep permission to update the service's protected refs and production build settings with a separate release identity. Verify the allowed actor, commit, required checks and rollback path before retiring the previous login. GitHub App tokens expiring does not revoke a Workers Builds credential.
- Keep production write access separate from test copies, analytics and ordinary reads. For temporary access, bind a grant to a specific task, operation, target and expiry outside the sandbox. Separate the deployment authority for long-lived sign-ins if running them as a dedicated service.
- Review Cloudflare Access, the identity provider's recovery options, CLI tokens, runner pairings and provider grants independently. Signing out of the page is not revocation of the others. HTTPS protects the link to Cloudflare, not the content from the Worker, an application-level forwarding proxy or the service receiving it.

## Security patch watch

`node scripts/security-notices.ts` reads all open Dependabot alerts for this repository with `gh` (using conditional `If-None-Match` ETags on single-page results so unchanged checks spend no GitHub core quota, and tolerating brief shared-quota rate limits for up to two hours before alerting — agent default, not requested), and uses `jq` for public feeds. It also watches CISA's Known Exploited Vulnerabilities catalog, Debian security announcements, Node security bulletins, Go releases, Linux Chrome stable versions and desktop announcements, and Pillow releases. These are published notices, not an inventory of every binary in a running container.

The first run reports open alerts and their CISA matches, and records the current public feeds. Later runs print changes, including newly available fixes, or a feed failure. The last successful snapshot of each feed lives in `.wrangler/security-notices/state.json`. A scheduled cloud agent runs this every 30 minutes (agent default, not requested). The schedule belongs to the agent, not to GitHub Actions or the Worker. A fresh checkout by itself doesn't turn it on.

The agent checks affected versions against `release` as well as `main`. For confirmed active exploitation affecting this deployment it alerts the deployment owner on Slack while remediation starts. For routine fixes it reviews the update, tests and releases it following `AGENTS.md`, then checks the production build and the affected images. If the fixes change an image, `npm run images -- --publish` on the reviewed candidate builds the missing digests on Cloudflare before the disposable Worker tests. For commits on `main`, `npm run release` and `npm run test:e2e` ask for that build themselves, so landing a change to `container*` on `main` is what lets it run with the registry login. A successful build alone doesn't establish which running machines have restarted. If no fix is available, check vendor mitigations and keep the advisory open.

## Perimeter telemetry watch

`node scripts/security-perimeter.ts` runs read-only Cloudflare telemetry checks with state in `.wrangler/security-perimeter/state.json`, printing nothing when clean:

- Failed Cloudflare Access logins (`accessLoginRequestsAdaptiveGroups`, `isSuccessfulLogin: 0`) since the last successful check.
- Daily production Worker volume spikes (`workersInvocationsAdaptive` for the last completed UTC day, ignoring `cloud-agents-test-*` copies), alerting at `>= 5x` rolling median and `>= 5,000` requests/day, or `>= 1,000` requests/day on a previously unseen Worker (agent defaults, not requested).
- Inbound `4xx` probe and auth-failure bursts on configured production origins (`--origin <url>` or `CLOUD_AGENTS_ORIGINS`), using Workers Observability telemetry: flags scanner paths (`/.env`, `/.git`, `/wp-login.php`, `/actuator`, etc.) and `401`/`403` surges (`>= 100` total or `>= 20` on API/proxy/webhook paths — agent defaults, not requested).
