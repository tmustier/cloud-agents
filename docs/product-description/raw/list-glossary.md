# Glossary additions: the list

Terms the list documents needed that [glossary.md](../glossary.md) does not have. Same style: the page's own wording where it has one, otherwise a plain word with the code's name in brackets.

**Head agent.** The agent at the top of a *family* as a given list shows it: the one whose parent is not in that list. A row's name, boldness, time, calendar and eye signs, status line and "Yes"/"No" buttons are the head agent's; its *mark*, *band*, filters, resting and landing label are the family's. The head is not always a *root*: a child whose parent is archived, or a shared child whose parent is not shared, is the head of its own row.

**Band** (`PLACES`, `placeOf`). One of the four positions a family can take inside its group, decided by its *mark*: needs you or failed; unread; working; everything else. Inside a band the order is by when the owner last wrote to the head agent. The page has no word for it. Not the same order as the mark's own priority, which puts working above unread.

**Resting fold.** The line at the end of a project group or of "Shared with you" that hides its *resting* families: "2 done · 1 quiet", with "Archive done" at its right when any is done. Opening it is remembered on the device per group. "Pinned" and "Archived" have none.

**Family line** (`Started`, `Below`, `startedWords`). The one-line account of the agents below an agent: "*N* agents · *N* working · *N* for you", counting every agent below at any depth, the head not included; the second and third parts are left out at zero. It appears under the head's row in the list (with a blue dot for unread and a pulsing dot for working) and at the end of the parent's conversation (with the row marks before it). The list's version leaves out archived agents; the chat's does not.

**Started line.** A line under a turn in a parent's conversation for an agent that turn started: the child's mark, name, status line and time as they are now, linking to it. Two or more are folded behind "Started *N* agents".

**Report.** A child's last answer delivered to its parent when the child's run ends, shown in the parent's conversation as a fold titled "‹name› finished" or "‹name› ended without an answer". A report wakes the parent, and the run it starts is owed to the owner.

**Behind a row** (`Behind`). What a finger uncovers by moving a row sideways: at the left a block with the word "Read" or "Unread", at the right the buttons "Pin" or "Unpin" and "Archive" or "Restore", each 84 px wide. It exists in the page only while a row is being moved or is *open*.

**Open row.** A row left resting to the left with its buttons uncovered, until one is pressed or anything else is touched. One row at a time. Not to be confused with the *open agent* (the one whose chat shows, `selected` in the code), which on a wide page has a shaded row.

**Open agent** (`selected`). The agent whose chat is on screen. Its family's row is shaded on a wide page, is *held*, is never in a *resting fold*, and forces open any fold it is inside.
