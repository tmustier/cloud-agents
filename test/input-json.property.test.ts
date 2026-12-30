import { beforeEach, expect, it, vi } from "vite-plus/test";
import { routes } from "./access-routes.ts";
import { api, notObject } from "./input-request.ts";
import { fake, objects } from "./node-worker.ts";
import { fc } from "./property.ts";

const changed = vi.fn(() => ({ busy: [], archived: [] }));

beforeEach(() => {
  changed.mockClear();
  objects.Directory.getByName.mockReturnValue(
    fake({ recordsUse: () => true, createToken: changed, createPairingCode: changed }),
  );
  objects.Control.getByName.mockReturnValue(
    fake({
      agentForRoute: () => ({ owner: "ada", id: "one" }),
      connector: () => ({ service: "gmail" }),
      connectConnector: changed,
      connectSender: changed,
      archive: changed,
    }),
  );
  objects.Agent.getByName.mockReturnValue(fake({ abort: changed, stop: changed }));
});

const jsonRoutes = routes.filter(({ body }) => body === "json" || body === "optional");

it("rejects broken JSON and non-objects on every JSON route before doing anything", async () => {
  await fc.assert(
    fc.asyncProperty(notObject, fc.boolean(), async (body, page) => {
      changed.mockClear();
      for (const route of jsonRoutes) {
        const path = page && route.via === "page" ? `/api${route.path}` : route.path;
        const response = await api(route.method, path, body);
        const label = `${route.method} ${path}`;
        expect(response.status, label).toBe(400);
        expect(await response.json(), label).toMatchObject({ error: expect.stringMatching(/\S/) });
        expect(changed, label).not.toHaveBeenCalled();
      }
    }),
  );
});

it("leaves out a body only where that is the same as sending an empty object", async () => {
  for (const { method, path, body } of jsonRoutes) {
    const label = `${method} ${path}`;
    const missing = await api(method, path);
    if (body === "optional") {
      expect(missing.ok, label).toBe(true);
      const [without] = changed.mock.calls;
      expect(without, label).toBeDefined();
      expect((await api(method, path, "{}")).ok, label).toBe(true);
      expect(changed.mock.calls, label).toEqual([without, without]);
      changed.mockClear();
    } else {
      expect(missing.status, label).toBe(400);
      expect(changed, label).not.toHaveBeenCalled();
    }
  }
});
