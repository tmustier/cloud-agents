import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { HookApi, JsonObject } from "@earendil-works/pi-durable";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  buildConnectorCheckpoint,
  overtakeQueue,
  ownDrafts,
  parseConnectorCheckpoint,
  resolveConnectorWake,
} from "../src/connector-call.ts";
import type { CatalogTool } from "../src/connector-policy.ts";
import { readSignedGmailMemo, signedGmail, transitionSignedGmail } from "../src/mail.ts";
import { nodeState } from "./node-worker.ts";

const gmailSend: CatalogTool = {
  connector: "work",
  name: "send_message",
  mail: "gmail",
  read: false,
  gate: "approve",
  description: "",
  inputSchemaJson: "{}",
};

const gmailCreateDraft: CatalogTool = {
  ...gmailSend,
  name: "create_draft",
  gate: "run",
};

const genericTool: CatalogTool = {
  connector: "linear",
  name: "create_issue",
  read: false,
  gate: "run",
  description: "",
  inputSchemaJson: "{}",
};

type JsonValue = JsonObject[string];
type MemoContext = Parameters<HookApi["memo"]>[2];

function writeOnceMemoApi(initial: Record<string, JsonValue> = {}): Pick<HookApi, "memo"> & {
  readonly store: Map<string, JsonValue>;
} {
  const store = new Map<string, JsonValue>(Object.entries(initial));
  async function memo<T extends JsonValue>(
    name: string,
    _context: MemoContext,
  ): Promise<T | undefined>;
  async function memo<T extends JsonValue>(
    name: string,
    candidate: T,
    _context: MemoContext,
  ): Promise<T>;
  async function memo<T extends JsonValue>(
    name: string,
    second: T | MemoContext,
    third?: MemoContext,
  ): Promise<T | undefined> {
    if (third === undefined) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test stub mimics pi-durable's typed memo store.
      return store.get(name) as T | undefined;
    }
    if (!store.has(name)) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- third argument disambiguates the write overload.
      store.set(name, second as T);
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test stub mimics pi-durable's typed memo store.
    return store.get(name) as T;
  }
  return { store, memo };
}

describe("connector call wake and checkpoint state machine", () => {
  it("resolves fresh calls, expired/non-signal wakes, and refusals", () => {
    expect(
      resolveConnectorWake({
        askedTool: gmailSend,
        askedArgs: { draftId: "d1" },
        checkpoint: undefined,
      }),
    ).toEqual({ kind: "fresh", tool: gmailSend, args: { draftId: "d1" } });

    expect(
      resolveConnectorWake({
        askedTool: gmailSend,
        askedArgs: { draftId: "d1" },
        wake: { reason: "timeout" },
        checkpoint: undefined,
      }),
    ).toMatchObject({ kind: "blocked" });

    expect(
      resolveConnectorWake({
        askedTool: gmailSend,
        askedArgs: { draftId: "d1" },
        wake: { reason: "signal", key: "k1" },
        decision: { kind: "expired" },
        checkpoint: undefined,
      }),
    ).toMatchObject({ kind: "blocked" });

    expect(
      resolveConnectorWake({
        askedTool: gmailSend,
        askedArgs: { draftId: "d1" },
        wake: { reason: "signal", key: "k1" },
        decision: { kind: "value", value: { allow: false, reason: "hold off", at: 1 } },
        checkpoint: undefined,
      }),
    ).toEqual({
      kind: "blocked",
      message: "Your owner did not approve this, so it was not run. They said: hold off",
    });
  });

  it("round-trips tagged revised_mail and connector_question checkpoints", () => {
    const revised = buildConnectorCheckpoint({
      key: "k1",
      tool: { ...gmailSend, name: "reply" },
      askedTool: gmailSend,
      args: { to: ["a@b.com"], body: "edited" },
      askedArgs: { to: ["a@b.com"], body: "orig" },
      edited: { body: "edited" },
    });
    expect(revised["kind"]).toBe("revised_mail");
    expect(
      resolveConnectorWake({
        askedTool: gmailSend,
        askedArgs: { to: ["a@b.com"], body: "orig" },
        wake: { reason: "signal", key: "k1" },
        decision: { kind: "value", value: { allow: true, at: 1 } },
        checkpoint: revised,
      }),
    ).toEqual({
      kind: "resumed",
      phase: "revised_mail",
      key: "k1",
      tool: { ...gmailSend, name: "reply" },
      args: { to: ["a@b.com"], body: "edited" },
      edited: { body: "edited" },
    });

    const question = buildConnectorCheckpoint({
      key: "k2",
      tool: genericTool,
      askedTool: genericTool,
      args: { title: "Bug" },
      askedArgs: { title: "Bug" },
      answer: { inputResponses: { confirm: true }, requestState: "req-1" },
      sending: { title: "Bug" },
    });
    expect(question["kind"]).toBe("connector_question");
    expect(
      resolveConnectorWake({
        askedTool: genericTool,
        askedArgs: { title: "Bug" },
        wake: { reason: "signal", key: "k2" },
        decision: { kind: "value", value: { allow: true, at: 2 } },
        checkpoint: question,
      }),
    ).toEqual({
      kind: "resumed",
      phase: "connector_question",
      key: "k2",
      tool: genericTool,
      args: { title: "Bug" },
      answer: { inputResponses: { confirm: true }, requestState: "req-1" },
      answered: { title: "Bug" },
    });
  });

  it("lazily parses legacy untagged checkpoints and rejects mismatched or corrupt ones", () => {
    const legacyRevised = { key: "k1", mail: "gmail", edited: { subject: "Hi" } };
    expect(parseConnectorCheckpoint(legacyRevised, "k1", gmailSend)).toEqual({
      ok: true,
      tool: gmailSend,
      checkpoint: {
        kind: "revised_mail",
        key: "k1",
        mail: "gmail",
        edited: { subject: "Hi" },
      },
    });

    // Non-approved mail tool with mail: null strips mail from tool (question-only confirmation).
    const runMailTool: CatalogTool = { ...gmailSend, gate: "run" };
    const legacyQuestionOnly = {
      key: "k2",
      mail: null,
      answer: { inputResponses: { ok: true } },
    };
    const parsed = parseConnectorCheckpoint(legacyQuestionOnly, "k2", runMailTool);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.tool.mail).toBeUndefined();
      expect(parsed.checkpoint.kind).toBe("connector_question");
    }

    // Wrong key or missing answer for non-mail tool is rejected.
    expect(parseConnectorCheckpoint({ key: "other", mail: "gmail" }, "k1", gmailSend)).toEqual({
      ok: false,
      message: "The original connector confirmation is no longer available. Nothing sent.",
    });
    expect(parseConnectorCheckpoint({ key: "k1", mail: null }, "k1", genericTool)).toEqual({
      ok: false,
      message: "The connector confirmation could not be restored. Nothing sent.",
    });
  });
});

