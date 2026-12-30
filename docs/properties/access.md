# Who may see or change what

`npm test -- test/access-` runs the fixed cases. `npm run test:properties -- access-` tries new histories. The tests use made-up accounts and values, local SQLite and stand-ins for the network and Workers runtime.

| What holds | Where |
| --- | --- |
| Each [account route](../../test/access-routes.ts) needs the right sign-in; a tab from a different account cannot act. The page gets only its subset, with origin checks on writes and sockets. A workspace reader, even an admin, gets no owner controls. A prompt carries its writer and only that conversation’s files. | [Dispatch and shared routes](../../test/access-routes.property.test.ts) |
| A role change applies to existing tokens. Editing a disabled member does not enable them. Disabling revokes even a token still being issued. An ordinary member sees only active names. A disabled member cannot reconnect a runner, even if another member has one of the same name. | [Membership model](../../test/access-members.property.test.ts) |
| Sharing changes a branch. Moving changes the entire family, including archived relatives. Project removal keeps existing access. A disabled sharer disappears; an archived share leaves the list but remains reachable by address. Pi session and machine access stay with the owner. | [Family model, list updates and direct requests](../../test/access-sharing.property.test.ts) |
| Credentials stay in the right account. Saving and listing return only the public summary. Even a broken write or hand-off keeps the submitted value out of errors and logs. | [Credential writes](../../test/access-credentials.property.test.ts) |

The other properties cover [outbound credentials and test copies](access-egress.md), [approvals, typing and one-use answers](access-approvals.md), and [sign-ins, portals and callbacks](access-signin.md).

**What failed.** Shared snapshots disagreed with streams, and status showed the owner’s outstanding actions. Some missing users and tokens caused internal errors. A disable during token creation could miss the new token. A missing parent or malformed sharing choice could fall back to workspace defaults. The JSON parser could quote a submitted secret. The tests also caught local reversals of the account switch check (`168829d8`), read-only file restrictions (`d3962545`), disabled-member edits (`5156a6cb`), whole-family moves (`39da26fc`), session adoption checks (`ec628bb7`) and the saved key summary (`9f0f5b31`).

**Limits.** The route inventory checks the literal path and method comparisons used by today’s dispatchers, not arbitrary future routing syntax. It exercises the RPCs reached from those requests, not every internal Durable Object method. This checks admission, not the lifetime of an open stream. Generated values cover the listed paths, not arbitrary third-party replies, model output or transformed copies of secrets. Real sign-ins, browser typing and end-to-end transcripts also need the live suite.
