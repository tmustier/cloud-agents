import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vite-plus/test";
import { matchOf, saidIn, SaidIndex } from "../src/said.ts";
import { lettersApart } from "../src/search-words.ts";
import type { Sql } from "../src/sql.ts";
import type { TimelineEntry } from "../src/timeline.ts";
import { env } from "./input-request.ts";
import { nodeSql } from "./node-sql.ts";
import { Directory, nodeState } from "./node-worker.ts";

const entry = (id: number, over: Partial<TimelineEntry> & { text?: string }): TimelineEntry => {
  const { text = "", ...rest } = over;
  return { id, role: "user", at: id * 1000, parts: [{ type: "text", text }], ...rest };
};

describe("what was said", () => {
  it("is what people and agents wrote, without what a tool or another conversation has", () => {
    const said = saidIn([
      entry(1, { text: "Fix the login", source: "user" }),
      entry(2, {
        role: "assistant",
        parts: [
          { type: "thinking", text: "Hmm" },
          { type: "text", text: "It was the cookie." },
          { type: "tool_call", callId: "c", name: "bash", arguments: { command: "ls" } },
        ],
      }),
      entry(3, {
        role: "tool",
        parts: [{ type: "tool_result", callId: "c", name: "bash", text: "a b", isError: false }],
      }),
      entry(4, {
        text: "[source=agent author=Boss requester=x]\n\nAlso the logout",
        source: "agent",
      }),
      entry(5, {
        text: 'Child agent "x" (y) finished operation z:\n\nDone',
        source: "child_result",
      }),
      entry(6, { text: "Check the site", source: "schedule" }),
      entry(7, { role: "summary", text: "Earlier" }),
      entry(8, { role: "assistant", parts: [] }),
    ]);
    expect(said.map(({ entry: id, part, text }) => [id, part, text])).toEqual([
      [1, undefined, "Fix the login"],
      [2, 1, "It was the cookie."],
      [4, undefined, "Also the logout"],
    ]);
  });
});

describe("searching", () => {
  const index = new SaidIndex(nodeSql());
  const say = (agentId: string, id: number, text: string) =>
    index.add(agentId, [{ entry: id, at: id, part: 0, text }]);
  say("one", 1, "Deploying the release branch to Cloudflare");
  say("one", 2, "Nothing here");
  say("one", 3, "The release was deployed again");
  say(
    "two",
    4,
    `We changed src/agent.ts and said "it's fine" ${"filler ".repeat(100)}release deploy`,
  );
  say("three", 5, "Un café près de la gare");

  const agents = (text: string) => index.search(text).found.map(({ agentId }) => agentId);

  it("finds each agent once, at its newest message with every word or its start", () => {
    const { found } = index.search("deplo release");
    expect(found.map(({ agentId, row }) => [agentId, row])).toEqual([
      ["one", "3-0"],
      ["two", "4-0"],
    ]);
    expect(found[0]?.excerpt).toEqual(["The ", "release", " was ", "deployed", " again"]);
    expect(found[1]?.excerpt[0]?.startsWith("…")).toBe(true);
  });

  it("takes paths, accents and signs as they come", () => {
    expect(agents("src/agent.ts")).toEqual(["two"]);
    expect(agents("cafe")).toEqual(["three"]);
    expect(agents(`"it's fine"`)).toEqual(["two"]);
    expect(agents("NOT OR near( * ^ release:")).toEqual([]);
    expect(agents(" — * ")).toEqual([]);
    expect(matchOf("  ")).toBeUndefined();
  });

  it("counts a message sent twice once", () => {
    say("one", 3, "The release was deployed again");
    expect(index.search("again").found).toHaveLength(1);
  });
});

const entries = ({ said }: ReturnType<SaidIndex["since"]>) => said.map(([, , entry]) => entry);

