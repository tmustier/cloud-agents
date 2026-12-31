import { describe, expect, it } from "vite-plus/test";
import { askLine, askLines, askView, draftIn } from "../src/ask-view.ts";

const DRAFT = {
  draft_id: "d1",
  thread_id: "t1",
  to: [
    { email: "venue@example.com", name: "The Venue" },
    { email: "ada@example.com", name: "" },
  ],
  subject: "Saturday",
  body: '<p>Hello &amp; thanks,</p><div>See <a href="https://evil.example/x">our page</a>.<br></div>',
  from: "ada@example.com",
  open_url: "https://mail.example.com/thread/t1",
};

const to = (list: string, tool = "gmail__send_message") =>
  askLine(askView(tool, { to: list, subject: "", body: "Hi" }, { mail: "gmail" }));

describe("what an approval shows", () => {
  it("draws a saved draft as the letter it is, not as its number", () => {
    const view = askView("superhuman__send_draft", { draft_id: "d1" }, DRAFT);
    expect(view).toEqual({
      title: "Send this email?",
      fields: [
        { name: "From", value: "ada@example.com" },
        { name: "To", value: "The Venue <venue@example.com>, ada@example.com" },
        { name: "Subject", value: "Saturday" },
      ],
      body: "Hello & thanks,\n\nSee our page (https://evil.example/x).",
      url: "https://mail.example.com/thread/t1",
    });
    expect(askLines(view)).toContain("Subject: Saturday\n\nHello & thanks,");
  });

  it("warns when the draft's text is unknown, and still names it", () => {
    const view = askView("superhuman__send_draft", { draft_id: "d1" });
    expect(view.warning).toContain("can’t be shown");
    expect(view.fields).toEqual([{ name: "Draft id", value: "d1" }]);
    expect(view.body).toBeUndefined();
  });

  it("leaves out no argument, also ones it does not know", () => {
    const args = { draft_id: "d1", send_at: "2027-01-01T09:00:00Z", undo: false };
    expect(askView("superhuman__send_draft", args, DRAFT).fields.slice(3)).toEqual([
      { name: "Send at", value: "2027-01-01T09:00:00Z" },
      { name: "Undo", value: "false" },
    ]);
    const share = askView("superhuman__share_thread", { with: ["a@b.c"], options: { days: 3 } });
    expect(share.title).toBe("Share thread in Superhuman?");
    expect(share.fields.map(({ name }) => name)).toEqual(["With", "Options"]);
  });

  it("shows why the agent makes the call apart from what the call would do", () => {
    const view = askView(
      "gmail__send_message",
      { to: ["venue@example.com"], subject: "Saturday", body: "Hello", reason: " To book it. " },
      { mail: "gmail" },
    );
    expect(view.why).toBe("To book it.");
    expect(view.fields.map(({ name }) => name)).toEqual(["To", "Subject"]);
    expect(askLines(view)).not.toContain("To book it.");
    expect(askView("linear__create_issue", { title: "Rain", reason: "" }).why).toBeUndefined();
    const keep = { site: "console.example", label: "Key", name: "API_KEY", reason: "For the map." };
    expect(askView("keep_secret", keep)).toMatchObject({
      title: "Keep secret API_KEY from console.example?",
      why: "For the map.",
    });
    const gone = askView("claude_artifact", { action: "delete", url: "a1", reason: "A copy." });
    expect(gone.why).toBe("A copy.");
    expect(gone.fields.map(({ name }) => name)).toEqual(["Action", "Url"]);
    expect(
      askView("type_secret", { secret: "CARD", site: "shop.example", reason: "£9" }).body,
    ).toBe("£9");
  });

  it("tells one email from another in a line, by whom it goes to and its subject", () => {
    expect(askLine(askView("superhuman__send_draft", { draft_id: "d1" }, DRAFT))).toBe(
      "Send to The Venue and 1 more? Saturday",
    );
    expect(to("venue@example.com")).toBe("Send to venue@example.com?");
    expect(to('"Lovelace, Ada" <ada@example.com>, b@example.com')).toBe(
      "Send to Lovelace, Ada and 1 more?",
    );
    expect(to("venue@example.com", "gmail__reply")).toBe("Reply to venue@example.com?");
    expect(to("venue@example.com", "gmail__forward")).toBe("Forward to venue@example.com?");
    expect(askLine(askView("superhuman__send_draft", { draft_id: "d1" }))).toBe("Send this email?");
    expect(askLine(askView("linear__create_issue", { title: "Rain" }))).toBe(
      "Create issue in Linear?",
    );
  });

  it("lets the call's own words win over the draft's, as the service does", () => {
    const args = { draft_id: "d1", to: "other@example.com" };
    expect(askView("mail__send_draft", args, DRAFT).fields).toContainEqual({
      name: "To",
      value: "other@example.com",
    });
  });

  it("takes an address in angle brackets for text, not for HTML", () => {
    const body = "Write to Ada <ada@example.com>, if 1 < 2.";
    expect(askView("mail__send_email", { to: "b@c.d", body }).body).toBe(body);
  });

  it("asks before a secret is typed, with what for", () => {
    const args = { secret: "TRIP_CARD", site: "www.example.com", reason: "Two tickets, €40" };
    expect(askView("type_secret", args)).toEqual({
      title: "Type TRIP_CARD into www.example.com?",
      fields: [],
      body: "Two tickets, €40",
    });
  });

  it("finds a draft in what the service returned, and only that one", () => {
    expect(draftIn(JSON.stringify({ drafts: [{ draft: DRAFT }] }), "d1")).toEqual(DRAFT);
    expect(draftIn(JSON.stringify({ draft: DRAFT }), "d2")).toBeUndefined();
    expect(draftIn('{"success":true,"draft_id":"d1"}', "d1")).toBeUndefined();
    expect(draftIn("not JSON", "d1")).toBeUndefined();
  });
});
