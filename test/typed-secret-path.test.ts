import { expect, it } from "vite-plus/test";
import { controlCases, fake } from "./node-worker.ts";

const owner = "ada";
const env = fake<Env>({ OWNER: owner, TIME_ZONE: "UTC", DOMAIN: "", PORTAL_DOMAIN: "" });

it("gives an agent a ticket for a typed secret, never its value, which only its sandbox's egress redeems", async () => {
  using cases = controlCases("control", env);
  const { control } = cases.fresh();
  const value = "private-passport-123";
  const saved = await control.saveSecret({
    name: "PASSPORT",
    value,
    use: { kind: "typed", form: "text" },
  });
  expect("secret" in saved).toBe(true);
  const agentId = "typing";
  control.spawnAgent({
    id: agentId,
    owner,
    requester: owner,
    name: "typing",
    model: "faux",
    task: "fill a form",
  });
  const made = control.typedSecretTicket(agentId, "PASSPORT", undefined, "example.com");
  const seenByAgent = [
    made,
    control.agentSecrets(agentId),
    control.agentDetails(agentId),
    control.agentSecretValue(agentId, "PASSPORT"),
    control.agentSecretHosts(agentId),
    control.agentSecretHeaders(agentId, "example.com", "/"),
    control.withoutTypedSecrets(agentId, [`the page now shows ${value}`]),
  ];
  expect(JSON.stringify(seenByAgent)).not.toContain(value);
  if (!("ticket" in made)) {
    throw new Error(made.error);
  }
  expect(control.redeemTypedSecret("someone-else", made.ticket)).toBeUndefined();
  expect(JSON.stringify(control.redeemTypedSecret(agentId, made.ticket))).toContain(value);
  expect(control.redeemTypedSecret(agentId, made.ticket)).toBeUndefined();
});
