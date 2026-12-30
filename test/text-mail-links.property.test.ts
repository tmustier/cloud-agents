import { expect, it, vi } from "vite-plus/test";
import { sendDraft } from "../src/gmail-sender.ts";
import { draftToSend, editedCall } from "../src/mail-edit.ts";
import { withOwnLinks } from "../src/mail-links.ts";
import { fc } from "./property.ts";

const words = fc.constantFrom("Café ☕", "e\u0301", "فطور", "Tea & cakes", "", "One\r\nTwo");
const link = fc
  .tuple(fc.constantFrom("http", "https"), fc.nat(), fc.constantFrom("a/b", "menu", "caf%C3%A9"))
  .map(([scheme, n, path]) => `${scheme}://example.org/${path}?x=${n}&y=2`);
const through = (url: string) =>
  `https://www.google.com/url?q=${encodeURIComponent(url)}&source=gmail&ust=170000&sa=E`;
const encoded = (body: string, encoding: string) => {
  const bytes = Buffer.from(body);
  switch (encoding) {
    case "quoted-printable":
      return [...bytes]
        .map((byte) => `=${byte.toString(16).padStart(2, "0")}`)
        .join("")
        .replaceAll(/.{72}(?=.)/g, "$&=\r\n");
    case "base64":
      return bytes.toString("base64");
    default:
      return bytes.toString("latin1");
  }
};

it("restores only message links in nested Gmail MIME, leaving named files and surrounding bytes intact", async () => {
  await fc.assert(
    fc.property(
      link,
      words,
      fc.constantFrom("base64", "quoted-printable", "8bit"),
      fc.constantFrom(
        'Content-Disposition: attachment; filename="urls.txt"',
        'Content-Disposition: inline; filename="urls.txt"',
        "Content-Disposition: inline; filename*=utf-8''urls.txt",
        "",
      ),
      fc.boolean(),
      (url, prefix, encoding, disposition, html) => {
        const wrapper = through(url);
        const boundary = "=_part+1.2";
        const start =
          [
            `Content-Type: multipart/mixed;\r\n boundary="${boundary}"`,
            "",
            "preamble",
            `--${boundary}`,
            "Content-Type: multipart/alternative; boundary=inner",
            "",
            "--inner",
            `Content-Type: text/${html ? "html" : "plain"}; charset=utf-8`,
          ].join("\r\n") + "\r\n";
        const end = [
          "",
          "--inner--",
          `--${boundary}`,
          disposition ? "Content-Type: text/plain" : 'Content-Type: text/plain; name="urls.txt"',
          ...(disposition ? [disposition] : []),
          "",
          wrapper,
          `--${boundary}--`,
          "epilogue",
        ].join("\r\n");
        const content = (destination: string) =>
          html
            ? `${prefix} <a href="${destination.replaceAll("&", "&amp;")}">Menu</a>`
            : `${prefix} ${destination}.`;
        const part = `Content-Transfer-Encoding: ${encoding}\r\n\r\n${encoded(content(wrapper), encoding)}`;
        const saved = start + part + end;
        const restored = withOwnLinks(saved, content(url));
        expect(restored.startsWith(start)).toBe(true);
        expect(restored.endsWith(end)).toBe(true);
        const header = "Content-Transfer-Encoding: base64\r\n\r\n";
        const body = restored.slice(start.length, -end.length);
        expect(body.startsWith(header)).toBe(true);
        expect(Buffer.from(body.slice(header.length), "base64").toString()).toBe(content(url));
        expect(withOwnLinks(restored)).toBe(restored);
      },
    ),
  );
});

it("uploads the approved version once with its edited text, recipients and thread, never a different version", async () => {
  await fc.assert(
    fc.asyncProperty(
      link,
      words,
      fc.array(fc.boolean(), { minLength: 1 }),
      async (url, greeting, versions) => {
        const to = ["guest@example.com"];
        const subject = "Picnic";
        const written = `${greeting} ${url}`;
        const draft = { mail: "gmail" };
        const call = editedCall(
          "work__send_message",
          { to: ["other@example.com"], subject, body: "Before" },
          draft,
          { to, body: written },
        );
        const wanted = draftToSend(call.name, call.args, draft);
        if (!wanted || !Array.isArray(wanted.to) || typeof wanted.body !== "string") {
          throw new Error("No draft to send");
        }
        const head = `To: ${wanted.to.join(", ")}\r\nSubject: ${String(wanted.subject)}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n`;
        const raw = Buffer.from(
          head + encoded(wanted.body.replace(url, through(url)), "base64"),
        ).toString("base64url");
        const saved = { draftId: "d1", messageId: "approved", written };
        const uploads: Array<string> = [];
        let version = "";
        let claimed = false;
        let attempts = 0;
        const claim = async () => {
          attempts += 1;
          const fresh = !claimed;
          claimed = true;
          return fresh;
        };
        vi.stubGlobal("fetch", async (endpoint: string, init: RequestInit) => {
          if (init.method !== "POST") {
            expect(endpoint.endsWith("/drafts/d1?format=raw")).toBe(true);
            return Response.json({ message: { id: version, threadId: "t1", raw } });
          }
          uploads.push(await new Response(init.body).text());
          return Response.json({ id: "sent", threadId: "t1" });
        });
        try {
          for (const current of versions) {
            version = current ? "approved" : "stale";
            await sendDraft(saved, "test", claim, () => undefined);
          }
        } finally {
          vi.unstubAllGlobals();
        }
        expect(attempts).toBe(versions.filter(Boolean).length);
        expect(uploads).toHaveLength(versions.includes(true) ? 1 : 0);
        for (const upload of uploads) {
          expect(upload).toContain(JSON.stringify({ id: "d1", message: { threadId: "t1" } }));
          expect(upload).toContain(`To: guest@example.com\r\nSubject: ${subject}\r\n`);
          const body =
            upload.split("Content-Transfer-Encoding: base64\r\n\r\n")[1]?.split("\r\n--")[0] ?? "";
          expect(Buffer.from(body, "base64").toString()).toBe(written);
        }
      },
    ),
  );
});
