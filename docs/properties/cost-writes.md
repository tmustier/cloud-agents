# Saving on Cost

[Generated cases](../../test/cost-writes.property.test.ts) save or remove plan prices and change alerts and idle times while one month is still loading. The other month starts with either the device’s summary or the Worker’s first answer. At each save the price and settings match the latest edits, on screen and in the summary. A late bill adds its day and agent detail without undoing those edits; a failed one leaves the edits in place. A read started afterwards can replace them, for instance after another device makes a change.

The same file checks that assigning scheduled jobs together leaves individual choices alone and that replaying an assignment counts it once. The [offline test](../../test/offline.e2e.test.ts) checks the Worker’s receipt when removing an individual choice reveals an inherited project.

Previously a successful write waited for a second request for the bill. Even a plan price remained unchanged if that request failed. Removing replay in `Question.patch` now fails with one edit: a two-minute idle time saved while a prior month’s bill is on its way.
