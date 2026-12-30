# What Models and Cost count

`npm run test:properties -- money-usage` exercises the [Models and Cost contract](../product-description/global/models-and-cost.md).

- [Ledger](../../test/money-usage-ledger.property.test.ts). Make purchases, send cumulative snapshots in a different order, replay them and reopen the ledger on the same SQLite database. The reference counts each purchase at its first delivery, except for an older agent's initial balance. It compares every token counter and dollar for each owner, agent, model and day. `Temporal` supplies the local and UTC calendars, including time changes, leap days, year ends and part of a month.
- [History](../../test/money-usage-history.property.test.ts). A partial scan fails; a shorter scan finishes after a longer one. The next read starts at the furthest completed entry. Requests, tool calls and text lengths match a fresh count, even with gaps in entry numbers, repeated tool names and multi-part Unicode answers.
- [Models and families](../../test/money-usage.property.test.ts). Adding up each group separately gives the same tokens, cache use and cost as the report, including its copy without agent names. Generated family trees give the descendants and family head independently of the order of agents. Moving a family changes the payer of its past use, except for branches working in another project's repository. Neither its total nor its family head changes.
- [Bills](../../test/money-usage-bills.property.test.ts). Variable charges include credits but not fixed plans or covered models. Losing the agent detail preserves each day's service parts, Actions minutes and allowance usage. Assigning sources moves charges and credits together, without cancelling API prices. Day selection is inclusive in either direction. The dollar display rounds to cents without turning a small nonzero amount into zero; the share display distinguishes small positive shares from zero.

## What failed

- A purchase at 23:59 UTC on 29 February in Kathmandu appeared in March's bill. Cost was reading the local day kept for Models. The ledger now keeps both dates when they differ. Existing rows have no timestamp to reconstruct UTC from, so they keep their recorded day. A rollback to the older reader would omit the new split-day rows until the new reader returns.
- A credit alone disappeared from both the project and source tables, though it reduced the bill. A day with a net credit also said zero, and a credit of $0.001 read as `-$0.00`. The tables and day labels keep the sign; the chart still plots only positive heights.

## Checking the checks

Taking out the repository override from `8ccd5744` moved a child's charges back to its parent's project. Leaving covered rows and source names in the cache, undoing the same change's removal of that detail, exposed the generated private names. Removing the newer-cursor check in `8991f7c9` made a scan resume after entry 2 instead of 4. Each mutation failed on the first case.

These tests use cumulative, non-decreasing model counters and acyclic families. They use exactly representable fractions for sums and decimal amounts for rounding. They don't fetch provider prices, decide which sign-in paid a past charge, reproduce historical time zones, or drive the browser.
