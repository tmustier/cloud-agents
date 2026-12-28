# Glossary additions (`transcript` cluster)

Terms used in [chat/transcript.md](../chat/transcript.md) and [chat/made-things.md](../chat/made-things.md) that the glossary does not have, in its style.

**Row.** One thing drawn in a conversation. Rows are not *entries*: the page makes them from entries and from what is live, and one entry can become several rows (an entry with a sentence and two tool calls is an answer row and two call rows) or none (a tool result is joined to its call). Twelve kinds: message, answer, thought, call, picture, error, marker, report, event, and the three made by joining, *line of steps*, *made row* and folded *turn*. Only message and answer rows have an address (`#m12`, `#m12-0`). The code says "row" for the first nine (`Row`) and "shown" for all twelve (`Shown`, `Turn`).

**Waking row.** A message, report or event row. Each one starts a new *turn* for the page's folding, whether or not the agent was at rest when it arrived. A steer the agent took, a watchdog note and a child's report arrive mid-run and are waking rows all the same, which is why they split a turn (`wakes` in `chat-model.ts`).

**Line of steps.** The one row that stands for every thought and tool call between two other rows: "Ran 4 commands, read a file, made an edit, used 2 tools" with "*N* failed" in red, opening to a line per step. A single step shows as itself. The glossary's *step* is one item in it. The code says `steps`.

**Going.** Said of the line of steps that is the newest row of a *busy* agent: it shows a pulsing dot and the *current step* in place of the count ("● **Running** `npm test`"). The code's `going`. Not the same as the call's own state: a going line can name a call that has finished.

**Current step.** What a going line names: the last call that is being written, is pending or is running; if none, the last step of the line whatever its state.

**Gist.** The few words that stand for a call on its line: the first line of its `command`, `path`, `file_path`, `url`, `query` or `task` argument, whichever exists first, otherwise of its first argument. The code's `gist`.

**Call status.** One of seven words the page gives a tool call: *writing* (the model is still writing it), *pending*, *running*, *parked* (asleep until an approval, a child agent or a timer; shown as "waiting"), *done*, *failed*, *stopped* (cut off by a stop). The page shows only "failed", "stopped", "waiting" and a duration; pending, running and writing look alike. "Waiting" here is a fifth use of the word beside the four the glossary lists.

**Report.** Already in the glossary's *message* entry as "a *report* from a child"; as a row it is a grey line "*name* finished ›" or "*name* ended without an answer ›" that opens to the child's last answer or the reason. It is made only from a child's result, never from an agent's ordinary message with the same words.

**Event.** A row for news that woke or nudged the agent: from GitHub or Cloudflare (a *watch*), from a *schedule*, or from the watchdog. One grey line, "*source*: *first line*", with a time; more lines behind a fold.

**Marker.** A row where the conversation's context changed: "Earlier conversation, summarized" (a compaction; opens to the summary) or "New context" (a reset).

**Made row.** The row that holds a turn's *made things*. While the turn is open there is one after each line of steps that made something; when the turn folds they are joined into one, after "Worked for…". The code's `Made`.

**Tool picture.** A picture some tool returned to the agent (an image file it read, a screenshot), as against a picture the agent *sent* with `send_file`. Tool pictures are shown in a low strip in the made row whether or not the agent meant the owner to see them.

**Pair.** A before-and-after: two pictures or two recordings sent by one `send_file` call with `before`, shown under the call's note as "Before" and "After". The code's `Change`. Its *shape* (strip, wide, tall) decides whether the two sit side by side.

**Live object.** What the Worker sends about now, beside the entries: whether the agent is busy, the answer being written, tools and their states, messages waiting, whether it is compacting, a pending retry, why the last run failed, and the model in use. It is not part of the conversation and is not kept by the tab, apart from "busy" and the model. Everything under the rows ("Working…", the retry line, "The run ended:") and every call status but done, failed and stopped comes from it. The code's `TimelineLive`.

**At the end, away.** The reader is *at the end* while the conversation is scrolled to within 60 px of its bottom; otherwise *away*. At the end, new content keeps the view at the bottom and a finished turn folds at once; away, nothing moves and a round "Scroll to the end" button shows. The code's `atEnd` and `away`.

**Open turn.** The newest turn while it is drawn unfolded: while the agent is busy, and after that for as long as the reader stays away from the end. The code's `isOpen`.

**Shortened.** Tool arguments, results and live output over 8,000 characters reach the page as their first and last 4,000 with "… *N* characters left out …" between; "Show all of it" fetches the whole. The code says "clipped". Answers and messages are never shortened.

**Target.** The message or answer an address names with `#m…`: scrolled to the middle and outlined for as long as the address names it.
