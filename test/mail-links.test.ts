import { expect, it } from "vite-plus/test";
import { withOwnLinks } from "../src/mail-links.ts";

const through = (link: string, and = "&") =>
  `https://www.google.com/url?q=${link.replaceAll("=", "%3D").replaceAll("&", "%26")}${and}source=gmail${and}ust=1798666576603000${and}sa=E`;

/** The parts of an email by their type, decoded. */
const textOf = (source: string, kind: string) => {
  const part = source.slice(source.indexOf(`Content-Type: text/${kind}`));
  const [head = "", body = ""] = part.split("\r\n\r\n");
  expect(head).toContain("Content-Transfer-Encoding: base64");
  const encoded = body.split("\r\n--")[0] ?? "";
  return new TextDecoder().decode(
    Uint8Array.from(atob(encoded.replaceAll(/\s/g, "")), (one) => one.charCodeAt(0)),
  );
};

const email = (plain: string, html: string) =>
  [
    "To: Zoë <zoe@example.com>",
    "Subject: =?utf-8?Q?R=C3=A9union?=",
    'Content-Type: multipart/mixed;\r\n\tboundary="----=_Part_1_2.3"',
    "",
    "------=_Part_1_2.3",
    'Content-Type: multipart/alternative; boundary="----=_Part_4"',
    "",
    "------=_Part_4",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: quoted-printable",
    "",
    plain,
    "------=_Part_4",
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: quoted-printable",
    "",
    html,
    "------=_Part_4--",
    "------=_Part_1_2.3",
    'Content-Type: text/plain; name="links.txt"',
    'Content-Disposition: attachment; filename="links.txt"',
    "",
    through("https://example.com/in-a-file"),
    "------=_Part_1_2.3--",
    "",
  ].join("\r\n");

/** As Google does, whose `ust=17…` isn't escaped. */
const quoted = (text: string) =>
  text
    .replaceAll("=", "=3D")
    .replaceAll("ust=3D", "ust=")
    .replaceAll("é", "=C3=A9")
    .replaceAll(/(.{60})(?=.)/g, (line) => (/=.?$/.test(line) ? line : `${line}=\r\n`));

it("puts an email’s own links back, and leaves all else as it was", () => {
  const source = email(
    quoted(
      `Café: ${through("https://example.com/a?b=1&c=2")} or ${through("http://example.org")}.`,
    ),
    quoted(
      `<p>Café: <a href="${through("https://example.com/a?b=1&c=2", "&amp;")}">this</a> or <a href="${through("http://example.org", "&amp;")}">example.org</a></p>`,
    ),
  );
  const own = withOwnLinks(source, "Café: https://example.com/a?b=1&c=2 or example.org.");
  expect(textOf(own, "plain")).toBe("Café: https://example.com/a?b=1&c=2 or example.org.");
  expect(textOf(own, "html")).toBe(
    '<p>Café: <a href="https://example.com/a?b=1&amp;c=2">this</a> or <a href="http://example.org">example.org</a></p>',
  );
  const before = source.indexOf("------=_Part_4\r\n");
  expect(own.slice(0, before)).toBe(source.slice(0, before));
  const after = source.indexOf("------=_Part_4--");
  expect(own.slice(own.indexOf("------=_Part_4--"))).toBe(source.slice(after));
});

it("changes nothing in an email without such links, or in a character set it doesn’t know", () => {
  const plain = email(
    "Hello =C3=A9=",
    "<p>https://www.google.com/url?q=3Dhttps://mine.example</p>",
  );
  expect(withOwnLinks(plain)).toBe(plain);
  const old = `Content-Type: text/plain; charset=iso-8859-1\r\n\r\n${through("https://example.com")}`;
  expect(withOwnLinks(old)).toBe(old);
});
