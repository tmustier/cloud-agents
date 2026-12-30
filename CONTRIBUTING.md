# Contributing

Contributions are welcome via pull requests against `main`.

## Prerequisites

- **Node.js `26.15.1`** — pinned in [`.node-version`](.node-version).
- **Chrome / Chromium** — optional, required for `npm run test:ui` and Chrome-based offline tests (`CHROME_PATH` overrides auto-detection).
- **Docker (Linux amd64)** — only needed if you modify `container/`, `container-jobs/`, or `container-speech/`, or deploy to Cloudflare.

## Setup

Install dependencies for both the root package and the Pi Roam client (with `--ignore-scripts`):

```sh
npm ci --ignore-scripts
npm ci --prefix clients/pi-roam --ignore-scripts
```

## Running Checks & Tests

Run these locally before opening a pull request:

```sh
npm run check          # regenerate cf types, oxfmt check, type-aware oxlint, tsc
npm test               # unit tests (Vitest)
npm run check:clients  # clients/pi-roam lint & tests
npm run check:specs    # TLA+ model checks under specs/
npm run test:offline   # full Worker + UI integration tests (no Docker or login needed)
```

For changes to the web UI (`web/`, `index.html`), also run:

```sh
npm run test:ui        # Bombadil finger-exploration property tests
```

Format code with:

```sh
npm run fmt
```

### Optional Live E2E Tests

Live end-to-end tests (`npm run test:e2e`) deploy to a real Cloudflare test Worker and call real models. Contributors do **not** need a Cloudflare account or live API keys to open a pull request — offline checks and unit/integration tests are sufficient.

## Coding Standards

See [`AGENTS.md`](AGENTS.md) for TypeScript conventions, comment guidelines, and credential-isolation rules:

- Plain TypeScript; validate untrusted input at HTTP/RPC boundaries.
- Keep credentials in `Control` and inject them in `Egress`, never inside `Agent` Durable Objects or sandboxes.
- Avoid `any`, `as unknown as`, and non-null assertions where narrowing works.
- Keep pull requests focused and add or update tests covering your changes.

## Project Stability

`cloud-agents` is under active development. Internal Durable Object APIs and CLI flags may evolve; check `npm run check:rpc` when changing Durable Object RPC methods.
