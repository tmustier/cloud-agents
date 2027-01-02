# Decisions: what the owner decided, and what agents decided for them

An agent that asks a question it could have answered costs its owner a look at their phone and itself the wait. One
that decides what its owner cared about costs a correction. Which is which differs by person and by kind of decision,
so cloud-agents keeps a record of each, and a text about how the owner decides, which new agents read.

## The record

`decisions` is a table of each owner's `Sessions` database, beside the transcripts it is made from (`src/decisions.ts`).
It has a row for each:

- **question** asked with `ask_owner`, with the option the agent recommended and how it was answered: with that
  option, with another, in the owner's own words, by a message instead, or not at all;
- **approval**: a call that waited on an approval card, such as an email, and whether it was approved as shown, edited,
  sent back with a reason, or left;
- **choice made alone**: each item an agent listed under “Chose for you” in an answer its owner reads, with what the
  owner wrote next in that conversation, if anything, within 6 hours and before the agent's next choices.

Questions and choices are read from the transcripts as `Sessions` copies them, also those it copied before the table
existed. Approvals come from `Control`, which holds the cards.

A row's `verdict` says what became of the recommendation, the call or the choice: it `stood`, was `changed`, or was
`questioned` (the owner asked back or pushed back without deciding). Where a button was pressed, that is known at
once. Where the owner wrote, a model reads their words (`src/decision-reader.ts`), 40 decisions to a request, and
also says what each decision was about: its `kind`, one of twelve (`KINDS` in `src/decisions.ts`), such as releasing,
a design, money, or contact with other people. The model is one the owner is signed in to, the same as sorts what they
say into threads. A choice nobody wrote about within two days is taken to have stood.

`cloud-agents sql` and `sessions_sql` query the table like any other:

```sql
SELECT kind, way, verdict, COUNT(*) FROM decisions WHERE verdict IS NOT NULL GROUP BY 1, 2, 3
```

## What agents read

Counts of that table say how often an owner pushes back, and not why. So what agents read is a text
(`src/how-owner-decides.ts`): observations of how the owner decides, each with their own words quoted, such as

```
- **Finish it.** "you should merge and do things to conclusion", "we should release by default".
```

Each agent gets it as it starts, in a section of its own after the owner's instructions, under a line that says what
it is: observations that the owner approved, and not rules. It stays as it was then, so that an agent's instructions
don't change under it. While there is no text, agents read nothing.

The owner reads and rewrites the text in Settings, under How you decide. An agent changes it with the tool
`how_owner_decides`, one edit at a time: text to add, to replace or to remove. Such a call waits on an approval card
that shows exactly those edits, and is saved once the owner approves; they can answer with what to change instead. An
edit whose old text is no longer there fails, so a card made before the owner rewrote the text changes nothing.

Once a week, while the owner leaves that on, an agent is started to bring the text up to date. It reads what the
owner wrote to their agents that week and the decisions above, earlier proposals for the text among them, and
proposes edits or says that there are none. Its brief is `weeklyTask` in the same file. The first such agent starts a
week after the text was first kept. To draft a first text, ask any agent for one: it has the same tool.

A deployment that leaves `how-owner-decides` out of its features ([features.md](features.md)) has no such tool; the
record and a text its owner wrote are kept all the same.

## What it can't tell

- Silence is counted as letting a choice stand, though the owner may not have read it.
- A model's reading of the owner's words is a reading. On 60 written answers to questions, a model and a person
  agreed for 51 on whether the recommendation stood, and for 41 on which of the three verdicts it was. Which option
  was pressed is exact.
- Agents ask about what they are unsure of, so the share of recommendations taken among questions is not the share
  that would be taken among everything.
