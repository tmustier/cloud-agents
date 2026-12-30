import { describe, expect, it } from "vite-plus/test";
import {
  findLanding,
  finishLineOf,
  LandingBook,
  lookAgainAt,
  parseBranchHeads,
  planLook,
} from "../src/landing.ts";
import type { BranchHead } from "../src/landing.ts";
import type { AskGitHub } from "../src/project.ts";
import { nodeSql } from "./node-sql.ts";

const sha = (letter: string) => letter.repeat(40);
const HEAD = sha("a");
const SQUASHED = sha("b");
const REPO = "ada/app";
const branch = (more: Partial<BranchHead> = {}): BranchHead => ({
  repo: REPO,
  branch: "fix",
  head: HEAD,
  pushed: true,
  ...more,
});

type Pull = { updated?: string; number: number; state: string; head: string; mergedAs?: string };

const day = (n: number) => `2026-12-${n}T10:00:00Z`;

type Commit = { sha: string; title: string; date: string; patch: string };

const listed = ({ sha: id, title, date }: Commit) => ({
  sha: id,
  commit: { message: `${title}\n\nWhy.`, author: { email: "ada@example.com", date } },
});

/** GitHub with one repository: which commits each branch or commit holds, and its pull requests. */
function github(has: {
  holds?: Record<string, Array<string>>;
  pulls?: Array<Pull>;
  release?: boolean;
  /** The commits `main` lacks up to `HEAD`, and the ones on it, newest first. */
  missing?: Array<Commit>;
  main?: Array<Commit>;
  /** Commits that share no history with any branch. */
  apart?: Array<string>;
  down?: boolean;
}) {
  const asked: Array<string> = [];
  const answer = (path: string): Response => {
    if (has.down === true) {
      return new Response("", { status: 503 });
    }
    if (path === `/repos/${REPO}`) {
      return Response.json({ default_branch: "main" });
    }
    if (path === `/repos/${REPO}/branches/release`) {
      return has.release === true ? Response.json({}) : new Response("", { status: 404 });
    }
    if (path.startsWith(`/repos/${REPO}/pulls?`)) {
      expect(path).toContain("head=ada%3Afix");
      return Response.json(
        (has.pulls ?? []).map((pull) => ({
          number: pull.number,
          state: pull.state,
          updated_at: pull.updated,
          head: { sha: pull.head },
          merged_at: pull.mergedAs === undefined ? null : "2026-12-26T05:33:35Z",
          merge_commit_sha: pull.mergedAs ?? sha("0"),
        })),
      );
    }
    if (path.startsWith(`/repos/${REPO}/commits?sha=main&since=`)) {
      const query = new URLSearchParams(path.slice(path.indexOf("?")));
      const since = query.get("since") ?? "";
      const page = Number(query.get("page")) - 1;
      const found = (has.main ?? []).filter(({ date }) => date >= since);
      return Response.json(found.slice(page * 100, (page + 1) * 100).map(listed));
    }
    const [, one] = /\/commits\/([0-9a-f]+)$/.exec(path) ?? [];
    if (one !== undefined) {
      const commit = [...(has.missing ?? []), ...(has.main ?? [])].find(
        ({ sha: id }) => id === one,
      );
      return Response.json({
        stats: { total: 1 },
        files: [{ filename: "a.md", status: "modified", patch: commit?.patch, sha: one }],
      });
    }
    const [, base, commit] = /\/compare\/(.+)\.\.\.([0-9a-f]+)\?/.exec(path) ?? [];
    if (commit !== undefined && has.apart?.includes(commit) === true) {
      return Response.json(
        { message: `No common ancestor between ${base} and ${commit}.` },
        { status: 404 },
      );
    }
    const held = has.holds?.[base ?? ""];
    const known = Object.values(has.holds ?? {}).flat();
    if (commit === undefined || !known.includes(commit)) {
      return new Response("", { status: 404 });
    }
    return Response.json({
      status: held?.includes(commit) === true ? "behind" : "diverged",
      commits: (has.missing ?? []).map(listed),
      total_commits: has.missing?.length ?? 1,
    });
  };
  const ask: AskGitHub = (path) => {
    asked.push(path);
    return Promise.resolve(answer(path));
  };
  return { ask, asked };
}