describe("what a device keeps", () => {
  const index = new SaidIndex(nodeSql());
  const say = (agentId: string, entry: number, isOwn: boolean) =>
    index.add(agentId, [{ entry, at: entry, text: `Message ${entry}` }], isOwn);
  say("own", 1, true);
  say("helper", 2, false);
  say("own", 3, true);
  say("other", 4, true);

  it("is what was said in the owner's threads, in pages, and then what is new", () => {
    expect(index.since()).toEqual({
      said: [
        [1, "own", 1, null, 1, "Message 1"],
        [3, "own", 3, null, 3, "Message 3"],
        [4, "other", 4, null, 4, "Message 4"],
      ],
      more: false,
    });
    const first = index.since(undefined, 1000, 10);
    expect([entries(first), first.more]).toEqual([[1, 3], true]);
    expect(entries(index.since(3))).toEqual([4]);
    expect(index.since(4)).toEqual({ said: [], more: false });
  });

  it("begins with the newest when there is more than it has room for", () => {
    expect(entries(index.since(undefined, 20))).toEqual([3, 4]);
    expect(entries(index.since(undefined, 1))).toEqual([]);
  });

  it("backfills ownership for saidKnownSince and keeps said_own in sync", () => {
    const directory = new Directory(nodeState("directory-since"), env);
    directory.addSaid("root-a", [{ entry: 1, at: 10, text: "alpha message" }]);
    directory.addSaid("child-a", [{ entry: 1, at: 20, text: "beta message" }]);
    expect(directory.saidKnownSince()).toBeUndefined();

    const backfilled = directory.saidSince(undefined, ["root-a"]);
    expect(backfilled.said.map((row) => row[1])).toEqual(["root-a"]);

    const known = directory.saidKnownSince();
    expect(known).toEqual(backfilled);

    directory.addSaid("root-b", [{ entry: 1, at: 30, text: "gamma message" }], true);
    const delta = directory.saidKnownSince(backfilled.said.at(-1)?.[0]);
    expect(delta?.said.map((row) => row[1])).toEqual(["root-b"]);
  });
});

describe("ranking", () => {
  const index = new SaidIndex(nodeSql());
  const now = Date.now();
  const HOUR = 3_600_000;
  const say = (agentId: string, messages: ReadonlyArray<string>, hoursAgo = 1) =>
    index.add(
      agentId,
      messages.map((text, entry) => ({ entry, at: now - hoursAgo * HOUR, text })),
    );
  const filler = Array.from({ length: 30 }, () => "Unrelated work");
  say("about", ["Swiping is broken", "Looking", ...filler], 5);
  say("mentions", ["Fix the bill", ...filler, "The swipe moved"]);
  say("helper", ["Test each swipe", "The swipe works"]);
  say("apart", ["The kettle leaks", "It was the gasket"]);
  say("old", ["The harbour ferry"], 24 * 60);
  say("new", ["The harbour ferry"], 24);
  say("letters", ["keyboard", "keyboard", "keyboard"]);
  const own = ["about", "mentions", "apart", "old", "new", "letters"];
  const ids = (text: string) => index.search(text, own).found.map(({ agentId }) => agentId);

  it("puts a conversation about it first, then ones that mention it, then those of helpers", () => {
    expect(ids("swipe")).toEqual(["about", "mentions", "helper"]);
    expect(ids("swipes")).toEqual(["about", "mentions", "helper"]);
    expect(ids("swiping")).toEqual(["about", "mentions", "helper"]);
  });

  it("puts the newer of two alike first", () => {
    expect(ids("harbour ferry")).toEqual(["new", "old"]);
  });

  it("finds a thread whose messages have the words between them", () => {
    expect(ids("kettle gasket")).toEqual(["apart"]);
    expect(ids("kettle keyboard")).toEqual([]);
  });

  it("corrects a word that nobody said, and says so", () => {
    const search = index.search("keybaord", own, true);
    expect(search.corrected).toBe("keyboard");
    expect(search.found.map(({ agentId }) => agentId)).toEqual(["letters"]);
    expect(index.search("keybaord", own)).toEqual({ found: [] });
    expect(index.search("zzzzzz", own, true)).toEqual({ found: [] });
  });

  it("leaves a lone letter to names", () => {
    expect(ids("k")).toEqual([]);
    expect(ids("k keyboard")).toEqual(["letters"]);
  });
});

function countingSql(database = new DatabaseSync(":memory:")) {
  const base = nodeSql(database);
  const queries: Array<string> = [];
  const sql: Sql = {
    exec<Row extends Record<string, SqlStorageValue>>(
      query: string,
      ...bindings: Array<string | number | null | ArrayBuffer>
    ) {
      queries.push(query);
      return base.exec<Row>(query, ...bindings);
    },
  };
  return { sql, queries, database };
}

