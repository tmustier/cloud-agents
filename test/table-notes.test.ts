import { expect, it } from "vite-plus/test";
import { SESSIONS_SCHEMA, SESSIONS_TABLES, TABLE_NOTES, tableNotes } from "../src/session-query.ts";

it("tells what a table's events hold in the first answer that names it", () => {
  const first = tableNotes("SELECT kind FROM App_Events WHERE kind = 'odd'", []);
  expect(first.text).toBe(`\n\n${TABLE_NOTES.app_events}`);
  expect(first.shown).toEqual(["app_events"]);
  const again = tableNotes(
    "SELECT * FROM app_events JOIN sandbox_events USING (agent_id)",
    first.shown,
  );
  expect(again.text).toBe(`\n\n${TABLE_NOTES.sandbox_events}`);
  expect(again.shown).toEqual(["app_events", "sandbox_events"]);
  expect(tableNotes("SELECT * FROM messages WHERE text LIKE '%app_eventsx%'", []).text).toBe("");
});

it("keeps the notes out of the tool's description and in the CLI's schema", () => {
  expect(SESSIONS_TABLES).not.toContain("late lift");
  expect(SESSIONS_TABLES).toContain("oomKills");
  expect(SESSIONS_SCHEMA).toContain(TABLE_NOTES.app_events);
  expect(SESSIONS_SCHEMA).toContain(TABLE_NOTES.sandbox_events);
});