const landing = async (has: Parameters<typeof github>[0], of: BranchHead = branch()) => {
  const { ask } = github(has);
  return findLanding(of, await finishLineOf(REPO, ask), ask);
};

describe("the branches a sandbox names", () => {
  it("keeps the ones that are whole and leaves out the rest", () => {
    const good = { repo: REPO, branch: "fix/a", head: HEAD, pushed: true };
    expect(
      parseBranchHeads(
        JSON.stringify([
          good,
          { ...good, pushed: "yes" },
          { ...good, repo: "ada/app@main" },
          { ...good, repo: "../x/y" },
          { ...good, head: "abc" },
          { ...good, branch: "" },
          "fix",
        ]),
      ),
    ).toEqual([good, { ...good, pushed: false }]);
    expect(parseBranchHeads("{}")).toEqual([]);
    expect(() => parseBranchHeads("")).toThrow();
  });
});

describe("how far a branch has got", () => {
  it("asks GitHub for a commit the sandbox knows no copy of", async () => {
    const { ask, asked } = github({ holds: { main: [] } });
    expect(await findLanding(branch({ pushed: false }), { main: "main" }, ask)).toEqual({
      stage: "unpushed",
      over: false,
    });
    expect(asked).toHaveLength(1);
    const sent = { holds: { main: [], fix: [HEAD] } };
    expect(await landing(sent, branch({ pushed: false }))).toEqual({
      stage: "pushed",
      over: false,
    });
  });

  it("takes commits that were copied to the main branch for merged", async () => {
    const first = { sha: sha("c"), title: "One", date: day(20), patch: "@@ -1 +1 @@\n+one" };
    const last = { sha: HEAD, title: "Two", date: day(21), patch: "@@ -5 +5 @@ f()\n+two" };
    const copies = [
      { ...last, sha: sha("2"), patch: "@@ -9 +9 @@ g()\n+two" },
      { ...first, sha: sha("1") },
    ];
    const others = Array.from({ length: 120 }, (_, n) => ({
      ...first,
      sha: n.toString(16).padStart(40, "f"),
      title: `Other ${n}`,
      date: day(22),
    }));
    const has = {
      holds: { main: [], fix: [HEAD] },
      missing: [first, last],
      main: [...others, ...copies],
    };
    expect(await landing(has)).toEqual({ stage: "merged", over: true });
    const known = { main: [sha("2")], fix: [HEAD] };
    expect(await landing({ ...has, release: true, holds: { ...known, release: [] } })).toEqual({
      stage: "merged",
      over: false,
    });
    expect(
      await landing({ ...has, release: true, holds: { ...known, release: [sha("2")] } }),
    ).toEqual({ stage: "released", over: true });

    const pushed = { stage: "pushed", over: false };
    expect(await landing({ ...has, main: [...others, ...copies.slice(1)] })).toEqual(pushed);
    const [changed, rest] = copies;
    expect(
      await landing({
        ...has,
        main: [
          { ...last, ...changed, patch: "@@ -9 +9 @@\n+2" },
          { ...first, ...rest },
        ],
      }),
    ).toEqual(pushed);
  });

  it("follows a pull request from open to merged, and to released where a release branch exists", async () => {
    const open = { number: 7, state: "open", head: HEAD };
    const merged = { number: 7, state: "closed", head: HEAD, mergedAs: SQUASHED };
    expect(await landing({ pulls: [open], holds: { main: [] } })).toEqual({
      stage: "open",
      pull: 7,
      over: false,
    });
    expect(await landing({ pulls: [merged], holds: { main: [SQUASHED] } })).toEqual({
      stage: "merged",
      pull: 7,
      over: true,
    });
    const held = { pulls: [merged], release: true };
    expect(await landing({ ...held, holds: { main: [SQUASHED], release: [] } })).toEqual({
      stage: "merged",
      pull: 7,
      over: false,
    });
    expect(await landing({ ...held, holds: { main: [SQUASHED], release: [SQUASHED] } })).toEqual({
      stage: "released",
      pull: 7,
      over: true,
    });
  });

  it("counts a pull request merged into another branch as not merged yet", async () => {
    const merged = { number: 5, state: "closed", head: HEAD, mergedAs: SQUASHED };
    expect(await landing({ pulls: [merged], holds: { main: [], base: [SQUASHED] } })).toEqual({
      stage: "pushed",
      pull: 5,
      over: false,
    });
  });

  it("is over when its pull request was closed, unless the commit got in another way", async () => {
    const closed = { number: 9, state: "closed", head: HEAD };
    expect(await landing({ pulls: [closed], holds: { main: [], fix: [HEAD] } })).toEqual({
      stage: "closed",
      pull: 9,
      over: true,
    });
    expect(await landing({ pulls: [closed], holds: { main: [HEAD] } })).toEqual({
      stage: "merged",
      pull: 9,
      over: true,
    });
  });

  it("goes by the commit when there is no pull request", async () => {
    expect(await landing({ holds: { main: [HEAD] } })).toEqual({ stage: "merged", over: true });
    expect(await landing({ holds: { main: [], fix: [HEAD] } })).toEqual({
      stage: "pushed",
      over: false,
    });
    expect(await landing({ holds: { main: [] } })).toEqual({ stage: "unpushed", over: false });
    expect(await landing({ holds: { main: [] }, apart: [HEAD] })).toEqual({
      stage: "pushed",
      over: false,
    });
  });

  it("takes the newest pull request of the branch when others added commits to it, but not for later work", async () => {
    const theirs = sha("c");
    const merged = { number: 7, state: "closed", head: theirs, mergedAs: SQUASHED };
    const older = { number: 3, state: "closed", head: sha("d") };
    expect(
      await landing({ pulls: [merged, older], holds: { main: [SQUASHED], [theirs]: [HEAD] } }),
    ).toEqual({ stage: "merged", pull: 7, over: true });
    expect(
      await landing({
        pulls: [merged, older],
        holds: { main: [SQUASHED], [theirs]: [], fix: [HEAD] },
      }),
    ).toEqual({ stage: "pushed", over: false });
  });

  it("has no release branch where the default branch is the one called release", async () => {
    const { ask } = github({ release: true });
    expect(await finishLineOf(REPO, ask)).toEqual({ main: "main", release: "release" });
    const renamed: AskGitHub = (path) =>
      Promise.resolve(Response.json(path.endsWith(REPO) ? { default_branch: "release" } : {}));
    expect(await finishLineOf(REPO, renamed)).toEqual({ main: "release" });
  });

  it("throws when GitHub can't say", async () => {
    await expect(landing({ down: true })).rejects.toThrow("GitHub answered 503");
  });
});

