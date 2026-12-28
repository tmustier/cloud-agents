# Glossary additions from the composing cluster

Terms used in [chat/composing.md](../chat/composing.md) and [chat/sending.md](../chat/sending.md) that the glossary does not have, in its style.

**The message box.** The field at the bottom of a chat and of the new-agent screen: "Attach files" (+), the text with its chips, and one round button that is Send or Stop. The code calls it `MessageBox`; the component library calls it a composer; the page has no visible name for it beyond its placeholder ("Message this agent", "Describe a task"). It works in two modes that the owner cannot tell apart until they press: in a chat it empties at the press and takes the text back on failure; on the new-agent screen it keeps its text and goes read-only until the agent exists.

**File chip, path chip, quote chip, line-comment chip.** The four kinds of chip a message box can hold. A *file chip* is something the owner attached (uploaded to the Worker; sent as its name in the text plus the file). A *path chip* is a file on the agent's machine picked with `@` (sent as its path in backticks; nothing is uploaded). A *quote chip* is one whole answer taken with "Quote answer" (sent as `>` lines). A *line-comment chip* is a comment on one line in Changes (sent as "On `path` line N:", the line, and the comment). File and path chips are drawn identically. A message withdrawn by Stop comes back with every chip turned to plain text, and a file chip without its file.

**Leaving.** A message between the press of Send and the Worker's answer, as the tab's storage keeps it (`leaving` in `web/draft.ts`), apart from the draft, so that a reload puts it back in the box. The page's word on screen for the same moment is "Sending…". The tab does not record whether a leaving message was delivered.

**On its way** (`sending`, `onTheirWay`). The chat screen's own list of messages it has pressed Send on: from the press until 4 seconds after the Worker's answer. A message in this list is drawn greyed with "Sending…" unless the conversation already shows a message with the same text. The list lives in the chat screen's memory and is lost when the owner leaves the chat.

**The hold.** Two different things carry the word in the code; these documents use it only for the first. (1) The 0.7 seconds after a press of Send during which the button stays a greyed Send and cannot become Stop (`SWAP_MS`, `hasJustSent`). (2) A pause on saving a draft to the Worker while a message from it is being sent (`holdDraft`), so that a late save cannot bring back a draft the Worker has just forgotten.

**Ghost.** A greyed "Sending…" bubble for a message that is not being sent: the page's own copy of a delivered message, showing because the conversation's copy has gone (withdrawn by Stop) or is older than the copy expects (a retry of a message that had arrived). Lasts at most 4 seconds. Not a word the product uses.

**Zombie draft.** A draft that was sent from one tab or device and is still in the box of another open tab, where it survives a reload and, once touched, is saved to the Worker again and adopted everywhere. Not a word the product uses.

**Routing line** (the code's "envelope"). The line the Worker puts above a message that is not the agent's owner's own, for the model to read: `[source=… author=… requester=…]`. The page strips it for display, and uses its presence or absence to decide whose message a waiting one is when Stop returns texts to the box.

**Abort.** The API's and CLI's name for what the Stop button does: end the run, withdraw waiting messages, leave everything else. The page never shows the word.
