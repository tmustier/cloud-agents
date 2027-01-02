import type { JsonObject } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vite-plus/test";
import {
  asksText,
  formatShown,
  namedIn,
  readAnswers,
  readAsks,
  settle,
  sharedIn,
  skip,
  unshowable,
} from "../src/asks.ts";
import type { Ask, Shown } from "../src/asks.ts";

const YES_NO = [{ label: "Yes", effect: "It goes out now." }, { label: "No" }];
function asks(args: unknown, before: ReadonlyArray<Ask> = [], now = 5): Array<Ask> {
  const read = readAsks(args, before, now);
  if (read instanceof Error) {
    throw read;
  }
  return read;
}

const file = (id: string, name: string, contentType = "image/png"): Shown => ({
  id,
  name,
  contentType,
  size: 1,
});

const secretQuestion = (secret: JsonObject) => ({
  questions: [{ question: "Add your Limrun key", secret }],
});

const waiver = (...fields: Array<JsonObject>) =>
  fillQuestion({ site: "waiver.example.com", fields });

const fillQuestion = (fill: JsonObject, more: JsonObject = {}) => ({
  questions: [{ question: "Sign in?", fill, ...more }],
});

const read = (...fields: Array<JsonObject>) => asks(waiver(...fields))[0]?.fill?.fields;

