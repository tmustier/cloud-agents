# Decisions: what the owner decided, and what agents decided for them

An agent that asks a question it could have answered costs its owner a look at their phone and itself the wait. One
that decides what its owner cared about costs a correction. Which is which differs by person and by kind of decision,
so cloud-agents keeps count, and shows each new agent how its owner has decided before.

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

## What agents are shown

The feature `track-record` ([features.md](features.md)), which is not yet in the standard list, gives an agent that
its owner started, as it starts, the counts of the four weeks before, in its instructions:

```
How your owner decided in the four weeks before you started, counted from the transcripts of all their agents, by what
the decision was about. Asked: questions that came with a recommended option, as taken as it was / changed / came back
as a question. Cards: calls on an approval card, as approved as shown / changed or sent back. Alone: what agents
decided without asking and said so afterwards, as how many / how many of those your owner objected to. The table
`decisions` of sessions_sql has each one, with their words.
- Releasing or deploying: asked 10 / 0 / 1; alone 90 / 1
- Contact with other people, and anything public: asked 13 / 9 / 2; cards 45 / 17; alone 27 / 1
```

These are counts, and what to make of them is the agent's to judge. While decisions older than a day still wait for
their reading, such as just after the record is first filled, an agent is shown none. They stay as they were when it started, so that
its instructions don't change under it. An agent that another agent started gets none: its reader is that agent. A
deployment that leaves `track-record` out of its list still keeps the record.

## What it can't tell

- Silence is counted as letting a choice stand, though the owner may not have read it.
- A model's reading of the owner's words is a reading. On 60 written answers to questions, a model and a person
  agreed for 51 on whether the recommendation stood, and for 41 on which of the three verdicts it was. The counts of
  options pressed are exact.
- Agents ask about what they are unsure of, so the share of recommendations taken among questions is not the share
  that would be taken among everything.