describe("stored ownership", () => {
  it("migrates legacy said_agents without is_own and backfills cleanly", () => {
    const { sql, queries, database } = countingSql();
    database.exec(`CREATE TABLE said (
      id INTEGER PRIMARY KEY, agent_id TEXT NOT NULL, entry INTEGER NOT NULL, at INTEGER NOT NULL,
      part INTEGER, text TEXT NOT NULL, UNIQUE (agent_id, entry))`);
    database.exec(`CREATE TABLE said_agents (
      agent_id TEXT PRIMARY KEY, count INTEGER NOT NULL, first_entry INTEGER NOT NULL) WITHOUT ROWID`);
    database.exec(
      "CREATE VIRTUAL TABLE said_words USING fts5(text, content='said', content_rowid='id')",
    );
    database.exec(
      "INSERT INTO said (id, agent_id, entry, at, text) VALUES (1, 'root', 1, 10, 'kettle'), (2, 'root', 2, 20, 'gasket'), (3, 'child', 1, 30, 'kettle')",
    );
    database.exec(
      "INSERT INTO said_words (rowid, text) VALUES (1, 'kettle'), (2, 'gasket'), (3, 'kettle')",
    );
    database.exec(
      "INSERT INTO said_agents (agent_id, count, first_entry) VALUES ('root', 2, 1), ('child', 1, 1)",
    );

    const index = new SaidIndex(sql);
    expect(index.allOwnKnown()).toBe(false);

    index.setOwn(["root"]);
    expect(index.allOwnKnown()).toBe(true);

    queries.length = 0;
    expect(index.search("kettle").found.map(({ agentId }) => agentId)).toEqual(["root", "child"]);
    expect(index.search("kettle gasket").found.map(({ agentId }) => agentId)).toEqual(["root"]);
    expect(queries.some((query) => query.includes("json_each"))).toBe(true);
    const togetherQueries = queries.filter((query) => query.includes("WITH matched"));
    expect(togetherQueries.every((query) => !query.includes("json_each"))).toBe(true);

    index.add("root", [{ entry: 3, at: 40, text: "more kettle notes" }]);
    expect(index.allOwnKnown()).toBe(true);

    index.add("brand-new", [{ entry: 1, at: 50, text: "kettle" }]);
    expect(index.allOwnKnown()).toBe(false);
    index.add("brand-new", [], false);
    expect(index.allOwnKnown()).toBe(true);
  });

  it("lets Directory serve known searches without threadIds once backfilled", () => {
    const directory = new Directory(nodeState("directory"), env);
    expect(directory.searchKnownThreads("kettle", false)).toEqual({ found: [] });

    directory.addSaid("root", [
      { entry: 1, at: 10, text: "kettle" },
      { entry: 2, at: 20, text: "gasket" },
    ]);
    directory.addSaid("child", [
      { entry: 1, at: 30, text: "kettle" },
      { entry: 2, at: 40, text: "gasket" },
    ]);
    expect(directory.searchKnownThreads("kettle", false)).toBeUndefined();

    const first = directory.searchThreads("kettle", ["root"], false);
    expect(first.found.map(({ agentId }) => agentId)).toEqual(["root", "child"]);

    const second = directory.searchKnownThreads("kettle", false);
    expect(second).toEqual(first);
    expect(
      directory.searchKnownThreads("kettle gasket", false)?.found.map((f) => f.agentId),
    ).toEqual(["root"]);

    directory.addSaid("root-two", [{ entry: 1, at: 50, text: "kettle" }], true);
    expect(directory.searchKnownThreads("kettle", false)?.found.map((f) => f.agentId)).toEqual([
      "root-two",
      "root",
      "child",
    ]);
  });
});

