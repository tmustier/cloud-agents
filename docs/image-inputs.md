# Refreshing container inputs

`container/` (sandbox) and `container-jobs/` (knowledge base) are independent build contexts. `scripts/images.mjs` hashes every file in each, including untracked files. Generate locks in clean directories, keeping `node_modules` and test installs outside both contexts.

## Tools

On linux/amd64 Debian trixie with Python 3.13, uv and npm (these locks used uv 0.14.0 and npm 11.21.3), edit the exact direct versions in `package.json` and the constraints in `requirements.in` inside the relevant context. From that directory:

```sh
npm install --package-lock-only --ignore-scripts --no-audit --no-fund
uv pip compile --only-binary :all: --generate-hashes --upgrade requirements.in -o requirements.txt
```

For a full npm transitive refresh, remove the old `package-lock.json` before resolving. Review and commit the input and lock diffs together. Check that npm package entries have registry URLs and integrity hashes. Both images use `npm ci` without lifecycle scripts and pip with hashed wheels only. The sandbox links the native Linux packages for pnpm and agent-browser instead of running their installers. On upgrades, check the binary paths, Pi's CLI entry point and the version probes in the Dockerfiles. GitHub's Images workflow builds both images; the sandbox needs `scripts/prepare-container.mjs` and `scripts/prepare-skills.mjs` first for a local build.

## System updates

For `debian:trixie-slim` and `node:24-trixie-slim`, run `docker buildx imagetools inspect IMAGE:TAG`. Compare the **linux/amd64** manifest digest with the same platform in [Docker Official Images](https://github.com/docker-library/repo-info/tree/master/repos) (`<image>/remote/<tag>.md`). Update every matching `FROM` line in both contexts. This also invalidates the cached apt layers. The sandbox Node and Go archive checksums come from the respective release checksums, independently of the jobs Node image.

These locks don't freeze Debian or Chrome. Fresh builds upgrade from signed Debian repositories. Chrome stable is selected by apt; the Google key is restricted to its primary fingerprint (see [Google's Linux repositories](https://www.google.com/linuxrepositories/)), allowing signing subkey rotation. `scripts/prepare-container.mjs` changes the sandbox fingerprint and invalidates the upgrade and Chrome layer on a new Chrome version. Existing images are reused until their context changes; refresh the Debian digest in both contexts to pick up new base releases.
