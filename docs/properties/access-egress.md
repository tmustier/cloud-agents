# Where credentials go

`test/access-egress.property.test.ts` runs the secrets API and SQLite store with generated project sets, then checks who gets each value after sharing, moving and removing overrides. A failed checkout gets global secrets only. A missing agent gets none. The API, agent instructions and export version contain no values; only environment secrets export real values.

For a family of nested domains, a child policy is accepted exactly when its destinations fit the parent's. A fake network captures what `Egress` actually sends. The matching HTTPS request gets the proxy value; changing the port, scheme, host, folder or browser context can take it away. Escaped host names are matched after URL parsing; an ambiguous encoded path outside the allowed folder gets no value. Redirects stay manual. Logs can name a credential but omit its value and the query string.

`test/access-egress-model.property.test.ts` checks that test copies spend independent allowances even under concurrent use, expiry, replacement and revocation. Only model reads and message calls consume a login. The fake provider sees the lender's sign-in, not the caller's cookies or keys; redirects and cookies do not carry the sign-in onward.

Run `npm test -- test/access-egress` or `PROPERTY_SEED=42 npm test -- test/access-egress` for another seed. Removing either the port check or the ambiguous path check from `36600670` or the failed-checkout handling from `2130cf7f` made the corresponding property fail.
