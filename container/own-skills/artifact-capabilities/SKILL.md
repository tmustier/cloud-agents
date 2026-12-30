---
name: artifact-capabilities
description: Runtime capabilities a published Claude artifact can be granted (shared database, live claude.ai connector data, uploaded files, downloads, live rooms, presence, asking Claude, self-saving pages, or desktop apps). Load before passing `capabilities` to `claude_artifact`, writing any `claude.use(...)` page code, or building a desktop app as an artifact.
---

# Artifact capabilities

Use `claude_artifact` directly to fetch the live runtime contract and this account's `claude.ai` connectors so your page matches the current service contract:

- `claude_artifact({ action: "contract" })` — fetches the live runtime-capability prompt (every capability name, declaration shape, and failure code).
- `claude_artifact({ action: "contract", capability: "db" })` — fetches the TypeScript definitions for one capability (e.g. `db`, `mcp`, `desktop`, `files`).
- `claude_artifact({ action: "connectors" })` — lists this account's `claude.ai` connectors by exact `displayName` and `url`.

Read the live contract output before writing page code, and read the `.d.ts` definitions for each capability the page uses. Both come straight from the service and take precedence over anything remembered.

## Declare and publish

- Pass the declaration as `capabilities` on `claude_artifact` `publish`, for example `{"db": {}}`. Omitting `contract` automatically pins the latest contract version.
- Do not declare `permissions` inside `capabilities`; it is part of the runtime and the service rejects it.
- On a later publish, omit `capabilities` to keep the stored declaration. Pass the full set to change it, or `{}` to clear it.
- Page code reaches a capability with `await claude.use("<name>")`. It resolves `null` where the view cannot run it, so the page must render cleanly without it.
- Declare `artifact` only when the page must save new versions of itself. In testing, publishing a page that declares `artifact` can block later updates to that same artifact even with `force: true`; to change such a page later, publish a new artifact and tell your owner.

## Connectors

A page can call only remote connectors that each viewer has connected on `claude.ai`. `action: "connectors"` lists every connector configured on the account (including ones that still need signing in or fail). Use the exact `displayName` from `connectors` as the server name and the connector's exact upstream tool name. Observe a tool once through a connected MCP client before relying on its exact name, input, and result shape.

## Desktop apps

When your owner wants a desktop app, menu bar app, floating widget, or local notifications, build an ordinary artifact with the `desktop` capability (`contract` + `capability: "desktop"` first). Return the published URL (`claude.ai/artifact/...`) and note that it is installed from the Claude desktop app's title menu (Install as app) and asks for each permission on first use and after each new published version. In testing with Claude desktop app 7.37095.0 (contract 0.2.99), `tts` and `dictation` resolved `null` and `assets.upload` hung inside the desktop app, so avoid depending on them there.
