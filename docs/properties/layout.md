# What still fits on the page

`npm run test:layout` opens the [preview screens](../../test/ui/screens.ts) and extra dialogs in Chrome, without a sign-in. [Cases](../../test/ui/layout-cases.ts) vary width (320–1600 px), height, keyboard, text size and theme. [Replies](../../test/ui/layout-data.ts) include zero, one or hundreds of rows, different scripts, long words, missing names, tiny and huge costs, a five-option question, tall and wide pictures and failed reads. The [runner](../../scripts/test-layout.ts) saves failures in `.wrangler/layout` by default. With `CHECK_DIR` set, the receipt names a `test-layout-*` folder under it with that run’s failing screenshots. For example, `PROPERTY_SEED=6474 npm run test:layout -- Settings 125%` replays just the matching cases. `LAYOUT_SHOTS=path` saves successes too. A release that changes the page runs it.

## On an iPhone's side, an iPhone Duo and an iPad

Each screen is also opened once and then turned, folded and resized through [ten shapes of devices](../../test/ui/devices.ts), with what each keeps free for its camera, clock and home bar, and three screens with the keyboard up as well, as is a reply on a card of Focus, empty and with more than its box holds. [The box written in, with its buttons](../../test/ui/cut-off-box.ts), is not cut off: Send once lay under the end of the card on a phone on its side. `npm run test:layout -- "on devices"` runs just these, `npm run test:layout -- "on devices" focus` one screen. Add a device there and every screen is tried on it. [Nothing to read or press](../../test/ui/layout-insets.ts) may lie under those edges.

What differs between devices comes down to one thing, how many panes there are, which `web/panes.ts` says by width **and** height: one below 860 px wide or 500 px high, two from there, three from 1200 px. A phone on its side has one, as it has upright, so turning it changes no layout. `test/panes.test.ts` fails for a style or a script that asks for the edge of a layout in other words. iOS has no way for a page or a Home Screen app to keep the screen upright: it ignored `orientation` in the manifest on a simulator with iOS 27, and has no `screen.orientation.lock`.

This found two columns on a phone 402 px high, with Settings a letter wide; sheets, Search and the menu under the clock of a folded Duo; an arrow on an iPad whose tap chose the answer beside it, and cards of files that didn't hear a tap on their left half on any iPhone.

## Above the keyboard

Thomas, 1 January 2027, of a dialog whose field lay under his iPhone's keyboard: "there should not be a situation where pulling up the keyboard obscures an input box (and perhaps there is a different / stronger statement of the UI guarantee". What the page guarantees while something is written:

1. **The surface ends above the keyboard.** The page, or the dialog, sheet, full card or Search over it, is laid out in the room that is left.
2. **What is written in is in sight**, all of a field or the line of a longer text, with nothing over it. That goes for a field that gets the focus as it appears, one pressed or stepped to with the keyboard already up, one in a live page of an agent, and after the device was turned.
3. **The rest stays in reach.** Every other field and button of that form can be scrolled there without putting the keyboard away.

`npm run test:layout -- "written in"` opens [every screen and form there is to write in](../../test/ui/written.ts), on a phone upright and on its side and on an iPad, moves each field to where the keyboard will come, taps it and [checks the three](../../test/ui/layout-writing.ts). A new form belongs in that list. `whatIsWrittenOnEndsAboveTheKeyboard` in the explorer holds the first for any order of presses. On the code of 31 December it failed for Move to a project, Rename and New project on a phone, for an email, a key and Search on an iPad; the arrow to the end of a chat lay over the fields of questions. On an iPhone simulator a field in a live page went behind the bar at the top, as the chat scrolled to its end.

How it is kept is in one place, `web/keyboard.ts`: iOS is kept from moving the page for a field, as that fights with the layout, so the page has to do all of it. It says how much room there is in `--page-height` and marks what the keyboard came for with `data-written` until the keyboard has gone; `web/page.css` lays out `dialog` and `.clear-of-edges`, in which all sheets are, by these two. A new kind of surface has to do the same.

A page of another origin in a Preview can't be asked where its field is. It gets a frame that ends above the keyboard, and has to scroll by itself.

## What it checks

- [Text](../../test/ui/layout-text.ts) fits or signals there is more. [Rows](../../test/ui/layout-rows.ts) align, links match surrounding prose and percentages fit inside their rings. Empty lists and errors explain themselves; [names](../../test/ui/layout-names.ts) aren't blanks or IDs. This caught disappearing names and UUIDs on bills, long names and branches crossing edges, a clock under its marker, split switch labels and `100` touching the ring at 125%.
- [Targets](../../test/ui/layout-controls.ts) can be scrolled into reach, hit the right control and leave room for a finger. A neighbouring button took taps on an agent’s name. Narrow reports squeezed links to 22 px; a panorama made its button 11 px high. Tabs, short Focus cards, the Settings index and a project picker hid controls.
- [Corners](../../test/ui/layout-corners.ts) that lie close together have one centre: a shape less than 8 px inside another has that one's radius less the gap, so that the gap is as wide around the corner as beside it, and up to 16 px it is not sharper than that. Further in, a thing has the corner of its kind, from the four named at the top of `web/page.css`; `test/style-values.test.ts` keeps styles to those. On 1 January 2027 what opened over the page had 6, 8, 14 or 18 px depending on who made it, and fields 8, 14 or 18.
- [Contrast](../../test/ui/layout-contrast.ts) meets WCAG AA on known solid backgrounds in both themes. Faded counts, keyboard numbers, placeholders and Booked failed.

Restoring the old styles for family marks (`e69daa37`), links (`5ee447a8`), the ring (`8d3a1fa0`), filters (`5a173d8d`), thinking levels (`83073ef7`) and gallery opacity (`dd054e7e`) broke these checks. Moving subtitles into titles also fails; Chrome doesn't reproduce the WebKit subgrid bug itself.

These are measurements after the page settles, not screenshot comparisons. Text collisions are estimates within a scrolling layer. Content inside pictures and frames, mixed or animated backgrounds and intentionally dimmed previews aren't scored. Inline links, text fields, diff rows and chart columns have different target-size needs; map pins have a list alternative. Hit-testing doesn't perform the action. `test:ui` tries actions; `test:loads` watches arrivals.
