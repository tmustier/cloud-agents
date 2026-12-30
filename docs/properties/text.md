# Words, mail and files

`npm test -- text-` runs the examples and generated cases below. Use `npm run test:properties -- text-` for fresh cases. The browser tests are in `test/dom/`; the others are in `test/`.

## Who said it, and what survives a cut

- `text-protocol` and `text-protocol-prompts`: a pasted delivery is still the writer's words. Copied pages, project text, names and file lists cannot insert a new sender or close their surrounding prompt tags. Removing the attached-file list leaves exactly the delivery without it, even for a file alone. A malformed thread reference cannot pick thread 1. The old readers confused pasted headers and suffixes with real ones (`e398ba12`), and prompt construction left tags open to copied text (`42b806c2`).
- `text-protocol-clipping` and `text-protocol-history`: excerpts keep whole code points and mark omissions. The full read of an old tool result is exact. SQLite counted code points while JavaScript sliced UTF-16, and `$&` in restored text expanded as a replacement pattern (`46630bee`). Notifications, previews and query results now cut on character boundaries (`4da277f0`, `bde79315`).
- `text-slack`: a message break can stand for one newline, not half an escape or emoji. Pending and resolved cards quote the same arguments within Slack's limit. A button round-trips to exactly one action, even with slashes in a label (`4174bac0`).

## What the reader sees

- `text-page-links` renders the real Markdown and React components. Full agent ids and unique short ids link in prose; ambiguous prefixes stay plain. Existing links, code, paths and longer words stay intact. Rewriting raw Markdown used to change links and code and lose message fragments (`83c7f45f`).
- `text-page` round-trips file chips by paragraph and message, including repeated names. It also checks decimal rounding, context meters and the UTC billing day. Repeated chips could trade places; 14.5% could show as 14% (`176036a9`). `text-page-search` checks prefixes, case and accents, word boundaries, typo distances and SQLite correction. Non-BMP letters used to count twice in some readers (`2b1cfc75`).
- `text-mail`, `text-mail-editor` and `text-mail-links` compare the edited card with the actual connector call or Gmail upload, including recipients, sender, thread, quote, alternatives and files. Removing To could restore a recipient; `forward` lost its first letter (`beba07bd`). Other changes recheck the original behind an edit (`12a3a3d3`), keep quoted names together (`7ee6d324`), keep editor hints out of sent mail and apostrophes in links (`cc5d2dcc`), and leave named MIME files alone (`cec14c94`). The rendered preview check is `afdf03ff`.

## Reading files

`text-files` checks byte and line cuts, blank lines, suffixes, relative paths, CSV/TSV quoting and lossless JSON formatting (`3792466a`). `text-files-pdf` checks selections and paragraph boundaries across runs, and compares concurrent reads, including short responses, with a whole download (`a7d2581c`). `text-files-office` and `text-files-selection` check Word text and permitted links, ZIP names and sizes, sparse Excel cells, uncached formulas and the original spreadsheet row quoted after a selection (`cd36ccc6`).

**Proof and limits.** Reverting the attachment preservation from `f2e284fb` failed with a single zero byte. Deliberate regressions in clipping, Slack labels, Markdown, duplicate file order, rounding, typo distance, CSV quotes, PDF spacing, Word cleanup and ZIP sizes also failed. These are code points, not grapheme clusters, and file marks distinguishable from literal text. They test the wire text, not what a model believes or Slack renders. They use jsdom, synthetic MIME and connector responses, small archives and PDF text geometry, not live mail, arbitrary Office formats, OCR or native selection gestures.