/** A book whose GitHub can change under it. */
const book = (has: Parameters<typeof github>[0], archived: ReadonlySet<string> = new Set()) => {
  const state = { has };
  const kept = new LandingBook(
    nodeSql(),
    () => (path) => github(state.has).ask(path),
    (agentId) => archived.has(agentId),
  );
  return { kept, state };
};

describe("the book of branches", () => {
  const MINUTE = 60_000;
  it("asks about a new branch at once, and again later until nothing more is expected", async () => {
    const open = { number: 7, state: "open", head: HEAD };
    const { kept, state } = book({ pulls: [open], holds: { main: [] } });
    expect(kept.nextLookAt()).toBeUndefined();
    kept.report("a1", [branch()], 1000);
    expect(kept.all()).toEqual(new Map());
    expect(kept.nextLookAt()).toBe(1000);
    await kept.look(1000);
    expect(kept.all().get("a1")).toEqual([
      { repo: REPO, branch: "fix", stage: "open", pull: 7, over: false },
    ]);
    expect(kept.nextLookAt()).toBe(4 * MINUTE);

    state.has = {
      pulls: [{ ...open, state: "closed", mergedAs: SQUASHED }],
      holds: { main: [SQUASHED] },
    };
    await kept.look(1000 + MINUTE);
    expect(kept.all().get("a1")?.[0]?.stage).toBe("open");
    await kept.look(4 * MINUTE);
    expect(kept.all().get("a1")).toEqual([
      { repo: REPO, branch: "fix", stage: "merged", pull: 7, over: true },
    ]);
    expect(kept.nextLookAt()).toBeUndefined();
  });

  it("drops a contradictory open label and asks again without waiting for the next poll", async () => {
    const open = { number: 7, state: "open", head: HEAD };
    const { kept, state } = book({ pulls: [open] });
    kept.report("a1", [branch()], 1000);
    await kept.look(1000);
    const closure = { at: Date.parse(day(25)), merged: true };
    kept.closed("elsewhere/app", 7, closure);
    kept.closed(REPO, 8, closure);
    expect(kept.all().get("a1")?.[0]?.stage).toBe("open");
    kept.closed("Ada/App", 7, closure);
    expect(kept.all().has("a1")).toBe(false);
    expect(kept.nextLookAt()).toBeLessThanOrEqual(1001);
    await kept.look(1001);
    expect(kept.all().has("a1")).toBe(false);
    state.has = {
      pulls: [{ ...open, state: "closed", mergedAs: SQUASHED }],
      holds: { main: [SQUASHED] },
      release: true,
    };
    await kept.look(5 * MINUTE);
    expect(kept.all().get("a1")?.[0]).toMatchObject({ stage: "merged", over: false });
    kept.closed(REPO, 7, { at: Date.parse(day(24)), merged: false });
    expect(kept.all().get("a1")?.[0]?.stage).toBe("merged");
  });

  it("doesn't let an old open lookup overwrite a newer result or an old close erase a reopening", async () => {
    const open = { number: 7, state: "open", head: HEAD, updated: day(23) };
    const slow = Promise.withResolvers<void>();
    const reading = Promise.withResolvers<void>();
    let pause = false;
    const kept = new LandingBook(
      nodeSql(),
      () => async (path) => {
        const response = github({ pulls: [{ ...open }] }).ask(path);
        if (pause && path.includes("/pulls?")) {
          reading.resolve();
          await slow.promise;
        }
        return response;
      },
      () => false,
    );
    kept.report("a1", [branch()], 1000);
    await kept.look(1000);
    pause = true;
    const older = kept.look(4 * MINUTE);
    await reading.promise;
    kept.closed(REPO, 7, { at: Date.parse(day(25)), merged: false });
    pause = false;
    open.updated = day(26);
    await kept.look(4 * MINUTE + 1);
    slow.resolve();
    await older;
    expect(kept.all().get("a1")?.[0]?.stage).toBe("open");
    kept.closed(REPO, 7, { at: Date.parse(day(25)), merged: false });
    expect(kept.all().get("a1")?.[0]?.stage).toBe("open");
    expect(kept.nextLookAt()).toBe(8 * MINUTE);
  });

  it("keeps the close across a restart, including when an old lookup arrives first", async () => {
    const sql = nodeSql();
    const open = { number: 7, state: "open", head: HEAD, updated: day(23) };
    const make = () =>
      new LandingBook(
        sql,
        () => github({ pulls: [open] }).ask,
        () => false,
      );
    const kept = make();
    kept.report("a1", [branch()], 0);
    const pending = kept.look(0);
    kept.closed(REPO, 7, { at: Date.parse(day(25)), merged: true });
    await pending;
    expect(kept.all().has("a1")).toBe(false);
    const restarted = make();
    await restarted.look(4 * MINUTE);
    expect(restarted.all().has("a1")).toBe(false);
    expect(restarted.nextLookAt()).toBeDefined();
  });

  it("keeps what it knew when GitHub can't say, and asks again", async () => {
    const { kept, state } = book({ holds: { main: [], fix: [HEAD] } });
    kept.report("a1", [branch()], 0);
    await kept.look(0);
    state.has = { down: true };
    await kept.look(10 * MINUTE);
    expect(kept.all().get("a1")?.[0]).toMatchObject({ stage: "pushed", over: false });
    expect(kept.nextLookAt()).toBe(12 * MINUTE);
  });

  it("starts over when a branch moved, and not when it is reported as it was or no longer as pushed", async () => {
    const { kept } = book({ holds: { main: [HEAD] } });
    kept.report("a1", [branch()], 0);
    await kept.look(0);
    kept.report("a1", [branch()], 500);
    kept.report("a1", [branch({ pushed: false })], 600);
    expect(kept.all().get("a1")?.[0]?.stage).toBe("merged");
    kept.report("a1", [branch({ head: sha("e"), pushed: false })], 900);
    expect(kept.all().get("a1")).toEqual([
      { repo: REPO, branch: "fix", stage: "unpushed", over: false },
    ]);
    expect(kept.nextLookAt()).toBe(900);
    kept.report("a1", [branch({ head: sha("e") })], 950);
    expect(kept.all().get("a1")).toBeUndefined();
    expect(kept.nextLookAt()).toBe(950);
  });

  it("forgets a branch that was only ever in the sandbox once the sandbox no longer names it", async () => {
    const { kept } = book({ holds: { main: [], fix: [HEAD] } });
    kept.report("a1", [branch(), branch({ branch: "draft", head: sha("e"), pushed: false })], 0);
    kept.report("a2", [branch({ branch: "other", head: sha("f"), pushed: false })], 0);
    await kept.look(0);
    kept.report("a1", [], 100);
    expect(kept.all().get("a1")).toEqual([
      { repo: REPO, branch: "fix", stage: "pushed", over: false },
    ]);
    expect(kept.all().get("a2")).toHaveLength(1);
  });

  it("asks about a branch that isn't pushed once for every report, and again when GitHub couldn't say", async () => {
    const { kept, state } = book({ down: true });
    kept.report("a1", [branch({ pushed: false })], 0);
    expect(kept.nextLookAt()).toBe(0);
    await kept.look(0);
    expect(kept.all().get("a1")).toBeUndefined();
    expect(kept.nextLookAt()).toBe(2 * MINUTE);
    state.has = { holds: { main: [] } };
    await kept.look(2 * MINUTE);
    expect(kept.all().get("a1")?.[0]?.stage).toBe("unpushed");
    expect(kept.nextLookAt()).toBeUndefined();
    kept.report("a1", [branch({ pushed: false })], 9 * MINUTE);
    expect(kept.nextLookAt()).toBe(0);
  });

  it("finds a push the sandbox has no record of, and keeps it when the sandbox drops the branch", async () => {
    const { kept, state } = book({ holds: { main: [] } });
    kept.report("a1", [branch({ pushed: false })], 0);
    await kept.look(0);
    expect(kept.all().get("a1")?.[0]?.stage).toBe("unpushed");
    state.has = { holds: { main: [], fix: [HEAD] } };
    kept.report("a1", [branch({ pushed: false })], 2 * MINUTE);
    await kept.look(2 * MINUTE);
    expect(kept.all().get("a1")?.[0]?.stage).toBe("pushed");
    kept.report("a1", [branch({ pushed: false })], 3 * MINUTE);
    expect(kept.all().get("a1")?.[0]?.stage).toBe("pushed");
    kept.report("a1", [], 4 * MINUTE);
    expect(kept.all().get("a1")).toHaveLength(1);
  });

  it("leaves an archived agent's branches as they are", async () => {
    const archived = new Set<string>();
    const { kept, state } = book({ holds: { main: [], fix: [HEAD] } }, archived);
    kept.report("a1", [branch()], 0);
    await kept.look(0);
    archived.add("a1");
    state.has = { holds: { main: [HEAD] } };
    expect(kept.nextLookAt()).toBeUndefined();
    await kept.look(60 * MINUTE);
    expect(kept.all().get("a1")?.[0]?.stage).toBe("pushed");
    archived.delete("a1");
    await kept.look(60 * MINUTE);
    expect(kept.all().get("a1")?.[0]?.stage).toBe("merged");
  });

  it("knows what was never pushed without a GitHub login, and waits with the rest", async () => {
    const kept = new LandingBook(
      nodeSql(),
      () => undefined,
      () => false,
    );
    kept.report("a1", [branch({ pushed: false }), branch({ branch: "sent", head: sha("e") })], 0);
    await kept.look(0);
    expect(kept.all().get("a1")).toEqual([
      { repo: REPO, branch: "fix", stage: "unpushed", over: false },
    ]);
    expect(kept.nextLookAt()).toBeUndefined();
  });

  it("asks less often about what has been as it is for long", () => {
    const HOUR = 60 * MINUTE;
    expect(lookAgainAt(0, 0)).toBe(2 * MINUTE);
    expect(lookAgainAt(0, 2 * HOUR)).toBe(2 * HOUR + 6 * MINUTE);
    expect(lookAgainAt(0, 100 * HOUR)).toBe(101 * HOUR);
  });

  it("asks again about many branches in one go", async () => {
    const { kept } = book({ holds: { main: [], fix: [HEAD] } });
    for (const n of Array.from({ length: 30 }, (_, index) => index)) {
      kept.report(`a${n}`, [branch()], n * 1000);
      await kept.look(n * 1000);
    }
    let looks = 0;
    for (let at = kept.nextLookAt() ?? 0; at < 30 * MINUTE; at = kept.nextLookAt() ?? 0) {
      await kept.look(at);
      looks += 1;
    }
    expect(looks).toBeLessThan(15);
  });
});