describe("questions to an agent's owner", () => {
  it("reads several, each with its options and the agent's pick", () => {
    const read = asks({
      questions: [
        { question: " Release it? ", why: "All tests pass.", options: YES_NO, pick: "Yes" },
        { question: "What shall it be called?" },
      ],
    });
    expect(read).toEqual([
      expect.objectContaining({
        question: "Release it?",
        why: "All tests pass.",
        options: YES_NO,
        pick: "Yes",
        at: 5,
      }),
      expect.objectContaining({ question: "What shall it be called?", options: [] }),
    ]);
    expect(asksText(read)).toBe(
      "**1. Release it?**\nAll tests pass.\n- Yes (my pick): It goes out now.\n- No\n\n**2. What shall it be called?**",
    );
  });

  it("says what is wrong with others", () => {
    const wrong: Array<[unknown, string]> = [
      [{}, "questions is missing"],
      [{ questions: [{}] }, "A question is missing"],
      [{ questions: [{ question: "A?", options: [{ label: "Yes" }] }] }, "2 to 5 options"],
      [{ questions: [{ question: "A?", options: YES_NO, pick: "Maybe" }] }, "pick must be"],
      [{ questions: [{ question: "A?", options: [...YES_NO, { label: "No" }] }] }, "twice"],
      [{ questions: [{ question: "A?" }, { question: "A?" }] }, "twice"],
      [{ questions: [{ question: "x".repeat(201) }] }, "longer than"],
      [{ questions: Array.from({ length: 11 }, (_, at) => ({ question: `${at}` })) }, "at most"],
    ];
    for (const [args, says] of wrong) {
      expect(() => asks(args)).toThrow(says);
    }
  });

  it("asks for a secret with everything but its value, which it asks for anew once something changes", () => {
    const secret = {
      name: "LIMRUN_API_KEY",
      kind: "request",
      hosts: ["https://API.limrun.com"],
      link: "https://console.limrun.com/keys",
    };
    const before = asks(secretQuestion(secret));
    expect(before[0]).toMatchObject({
      options: [],
      secret: {
        name: "LIMRUN_API_KEY",
        use: {
          kind: "proxy",
          hosts: ["api.limrun.com"],
          header: "Authorization: Bearer {secret}",
        },
        link: "https://console.limrun.com/keys",
      },
    });
    expect(asksText(before)).toBe(
      "**Add your Limrun key**\nOpen the conversation to add it there.",
    );
    expect(asks(secretQuestion(secret), before)[0]?.id).toBe(before[0]?.id);
    const elsewhere = { ...secret, hosts: ["api.example.com"] };
    expect(asks(secretQuestion(elsewhere), before)[0]?.id).not.toBe(before[0]?.id);
    expect(asks(secretQuestion({ name: "CARD", kind: "card" }))[0]?.secret?.use).toEqual({
      kind: "typed",
      form: "card",
      card: "",
    });
  });

  it("says what is wrong with a secret it asks for", () => {
    const wrong: Array<[JsonObject, string]> = [
      [{ secret: "KEY" }, "an object"],
      [{ secret: { name: "my key", kind: "env" } }, "named like an environment variable"],
      [{ secret: { name: "KEY" } }, "kind is request, env, card or text"],
      [{ secret: { name: "KEY", kind: "request" } }, "needs hosts"],
      [{ secret: { name: "KEY", kind: "request", hosts: ["*"] } }, "name the hosts"],
      [{ secret: { name: "KEY", kind: "env", link: "javascript:alert(1)" } }, "https address"],
      [
        { secret: { name: "KEY", kind: "env" }, options: [{ label: "Yes" }, { label: "No" }] },
        "no options",
      ],
    ];
    for (const [of, says] of wrong) {
      expect(() => asks({ questions: [{ question: "Add it", ...of }] })).toThrow(says);
    }
  });

  it("asks to fill in a page, with what the agent would put there but never a password", () => {
    const letters = { label: "Letters in the picture", kind: "text" };
    const fill: JsonObject = {
      site: "https://Accounts.Example.com/signin?x=1",
      fields: [
        { ...letters, value: "rodimet" },
        { label: "Password", kind: "password" },
      ],
    };
    const before = asks(fillQuestion(fill));
    expect(before[0]?.fill).toEqual({ ...fill, site: "accounts.example.com" });
    expect(asksText(before)).toContain("Open the conversation to fill it in there.");
    expect(asks(fillQuestion(fill), before)[0]?.id).toBe(before[0]?.id);
    const read = { ...fill, fields: [{ ...letters, value: "rodinet" }] };
    expect(asks(fillQuestion(read), before)[0]?.id).not.toBe(before[0]?.id);
    const field = { label: "Password", kind: "password" };
    const wrong: Array<[JsonObject, string, JsonObject?]> = [
      [{ fields: [field] }, "needs the site"],
      [{ site: "example.com", fields: [] }, "1 to 6 fields"],
      [{ site: "example.com", fields: [{ kind: "text" }] }, "needs a label"],
      [{ site: "example.com", fields: [{ label: "PIN", kind: "pin" }] }, "kind is password"],
      [{ site: "example.com", fields: [{ ...field, value: "x" }] }, "hidden from you"],
      [{ site: "example.com", fields: [field, { ...field, label: "password " }] }, "differ"],
      [fill, "no options", { options: [{ label: "Yes" }, { label: "No" }] }],
    ];
    for (const [one, says, more] of wrong) {
      expect(() => asks(fillQuestion(one, more))).toThrow(says);
    }
  });

  it("asks to choose one or any number of what a page offers, and refuses what it doesn't offer", () => {
    const age = { label: "Age group", kind: "select", options: ["18-35", "36-60", "60+"] };
    const ills = { label: "Conditions", kind: "multi_select", options: ["Asthma", "Back", "Knee"] };
    expect(
      read({ ...age, value: " 36-60 " }, { ...ills, values: ["Knee", "Asthma", "Knee"] }),
    ).toEqual([
      { ...age, value: "36-60" },
      { ...ills, values: ["Asthma", "Knee"] },
    ]);
    expect(read(age, { ...ills, values: [] })).toEqual([age, ills]);
    expect(
      read(
        { ...age, other: true, options: [...age.options, "Other (please specify)"] },
        { ...ills, other: false, options: [...ills.options, "Other"] },
      ),
    ).toEqual([
      { ...age, other: true },
      { ...ills, options: [...ills.options, "Other"] },
    ]);
    const countries = Array.from({ length: 250 }, (_, index) => `The Republic of ${index}`);
    expect(read({ ...age, options: countries })).toHaveLength(1);
    const wrong: Array<[JsonObject, string]> = [
      [{ label: "Age", kind: "select" }, "needs options"],
      [{ ...age, options: [] }, "needs options"],
      [{ ...age, options: ["Yes", ""] }, "each option"],
      [{ ...age, options: ["Yes", "Yes "] }, "differ"],
      [{ ...age, value: "61" }, "one of its options"],
      [{ ...age, values: ["60+"] }, "no multi_select"],
      [{ ...ills, value: "Knee" }, "is a list"],
      [{ ...ills, values: ["Hip"] }, "one of its options"],
      [{ ...ills, options: countries }, "has to fit 4000"],
      [{ ...age, kind: "text" }, "has options"],
      [{ label: "Name", kind: "text", other: true }, "has options"],
      [{ ...age, other: "Yes" }, "true or false"],
      [{ ...age, other: true, options: ["Other"] }, "needs options"],
      [{ ...age, kind: "password" }, "has options"],
    ];
    for (const [field, says] of wrong) {
      expect(() => asks(waiver(field))).toThrow(says);
    }
  });

  it("asks for several of its options, with all that the agent recommends", () => {
    const options = ["Cache", "Retries", "Logs"].map((label) => ({ label }));
    const of = (more: JsonObject) => ({ questions: [{ question: "Build?", options, ...more }] });
    const [first] = asks(of({ multiple: true, picks: ["Logs", "Cache"] }));
    expect(first).toMatchObject({ multiple: true, picks: ["Cache", "Logs"] });
    expect(first).not.toHaveProperty("pick");
    expect(asks(of({ multiple: true, pick: "Logs" }))[0]?.picks).toEqual(["Logs"]);
    expect(asks(of({ multiple: false, pick: "Logs" }))[0]).not.toHaveProperty("multiple");
    expect(asksText(first === undefined ? [] : [first])).toContain("- Cache (my pick)");
    expect(asks(of({ multiple: true }), first === undefined ? [] : [first])[0]?.id).not.toBe(
      first?.id,
    );
    const many = Array.from({ length: 11 }, (_, index) => ({ label: `Fix ${index}` }));
    expect(asks(of({ multiple: true, options: many.slice(1) }))[0]?.options).toHaveLength(10);
    const wrong: Array<[JsonObject, string]> = [
      [{ multiple: true, options: many }, "2 to 10 options"],
      [{ options: many }, "2 to 5 options"],
      [{ multiple: true, options: [] }, "several of"],
      [{ multiple: "yes" }, "true or false"],
      [{ multiple: true, picks: ["Tea"] }, "list of labels"],
      [{ picks: ["Logs"] }, "takes one answer"],
    ];
    for (const [more, says] of wrong) {
      expect(() => asks(of(more))).toThrow(says);
    }
  });

  it("asks for a sign-in with nothing else to answer", () => {
    const connect = { connector: "gmail", for: "send" };
    const of = (more: JsonObject = {}) => ({
      questions: [{ question: "Sign in?", connect, ...more }],
    });
    expect(asks(of())[0]).toMatchObject({
      connect: { connector: "gmail", purpose: "send" },
      options: [],
    });
    expect(() => asks(of({ options: [{ label: "Yes" }, { label: "No" }] }))).toThrow("no options");
    expect(() => asks(of({ secret: { name: "KEY", kind: "env" } }))).toThrow();
  });

  it("shows a picture or a page with a question and each option, and asks anew when one changes", () => {
    const args = {
      questions: [
        {
          question: "Which?",
          shows: "all.png",
          options: [
            { label: "Tabs", about: "Always there.", effect: "I build it.", shows: "menu.html" },
            { label: "Drawer", against: "One press more.", shows: "menu.html" },
            { label: "Neither" },
          ],
        },
      ],
    };
    expect(namedIn(args)).toEqual(["all.png", "menu.html"]);
    expect(sharedIn(args)).toEqual(["menu.html"]);
    const files = new Map([
      ["all.png", file("1", "all.png")],
      ["menu.html", file("2", "menu.html", "text/html")],
    ]);
    const read = (of: ReadonlyMap<string, Shown>, before: ReadonlyArray<Ask> = []) => {
      const found = readAsks(args, before, 5, of);
      return found instanceof Error ? [] : found;
    };
    const before = read(files);
    expect(before).toMatchObject([
      { shows: { id: "1" }, options: [{ shows: { id: "2" } }, { shows: { id: "2" } }, {}] },
    ]);
    expect(asksText(before)).toContain("- Tabs: Always there. I build it.");
    expect(asksText(before)).toContain("- Drawer: Against it: One press more.");
    expect(formatShown(before)).toHaveLength(1);
    expect(formatShown(asks({ questions: [{ question: "A?" }] }))).toEqual([]);
    expect(read(files, before)[0]?.id).toBe(before[0]?.id);
    const redrawn = new Map([...files, ["menu.html", file("3", "menu.html", "text/html")]]);
    expect(read(redrawn, before)[0]?.id).not.toBe(before[0]?.id);
  });

  it("says which files a question can't show", () => {
    const page = { name: "a.html", contentType: "text/html; charset=utf-8" };
    expect(unshowable({ name: "a.png", contentType: "image/png" }, undefined)).toBeUndefined();
    expect(unshowable({ name: "a.pdf", contentType: "application/pdf" }, undefined)).toContain(
      "neither a picture",
    );
    expect(unshowable(page, undefined)).toBeUndefined();
    expect(unshowable(page, "<p>One for all</p>")).toContain("onShow");
    expect(unshowable(page, "pi.onShow(draw)")).toBeUndefined();
  });

  it("keeps a question that is asked again, and withdraws those left out", () => {
    const before = asks({ questions: [{ question: "A?" }, { question: "B?" }] });
    const after = asks({ questions: [{ question: "B?" }, { question: "C?" }] }, before);
    expect(after.map(({ question }) => question)).toEqual(["B?", "C?"]);
    expect(after[0]?.id).toBe(before[1]?.id);
    expect(asks({ questions: [] }, before)).toEqual([]);
  });

  it("rejects a press after the same question changed its meaning or any part of a batch closed", () => {
    const first = { question: "Release?", options: YES_NO, why: "To the preview.", pick: "Yes" };
    const before = asks({ questions: [first, { question: "Notify?" }] });
    const answers = before.map(({ id }) => ({ id, text: "Yes" }));
    for (const changed of [
      { ...first, why: "To everyone." },
      { ...first, options: [{ label: "Yes", effect: "Send it tomorrow." }, { label: "No" }] },
      {
        ...first,
        options: [{ ...YES_NO[0], against: "It can't be taken back." }, { label: "No" }],
      },
      { ...first, pick: "No" },
    ]) {
      const after = asks({ questions: [changed, { question: "Notify?" }] }, before);
      expect(after[0]?.id).not.toBe(before[0]?.id);
      expect(settle(after, answers)).toBeUndefined();
    }
    expect(settle(before.slice(1), answers)).toBeUndefined();
    expect(settle(before, [...answers, ...answers])).toBeUndefined();
    expect(asks({ questions: [first] }, before)[0]?.id).toBe(before[0]?.id);
  });

  it("brings an answer with its question, and leaves the others open", () => {
    const open = asks({ questions: [{ question: "A?" }, { question: "B?" }] });
    const [a, b] = open;
    const first = settle(open, [{ id: a?.id ?? "", text: "Yes" }]);
    expect(first).toEqual({ text: "A?\n→ Yes\n\nNot answered yet: B?", left: [b] });
    expect(settle(first?.left ?? [], [{ id: a?.id ?? "", text: "No" }])).toBeUndefined();
    expect(
      settle(
        open,
        open.map(({ id }) => ({ id, text: "Yes" })),
      ),
    ).toEqual({
      text: "A?\n→ Yes\n\nB?\n→ Yes",
      left: [],
    });
  });

  it("closes questions without an answer, and says which", () => {
    const open = asks({ questions: [{ question: "A?" }, { question: "B?" }, { question: "C?" }] });
    const ids = open.slice(0, 2).map(({ id }) => id);
    expect(skip(open, ids)).toEqual({
      left: open.slice(2),
      note: "Skipped without an answer: A? · B?",
    });
    expect(skip(open, ["gone"])).toEqual({ left: open, note: undefined });
  });

  it("takes only answers that name a question and say something", () => {
    expect(readAnswers([{ id: "a", text: " Yes " }])).toEqual([{ id: "a", text: "Yes" }]);
    for (const wrong of [undefined, [], [{ id: "a" }], [{ id: "a", text: " " }], "Yes"]) {
      expect(readAnswers(wrong)).toBeUndefined();
    }
  });
});