describe("signedGmail write-once memo state machine", () => {
  it("transitions unstarted -> started -> saved and catches uncertain replays", () => {
    expect(transitionSignedGmail({ kind: "unstarted" }, true)).toEqual({
      kind: "create",
      next: { kind: "started" },
    });
    expect(transitionSignedGmail({ kind: "unstarted" }, false)).toEqual({
      kind: "uncertain",
      next: { kind: "unstarted" },
    });
    expect(transitionSignedGmail({ kind: "started" }, true)).toEqual({
      kind: "uncertain",
      next: { kind: "started" },
    });
    expect(transitionSignedGmail({ kind: "saved", draftId: "d1" }, false)).toEqual({
      kind: "ready",
      draftId: "d1",
      next: { kind: "saved", draftId: "d1" },
    });
  });

  it("saves tagged memo state and lazily reads legacy string memos", async () => {
    const api = writeOnceMemoApi();
    const args: JsonObject = { to: ["a@b.com"], body: "Hello", includeSignature: true };
    const prepare = {
      call: vi.fn(async () => ({
        isError: false,
        content: [{ type: "text" as const, text: JSON.stringify({ id: "draft-99" }) }],
      })),
    };
    const catalog = [gmailSend, gmailCreateDraft];

    const first = await signedGmail(gmailSend, args, catalog, api, context, prepare);
    expect(first).toEqual({ tool: gmailSend, args: { draftId: "draft-99" } });
    expect(prepare.call).toHaveBeenCalledTimes(1);

    // Second call (even without prepare) recovers the saved draftId without calling create_draft again.
    const second = await signedGmail(gmailSend, args, catalog, api, context);
    expect(second).toEqual({ tool: gmailSend, args: { draftId: "draft-99" } });

    // Legacy string memo under key is still read as saved.
    const [memoKey] = [...api.store.keys()].filter((k) => !k.endsWith(".started"));
    expect(memoKey).toBeDefined();
    if (memoKey !== undefined) {
      const legacyApi = writeOnceMemoApi({ [memoKey]: "legacy-draft-1" });
      expect(await readSignedGmailMemo(legacyApi, context, memoKey)).toEqual({
        kind: "saved",
        draftId: "legacy-draft-1",
      });
      expect(await signedGmail(gmailSend, args, catalog, legacyApi, context)).toEqual({
        tool: gmailSend,
        args: { draftId: "legacy-draft-1" },
      });

      // Legacy boolean .started without saved key surfaces uncertain error.
      const startedApi = writeOnceMemoApi({ [`${memoKey}.started`]: true });
      expect(await readSignedGmailMemo(startedApi, context, memoKey)).toEqual({
        kind: "started",
      });
      await expect(
        signedGmail(gmailSend, args, catalog, startedApi, context, prepare),
      ).rejects.toThrow("may have saved a signed draft");
    }
  });
});

describe("ownDrafts and overtakeQueue KV helpers", () => {
  it("clears orphaned ownDraft entries on settlement", () => {
    const kv = nodeState("agent-own-draft").storage.kv;
    const drafts = ownDrafts(kv);
    drafts.put("1", "k1", { draftId: "d1", messageId: "m1" });
    drafts.put("2", "k2", { draftId: "d2", messageId: "m2" });
    expect(drafts.get("1", "k1")).toEqual({ draftId: "d1", messageId: "m1" });
    drafts.forget("1", "k1");
    expect(drafts.get("1", "k1")).toBeUndefined();
    expect(drafts.clearAll()).toBe(1);
    expect(drafts.get("2", "k2")).toBeUndefined();
    expect(drafts.clearAll()).toBe(0);
  });

  it("deduplicates overtakes and preserves newly queued calls when completing an earlier batch", () => {
    const kv = nodeState("agent-overtake").storage.kv;
    const queue = overtakeQueue(kv);
    expect(queue.hasPending()).toBe(false);
    queue.enqueue([
      { taskId: "1", key: "k1" },
      { taskId: "1", key: "k1" },
      { taskId: "2", key: "k2" },
    ]);
    expect(queue.list()).toEqual([
      { taskId: "1", key: "k1" },
      { taskId: "2", key: "k2" },
    ]);
    // Completing only task 1 leaves task 2 intact.
    queue.complete([{ taskId: "1", key: "k1" }]);
    expect(queue.list()).toEqual([{ taskId: "2", key: "k2" }]);
    queue.complete([{ taskId: "2", key: "k2" }]);
    expect(queue.hasPending()).toBe(false);
    expect(queue.list()).toBeUndefined();
  });
});
