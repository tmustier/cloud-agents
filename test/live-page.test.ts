import { describe, expect, it } from "vite-plus/test";
import { fileAnswer } from "../src/downloads.ts";
import { CHANNEL, isLivePage, livePage, livePageAnswer } from "../src/live-page.ts";
import { toSend } from "../web/draft.ts";
import type { Message } from "../web/draft.ts";
import { answerIn, LiveAnswers, said, withAnswer } from "../web/live-answers.ts";
import type { Told } from "../web/live-answers.ts";

describe("a web page an agent sent", () => {
  it("runs with an origin of its own and no network", () => {
    const { headers } = livePageAnswer("<p>Hi");
    const policy = headers.get("content-security-policy") ?? "";
    expect(policy).toContain("default-src 'none'");
    expect(policy).toMatch(/sandbox allow-scripts$/);
    expect(policy).not.toMatch(/https?:|connect-src|allow-same-origin/);
    expect(headers.get("cache-control")).toBe("no-store");
  });

  it("is a download wherever it isn't asked for as a page", () => {
    const file = { id: "f", name: "a.html", contentType: "text/html", size: 1 };
    expect(fileAnswer("x", file).headers.get("content-disposition")).toMatch(/^attachment/);
    expect(isLivePage("text/html; charset=utf-8")).toBe(true);
    for (const type of ["image/svg+xml", "application/xhtml+xml", "text/htmlx", "text/plain"]) {
      expect(isLivePage(type)).toBe(false);
    }
  });

  it("keeps its doctype first, with our script before its own", () => {
    const page = livePage("<!-- made --><!DOCTYPE html><script>pi.answer('a')</script>");
    expect(page).toMatch(/^<!-- made --><!DOCTYPE html><meta/);
    expect(page.indexOf('"pi"')).toBeLessThan(page.indexOf("pi.answer('a')"));
    expect(livePage("<p>Hi")).toMatch(/^<!doctype html><meta/);
  });
});

describe("what its script says", () => {
  it("is where something is written in it, as far as that can be in the frame", () => {
    const written = { channel: CHANNEL, kind: "written" };
    expect(said({ ...written, top: 300, bottom: 344 })).toEqual({
      kind: "written",
      at: { top: 300, bottom: 344 },
    });
    for (const nowhere of [
      {},
      { top: 300 },
      { top: 344, bottom: 300 },
      { top: -5000, bottom: 10 },
      { top: 0, bottom: 1e9 },
      { top: "x", bottom: 10 },
    ]) {
      expect(said({ ...written, ...nowhere })).toEqual({ kind: "written", at: undefined });
    }
  });

  it("is an answer, a height or that it is ready, and nothing else", () => {
    expect(said({ channel: CHANNEL, kind: "ready" })).toEqual({ kind: "ready" });
    expect(said({ channel: CHANNEL, kind: "height", height: 1e9 })).toEqual({
      kind: "height",
      height: 8000,
    });
    expect(said({ channel: CHANNEL, kind: "answer", text: " 1A ", state: { a: 1 } })).toEqual({
      kind: "answer",
      answer: { text: "1A", state: { a: 1 } },
    });
    expect(said({ channel: CHANNEL, kind: "answer", text: " " })).toEqual({
      kind: "answer",
      answer: undefined,
    });
    for (const wrong of [
      null,
      "ready",
      { kind: "ready" },
      { channel: CHANNEL, kind: "send", text: "x" },
      { channel: CHANNEL, kind: "height", height: Number.NaN },
      { channel: CHANNEL, kind: "answer", text: 1 },
      { channel: CHANNEL, kind: "answer", text: "x".repeat(20_001) },
    ]) {
      expect(said(wrong)).toBeUndefined();
    }
  });
});

function box() {
  const answers = new LiveAnswers();
  const told: Array<Told> = [];
  let message: Message = [];
  const set = (next: Message) => {
    message = next;
    answers.update(message);
  };
  answers.attach((change) => set(change(message)));
  return { answers, told, set, held: () => message, hear: (one: Told) => void told.push(one) };
}

describe("its answer in the message box", () => {
  it("replaces the last one where it stands, and is sent as words", () => {
    const first = withAnswer(["but slowly"], "p", { text: "1A", state: 0 });
    const message = withAnswer([...first, "please"], "p", { text: "1B\n2A", state: 1 });
    expect(message).toHaveLength(3);
    expect(toSend(message).text).toBe("but slowly\n\n1B\n2A\n\nplease");
    expect(answerIn(message, "p")).toEqual({ text: "1B\n2A", state: 1 });
    expect(withAnswer(message, "p", undefined)).toEqual(["but slowly", "please"]);
  });

  it("doesn't tell the page what the page itself said", () => {
    const { answers, told, hear, held } = box();
    answers.join("p", hear);
    answers.loaded("p");
    answers.offer("p", { text: "1A", state: { at: 1 } });
    expect(answerIn(held(), "p")?.text).toBe("1A");
    expect(told).toEqual([]);
  });

  it("gives a page that loads again its state, and takes it back when the chip is deleted", () => {
    const { answers, told, hear, set } = box();
    answers.offer("p", { text: "1A", state: { at: 1 } });
    answers.join("p", hear);
    answers.loaded("p");
    expect(told).toEqual([{ kind: "restore", state: { at: 1 } }]);
    set(["something else"]);
    expect(told.at(-1)).toEqual({ kind: "restore", state: undefined });
  });

  it("still reaches a page that is joined anew without loading again", () => {
    const { answers, told, hear, held } = box();
    const leave = answers.join("p", () => {});
    answers.loaded("p");
    answers.offer("p", { text: "1A", state: 7 });
    answers.join("p", hear);
    leave();
    answers.sent(held());
    expect(told).toEqual([{ kind: "sent" }]);
  });

  it("says it was sent, and gives the state back when sending failed", () => {
    const { answers, told, hear, set, held } = box();
    answers.join("p", hear);
    answers.loaded("p");
    answers.offer("p", { text: "1A", state: 7 });
    const written = held();
    answers.sent(written);
    set([]);
    expect(told).toEqual([{ kind: "sent" }]);
    set(written);
    expect(told.at(-1)).toEqual({ kind: "restore", state: 7 });
  });
});
