import {
  int,
  KindName,
  listOf,
  obj,
  plugin,
  Server,
  SessionId,
  ThingId,
} from "@earendil-works/pi-roam/v1";

/** The things a session's agent is given. Pi Roam's sessions plugin serves this contract but doesn't export it. */
export const AgentThings = plugin("pi.sessions").remote("agent-things", {
  version: 1,
  params: { session: SessionId },
  hostAddress: () => Server(),
  admission: obj({}),
  state: {
    things: listOf(
      obj({
        thing: ThingId,
        kind: KindName,
        implements: KindName,
        depth: int({ min: 0 }),
        level: int({ max: 0 }),
      }),
    ),
  },
});
