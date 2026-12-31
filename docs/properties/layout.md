# What still fits on the page

`npm run test:layout` opens the [preview screens](../../test/ui/screens.ts) and extra dialogs in Chrome, without a sign-in. [Cases](../../test/ui/layout-cases.ts) vary width (320–1600 px), height, keyboard, text size and theme. [Replies](../../test/ui/layout-data.ts) include zero, one or hundreds of rows, different scripts, long words, missing names, tiny and huge costs, a five-option question, tall and wide pictures and failed reads. The [runner](../../scripts/test-layout.ts) saves failures in `.wrangler/layout` by default. With `CHECK_DIR` set, the receipt names a `test-layout-*` folder under it with that run’s failing screenshots. For example, `PROPERTY_SEED=6474 npm run test:layout -- Settings 125%` replays just the matching cases. `LAYOUT_SHOTS=path` saves successes too. A release that changes the page runs it.

## On an iPhone's side, an iPhone Duo and an iPad

Each screen is also opened once and then turned, folded and resized through [ten shapes of devices](../../test/ui/devices.ts), with what each keeps free for its camera, clock and home bar, and three screens with the keyboard up as well. `npm run test:layout -- "on devices"` runs just these, `npm run test:layout -- "on devices" focus` one screen. Add a device there and every screen is tried on it. [Nothing to read or press](../../test/ui/layout-insets.ts) may lie under those edges.

What differs between devices comes down to one thing, how many panes there are, which `web/panes.ts` says by width **and** height: one below 860 px wide or 500 px high, two from there, three from 1200 px. A phone on its side has one, as it has upright, so turning it changes no layout. `test/panes.test.ts` fails for a style or a script that asks for the edge of a layout in other words. iOS has no way for a page or a Home Screen app to keep the screen upright: it ignored `orientation` in the manifest on a simulator with iOS 27, and has no `screen.orientation.lock`.

This found two columns on a phone 402 px high, with Settings a letter wide; sheets, Search and the menu under the clock of a folded Duo; an arrow on an iPad whose tap chose the answer beside it, and cards of files that didn't hear a tap on their left half on any iPhone.

## What it checks

- [Text](../../test/ui/layout-text.ts) fits or signals there is more. [Rows](../../test/ui/layout-rows.ts) align, links match surrounding prose and percentages fit inside their rings. Empty lists and errors explain themselves; [names](../../test/ui/layout-names.ts) aren't blanks or IDs. This caught disappearing names and UUIDs on bills, long names and branches crossing edges, a clock under its marker, split switch labels and `100` touching the ring at 125%.
- [Targets](../../test/ui/layout-controls.ts) can be scrolled into reach, hit the right control and leave room for a finger. A neighbouring button took taps on an agent’s name. Narrow reports squeezed links to 22 px; a panorama made its button 11 px high. Tabs, short Focus cards, the Settings index and a project picker hid controls.
- [Contrast](../../test/ui/layout-contrast.ts) meets WCAG AA on known solid backgrounds in both themes. Faded counts, keyboard numbers, placeholders and Booked failed.

Restoring the old styles for family marks (`e69daa37`), links (`5ee447a8`), the ring (`8d3a1fa0`), filters (`5a173d8d`), thinking levels (`83073ef7`) and gallery opacity (`dd054e7e`) broke these checks. Moving subtitles into titles also fails; Chrome doesn't reproduce the WebKit subgrid bug itself.

These are measurements after the page settles, not screenshot comparisons. Text collisions are estimates within a scrolling layer. Content inside pictures and frames, mixed or animated backgrounds and intentionally dimmed previews aren't scored. Inline links, text fields, diff rows and chart columns have different target-size needs; map pins have a list alternative. Hit-testing doesn't perform the action. `test:ui` tries actions; `test:loads` watches arrivals.
