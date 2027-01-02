import { afterEach, expect, it, vi } from "vite-plus/test";
import { controlCases, fake, objects } from "./node-worker.ts";
import { signInMachine } from "../src/antigravity/sign-in.ts";

const owner = "ada";
const env = fake<Env>({ OWNER: owner, TIME_ZONE: "UTC", DOMAIN: "", PORTAL_DOMAIN: "" });
const ASKS =
  "Open this URL in a browser to sign in with Google:\n\n  https://accounts.google.com/o/oauth2/auth?client_id=1\n\nPaste the authorization code (or full callback URL) and press Enter:\n";

afterEach(() => {
  objects.Agent.getByName.mockReset();
});

it("stores Antigravity's sign-in files only from the sign-in machine, with the ticket of the newest sign-in", async () => {
  using cases = controlCases("control", env);
  const { control } = cases.fresh();
  const tickets: Array<string> = [];
  objects.Agent.getByName.mockReturnValue(
    fake({
      runSignIn: async (_owner: string, _script: string, given: Record<string, string>) => {
        if (given["AGY_ATTEMPT"] !== undefined) {
          tickets.push(given["AGY_ATTEMPT"]);
        }
        return ASKS;
      },
    }),
  );
  const step = await control.startLogin(owner, "antigravity");
  await vi.waitFor(() => expect(tickets.length).toBeGreaterThan(0));
  const ticket = tickets[0] ?? "";
  expect(control.keepAntigravitySignIn(owner, "some-sandbox", "files", ticket)).toBe(false);
  expect(control.keepAntigravitySignIn(owner, signInMachine(owner), "files", "an old ticket")).toBe(
    false,
  );
  expect(
    control.keepAntigravitySignIn("someone-else", signInMachine("someone-else"), "files", ticket),
  ).toBe(false);
  expect(control.secret(owner, "antigravity")).toBeUndefined();
  expect(control.keepAntigravitySignIn(owner, signInMachine(owner), "files", ticket)).toBe(true);
  expect(control.secret(owner, "antigravity")).toBeDefined();
  if ("id" in step && typeof step.id === "string") {
    control.cancelLogin(owner, step.id);
  }
});
