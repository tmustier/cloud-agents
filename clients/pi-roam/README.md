# Cloud agents in Pi Roam

Two Pi Roam plugins and what they share with the rest of [cloud-agents](../../README.md). Installing this folder
(`pi-roam plugin install <path-to-cloud-agents>/clients/pi-roam`) installs both plugins.

| Folder | What it is | Uses |
| --- | --- | --- |
| [`cloud/`](cloud/README.md) | `tmustier.cloud`, the core. No screen of its own: the connection to a Worker, the Cloud machine, every agent as a Pi session, their questions and approvals as Pi's requests, the files they send, tools for Pi's agents. | Pi Roam, `shared/` |
| [`cloud-coding/`](cloud-coding/README.md) | `tmustier.cloudcoding`, how cloud agents look in Pi's coding app. Optional. | Pi Roam, `shared/`, and of `cloud/` only its contract |
| `shared/` | What an agent's row, its family, a chat and a schedule are, without Pi and without React. The Worker (`src/`), its web page (`web/`) and both plugins import it. | nothing |

A plugin of your own stands where `cloud-coding/` stands: it imports `tmustier-cloud/contract`, `/contract.web` and
`/requests`, and can do all that one does. [cloud/docs/extending.md](cloud/docs/extending.md) says how.
`test/boundaries.test.ts` keeps the three apart.

`shared/` is here, not at the repository's top, because Pi Roam builds a plugin only from files inside its own
repository folder.

```sh
npm run check     # tsc, Biome, pi-roam plugin check, for all three
npm test          # shared/test, cloud/test, cloud-coding/test and test/
npm run test:page # the page's parts in Chrome
```
