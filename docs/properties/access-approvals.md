# What an approval lets through

- [Calls and decisions](../../test/access-approvals.property.test.ts): two agents, two tasks and a changed draft share parts of a call’s identity. In any order of presses, retries, stops, messages, expiry and Control restarts, the first decision stands. Only that approved version on that connection can claim a send, once. A key alone cannot pick between calls that share it. The test uses Control’s SQLite, not a mail service.
- The same file checks that the current access level wins over stale mail catalogs and read hints, and blocked tools stay out. When a fake MCP server loses a reply, the real connector client can repeat a read but not a write.
- [Typing](../../test/access-approval-secrets.property.test.ts): a ticket works once for its agent, not after expiry, replacement or a switch to another scope. For a one-use answer the site and most recent ticket must match too. Used and superseded answers stay masked until expiry. Card numbers are masked with the same spacing accepted on entry.

These caught blocked tools treated as reads, a ticket that could follow a replacement value, and card numbers left visible with some separators. Reversing the mail read override (`0d529951`) or single-send guard (`9df84cdf`) also failed.
