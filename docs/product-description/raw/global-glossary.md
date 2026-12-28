# Glossary additions: global

Terms the two `global/` documents needed that [glossary.md](../glossary.md) does not have. Written in the glossary's style, for merging.

**Focus class.** What has the keyboard at the moment a key is pressed, as the page sorts it into six: *desktop* (focus is inside an agent's desktop screen; every key goes to the agent's machine), *dialog* (any dialog, bottom sheet or popover with the dialog role is open anywhere in the page, the palette and the bell's popover included), *message* (focus is in a message box that has text), *empty message* (a message box with nothing in it), *field* (any other input), *page* (anything else). The palette opens from page, empty message, message and field; the other shortcuts act only from page and empty message. The code's name is `Focus` (`web/shortcuts.ts`). The page shows nothing of this; a person meets it as "the shortcut did nothing".

**Swallowed.** A key press that the page takes for itself, so that neither the browser nor the field gets it, and then does nothing with: a shortcut pressed in a focus class that does not allow it. Different from a press the page does not intercept at all (the command is not offered on this screen), which the browser or the field handles as usual.

**Offered commands.** The commands the screen that is showing puts at the disposal of the palette and the shortcuts (`useOffered`). Only the chat offers any; they are the ⋯ menu's items for this agent in its present state, plus "New agent in *project*", "Show changed files" and "Show its desktop". Five more are always there ("New agent", "Next agent in the list", "Previous agent in the list", "Usage of all agents", "Settings: sign-ins, keys, connections and secrets"). A shortcut exists only while its command is offered.

**Said.** What a person, the agent or another agent wrote in a conversation, as the search knows it: the text of messages and answers, without tool calls, their results, thinking, children's reports or news from schedules and watches. Indexed per owner when a run ends. Not to be confused with *said through*, which is an entry number. The palette's section for it is headed "Said in".

**Device** (for notifications). One browser on one machine that has the bell on: the browser's push subscription, stored on the Worker under the owner with the time that browser's sign-in ends. A phone's installed page, a laptop's Chrome and the same laptop's Firefox are three devices. Nothing in the product lists them.

**Hint.** The one notification a device gets once its sign-in has ended, whatever happened: title "Agents", body "An agent has something for you. Sign in to see it.", opening the list. A hint does not count as having told the owner, so Slack is told as well.

**Took (a push).** The push service of the browser's maker accepted the message for a device. It says nothing about whether the device was on, showed it, or anyone saw it; the service keeps it for up to a day. When a signed-in device took a push, the owner counts as told and Slack is not used.

**Quiet renewal.** What the page does on every signed-in load on a device that has permission and a subscription: it sends the subscription to the Worker again without asking for a first notification. It refreshes the device's sign-in end and re-creates a device the Worker had forgotten.

**The bell.** The icon in the list's bar that says whether this device is notified and opens the popover to change that. Blue when on. It is a switch for one device, not a list of notifications; it never carries a count.
