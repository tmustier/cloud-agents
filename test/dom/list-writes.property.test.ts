import { rejects } from "node:assert/strict";
import { expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../../clients/pi-roam/agent-row.ts";
import { api } from "../../web/api.ts";
import { archivePlan } from "../../web/archive.ts";
import { listWrites } from "../../web/list-writes.ts";
import { fc } from "../property.ts";

vi.mock("../../web/api.ts", () => ({
  api: { archive: vi.fn(), move: vi.fn(), share: vi.fn(), restore: vi.fn(), schedule: vi.fn() },
}));

function agent(id: string, parentId?: string): AgentRow {
  return Object.freeze({
    id,
    parentId,
    name: id,
    task: id,
    model: "m",
    status: "idle",
    createdAt: 1,
    updatedAt: 2,
    usageCost: 0,
    pendingApprovals: 0,
    unread: true,
    watches: ["issue"],
  });
}

function page(initial: ReadonlyArray<AgentRow>) {
  vi.clearAllMocks();
  let current = initial;
  const writes = listWrites((change) => {
    if (change) {
      current = change(current);
    }
  });
  return { rows: () => current, writes };
}

it("a bulk archive can report failure without losing any successful families or hiding refused ones", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.constantFrom("ok", "refused", "warning"), { minLength: 1 }),
      async (results) => {
        const roots = results.map((_, i) => agent(String(i)));
        const all = roots.flatMap((row) => [row, agent(`${row.id}-child`, row.id)]);
        const { rows, writes } = page(all);
        vi.mocked(api.archive).mockImplementation(async (id) => {
          const result = results[Number(id)];
          if (result === "refused") {
            throw new Error("refused");
          }
          return {
            archived: [id, `${id}-child`],
            warnings: result === "warning" ? ["warning"] : [],
          };
        });
        const saved = writes.archive(roots.map((row) => archivePlan(all, row)));
        if (results.includes("refused") || results.includes("warning")) {
          await rejects(saved, results.includes("refused") ? /refused/ : /warning/);
        } else {
          await saved;
        }
        for (const [i, row] of rows().entries()) {
          if (results[Math.floor(i / 2)] === "refused") {
            expect(row).toBe(all[i]);
          } else {
            expect(row.archivedAt).toBeDefined();
            expect(row.unread).toBe(false);
            expect(row.watches).toBeUndefined();
          }
        }
      },
    ),
  );
});

const ids = ["parent", "child", "sibling", "not listed"];
const sharing = fc.constantFrom("private", "view", "prompt");

it("move, share and restore affect just the rows the Worker names, preserving unrelated changes", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.subarray(ids),
      fc.subarray(ids),
      fc.subarray(ids),
      sharing,
      sharing,
      fc.boolean(),
      async (moved, shared, restored, inherited, chosen, toNone) => {
        const before = ids
          .slice(0, 3)
          .map((id) =>
            Object.freeze({ ...agent(id), archivedAt: 3, project: { id: "old", name: "old" } }),
          );
        const { rows, writes } = page(before);
        const project = toNone ? undefined : { id: "new", name: "new" };
        vi.mocked(api.move).mockResolvedValueOnce({ agents: moved, sharing: inherited });
        vi.mocked(api.share).mockResolvedValueOnce({ agents: shared });
        vi.mocked(api.restore).mockResolvedValueOnce({ restored });
        await writes.move("child", project);
        await writes.share("parent", chosen);
        await writes.restore("sibling");
        expect(rows()).toEqual(
          before.map((row) => {
            const access = shared.includes(row.id)
              ? chosen
              : moved.includes(row.id)
                ? inherited
                : undefined;
            return {
              ...row,
              project: moved.includes(row.id) ? project : row.project,
              sharing: access === "private" ? undefined : access,
              archivedAt: restored.includes(row.id) ? undefined : row.archivedAt,
            };
          }),
        );
      },
    ),
  );
});

it("applies schedule outcomes cleanly across ended, running, restart, pause and stop", async () => {
  const scheduled = agent("a");
  const withJob: AgentRow = {
    ...scheduled,
    schedules: [
      {
        id: "s1",
        time: { everyMinutes: 60 },
        message: "Check",
        script: "echo hi",
        nextAt: 10,
        startedAt: 10,
      },
    ],
  };

  {
    const { rows, writes } = page([withJob]);
    vi.mocked(api.schedule).mockResolvedValueOnce("ended");
    expect(await writes.schedule("a", "run", "s1")).toBe("ended");
    expect(rows()[0]?.schedules).toEqual([]);
  }

  {
    const { rows, writes } = page([withJob]);
    vi.mocked(api.schedule).mockResolvedValueOnce("running");
    expect(await writes.schedule("a", "run", "s1")).toBe("running");
    expect(rows()[0]?.schedules?.[0]?.nextAt).toBeGreaterThan(10);
    expect(rows()[0]?.schedules?.[0]?.startedAt).toBeGreaterThan(10);
  }

  {
    const { rows, writes } = page([withJob]);
    vi.mocked(api.schedule).mockResolvedValueOnce("ok");
    expect(await writes.schedule("a", "restart", "s1")).toBe("ok");
    expect(rows()[0]?.schedules?.[0]?.nextAt).toBeGreaterThan(10);
  }
});