/** The jobs of one Durable Object as the `agents` package keeps them: one set of ids for all its capabilities. */
function jobTable(held: Record<string, { owner: string; time: number }> = {}) {
  const jobsOf = (owner: string) => ({
    push: ({ id, time }: { id: string; time: number }) => {
      const holder = held[id]?.owner;
      if (holder !== undefined && holder !== owner) {
        return Promise.reject(new Error(`Job id "${id}" already belongs to "${holder}"`));
      }
      const job = { owner, time };
      held[id] = job;
      return Promise.resolve(job);
    },
    cancel: (id: string) => {
      const mine = held[id]?.owner === owner;
      if (mine) {
        delete held[id];
      }
      return Promise.resolve(mine);
    },
  });
  return { held, jobsOf };
}

describe("the job that looks again", () => {
  it("has an id of its own beside the job of GitHub watches", async () => {
    const watches = { owner: "github-watches", time: 5 };
    const { held, jobsOf } = jobTable({ look: watches });
    await planLook(jobsOf("landings"), 100, 40);
    expect(held).toEqual({ look: watches, "landings:look": { owner: "landings", time: 100 } });
    await planLook(jobsOf("landings"), 20, 40);
    expect(held["landings:look"]?.time).toBe(40);
  });

  it("gives back the id an earlier release took, so that GitHub watches can plan theirs", async () => {
    const { held, jobsOf } = jobTable({ look: { owner: "landings", time: 5 } });
    await expect(jobsOf("github-watches").push({ id: "look", time: 9 })).rejects.toThrow("belongs");
    await planLook(jobsOf("landings"), undefined, 40);
    expect(held).toEqual({});
    await jobsOf("github-watches").push({ id: "look", time: 9 });
    expect(held).toEqual({ look: { owner: "github-watches", time: 9 } });
  });
});

it("reads the branches of one agent independently of other agents' branches", () => {
  const sql = nodeSql();
  const book = new LandingBook(
    sql,
    () => undefined,
    () => false,
  );
  book.report("one", [branch({ pushed: false })], 1);
  book.report("two", [branch({ pushed: false })], 2);
  expect([...book.all("one")]).toEqual([["one", book.all().get("one")]]);
  expect(book.all("three").size).toBe(0);
});
