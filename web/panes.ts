// agent-default (not a user rule): 2026-12-31 — a phone on its side is at most 445 px high, an iPhone Duo folded; the lowest screen with room for the list beside a chat is the same one open in Safari, 589 px.
/** One screen at a time, as on a phone, however it is held. CSS asks the same, word for word: test/panes.test.ts. */
export const ONE_PANE = "(width < 860px), (height < 500px)";
export const TWO_PANES = "(width >= 860px) and (height >= 500px)";
/** Room for an agent's work beside its chat, too. */
export const THREE_PANES = "(width >= 1200px) and (height >= 500px)";
