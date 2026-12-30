import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vite-plus/test";
import { AgentProjects } from "../src/agent-projects.ts";
import { isCostSource, sourceName } from "../src/cost-sources.ts";
import { placesOf } from "../web/usage-model.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

const sources = [
  "job:daily",
  "job:weekly",
  "job:maps-daily",
  "job:maps-api-weekly",
  "worker:maps-client",
  "worker:mapsapi",
  "repo:ADE/MAPS-API",
  "r2:maps-api-cache",
  "d1:maps",
  "copies",
  "builds",
  "gone",
  "members",
];
const step = fc.record({
  source: fc.constantFrom("jobs", "jobs", ...sources),
  where: fc.constantFrom("first", "second", "third", "gone", "clear", "remove third", "restart"),
});

it("choosing a project moves just that cost row, including jobs without projects of their own", async () => {
  await fc.assert(
    fc.property(fc.array(step, { minLength: 1 }), (steps) => {
      using database = new DatabaseSync(":memory:");
      const sql = nodeSql(database);
      sql.exec("CREATE TABLE agents (project TEXT)");
      let projects = new AgentProjects(sql);
      const ids = {
        first: projects.add({ name: "Maps" }).id,
        second: projects.add({ name: "Weather", repo: "ade/maps-api" }).id,
        third: projects.add({ name: "Trip" }).id,
        gone: "absent",
      };
      const named = new Map([
        ["job:maps-daily", ids.first],
        ["job:maps-api-weekly", ids.second],
        ["worker:maps-client", ids.first],
        ["repo:ADE/MAPS-API", ids.second],
        ["r2:maps-api-cache", ids.second],
        ["d1:maps", ids.first],
      ]);
      const chosen = new Map<string, string>();
      let removed = false;
      for (const { source, where } of steps) {
        expect(isCostSource(source)).toBe(true);
        expect(sourceName(source)).not.toBe("Account-wide");
        if (where === "restart") {
          projects = new AgentProjects(sql);
        } else if (where === "remove third") {
          expect(projects.remove(ids.third)).toBe(!removed);
          removed = true;
          for (const [key, id] of chosen) {
            if (id === ids.third) {
              chosen.delete(key);
            }
          }
        } else if (where === "clear") {
          expect(projects.chooseHome(source, undefined)).toBe(true);
          chosen.delete(source);
        } else {
          const ok = where !== "gone" && !(where === "third" && removed);
          expect(projects.chooseHome(source, ids[where])).toBe(ok);
          if (ok) {
            chosen.set(source, ids[where]);
          }
        }
        const homes = projects.homesOf([...sources, ...sources]);
        const places = placesOf([], projects.catalog(), homes);
        expect(homes.map((row) => row.source)).toEqual(sources);
        expect(homes.map((row) => [places.projectOf(row), row.isChosen])).toEqual(
          sources.map((key) => {
            const grouped = key === "job:daily" || key === "job:weekly";
            const picked = chosen.get(key) ?? (grouped ? chosen.get("jobs") : undefined);
            return [picked ?? named.get(key) ?? (grouped ? "jobs" : key), picked !== undefined];
          }),
        );
      }
    }),
  );
});