describe("bounded #apart and cached #likely", () => {
  it("picks the highest-ranked message per agent in #apart and respects the 30-agent cap", () => {
    const index = new SaidIndex(nodeSql());
    const filler = "unrelated ".repeat(20);
    index.add(
      "a1",
      [
        { entry: 1, at: 1, text: `kettle ${filler}` },
        { entry: 2, at: 2, text: "kettle kettle" },
        { entry: 3, at: 3, text: `gasket ${filler}` },
      ],
      true,
    );
    index.add(
      "a2",
      [
        { entry: 1, at: 1, text: `gasket ${filler}` },
        { entry: 2, at: 2, text: `kettle ${filler}` },
        { entry: 3, at: 3, text: "gasket gasket gasket" },
      ],
      true,
    );
    index.add(
      "helper",
      [
        { entry: 1, at: 1, text: "kettle kettle kettle" },
        { entry: 2, at: 2, text: "gasket gasket gasket" },
      ],
      false,
    );

    const { found } = index.search("kettle gasket");
    expect(found.map(({ agentId, row }) => [agentId, row])).toEqual([
      ["a2", "3"],
      ["a1", "2"],
    ]);

    for (let i = 0; i < 45; i++) {
      index.add(
        `bulk-${i}`,
        [
          { entry: 1, at: 100 + i, text: "lantern" },
          { entry: 2, at: 200 + i, text: "compass" },
        ],
        true,
      );
    }
    expect(index.search("lantern compass").found).toHaveLength(30);
  });

  it("matches exact SQL vocabulary ranking across lengths and invalidates cache on add", () => {
    const { sql, queries, database } = countingSql();
    const index = new SaidIndex(sql);

    const words: Array<[string, number]> = [
      ["plan", 4],
      ["plans", 12],
      ["plant", 6],
      ["planet", 5],
      ["keyboard", 10],
      ["keyboards", 20],
      ["keycards", 8],
      ["deployments", 15],
      ["deployment", 7],
      ["abcdefgh", 4],
      ["abcdefg", 9],
      ["abcdefghi", 11],
      ["abcdefghij", 14],
    ];
    let entryId = 1;
    for (const [term, count] of words) {
      index.add(
        `agent-${term}`,
        Array.from({ length: count }, () => ({ entry: entryId++, at: entryId, text: term })),
        true,
      );
    }

    const sqlLikely = (word: string): string | undefined => {
      const length = Array.from(word).length;
      if (length < 4 || !/^\p{L}+$/u.test(word)) {
        return undefined;
      }
      let most = length < 8 ? 1 : 2;
      let likely: string | undefined;
      const rows = nodeSql(database)
        .exec<{ term: string }>(
          `SELECT term FROM said_vocabulary
           WHERE LENGTH(term) BETWEEN ? AND ? AND doc >= 3 ORDER BY doc DESC`,
          length - most,
          length + most,
        )
        .toArray();
      for (const { term } of rows) {
        const apart = lettersApart(word, term, most);
        if (apart <= most) {
          likely = term;
          if (apart === 1) {
            break;
          }
          most = apart - 1;
        }
      }
      return likely;
    };

    const typos = [
      "plam",
      "planz",
      "plann",
      "keybaord",
      "keybaords",
      "keybords",
      "deploymnet",
      "deploymnts",
      "abxdefgh",
      "abxyefgh",
      "zzzzzzzz",
    ];
    queries.length = 0;
    for (const typo of typos) {
      expect(index.search(typo, undefined, true).corrected).toBe(sqlLikely(typo));
    }
    const vocabQueries = queries.filter((query) => query.includes("said_vocabulary"));
    expect(vocabQueries).toHaveLength(1);

    expect(index.search("zylophon", undefined, true).corrected).toBeUndefined();
    index.add(
      "music",
      [1, 2, 3].map((entry) => ({ entry, at: entry, text: "xylophone" })),
      true,
    );
    expect(index.search("zylophon", undefined, true).corrected).toBe("xylophone");
  });

  it("handles multi-word #apart and cached #likely efficiently across 300 agents", () => {
    const { sql, queries } = countingSql();
    const index = new SaidIndex(sql);
    for (let i = 0; i < 300; i++) {
      const isOwn = i < 200;
      const messages = Array.from({ length: 15 }, (_, m) => ({
        entry: m + 1,
        at: i * 100 + m,
        text:
          m === 0
            ? `anchor topic${i % 20} quarterly review`
            : m === 1
              ? `beacon metric${i % 20} telemetry pipeline`
              : `anchor beacon filler word${(i * 15 + m) % 400}`,
      }));
      index.add(`agent-${i}`, messages, isOwn);
    }

    const apartStart = performance.now();
    const apartResult = index.search("quarterly telemetry");
    const apartMs = performance.now() - apartStart;
    expect(apartResult.found).toHaveLength(30);
    expect(apartMs).toBeLessThan(2000);

    expect(index.search("quaterly", undefined, true).corrected).toBe("quarterly");
    queries.length = 0;
    const likelyStart = performance.now();
    for (let i = 0; i < 20; i++) {
      expect(index.search("telemetri", undefined, true).corrected).toBe("telemetry");
    }
    const likelyMs = performance.now() - likelyStart;
    expect(queries.filter((query) => query.includes("said_vocabulary"))).toHaveLength(0);
    expect(likelyMs).toBeLessThan(2000);
  });
});
