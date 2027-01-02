import { trueLinks } from "./ask-view";

type Part = { head: string; body: string };

const split = (raw: string): Part & { gap: string } => {
  const gap = /\r?\n\r?\n/.exec(raw);
  return gap === null
    ? { head: raw, gap: "", body: "" }
    : { head: raw.slice(0, gap.index), gap: gap[0], body: raw.slice(gap.index + gap[0].length) };
};

const header = (head: string, name: string): string =>
  new RegExp(String.raw`^${name}:[ \t]*(.*(?:\r?\n[ \t].*)*)`, "im")
    .exec(head)?.[1]
    ?.replaceAll(/\r?\n[ \t]+/g, " ")
    .trim() ?? "";

const parameter = (value: string, name: string): string | undefined => {
  const found = new RegExp(String.raw`;\s*${name}\s*=\s*(?:"([^"]*)"|([^\s;]+))`, "i").exec(value);
  return found?.[1] ?? found?.[2];
};

export const bytesOf = (binary: string) => Uint8Array.from(binary, (one) => one.charCodeAt(0));
const binaryOf = (bytes: Uint8Array): string => {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x80_00) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x80_00));
  }
  return binary;
};

// Google leaves the "=17" of `ust=1798…` as it is, which would be read as a control character.
const fromQuotedPrintable = (body: string): string =>
  body
    .replaceAll(/=[ \t]*\r?\n/g, "")
    .replaceAll(/=(0[9ADad]|[2-9A-Fa-f][0-9A-Fa-f])/g, (_, code: string) =>
      String.fromCharCode(Number.parseInt(code, 16)),
    );

function textOf(encoding: string, body: string): string | undefined {
  try {
    const binary =
      encoding === "base64"
        ? atob(body.replaceAll(/\s/g, ""))
        : encoding === "quoted-printable"
          ? fromQuotedPrintable(body)
          : body;
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytesOf(binary));
  } catch {
    return undefined;
  }
}

const toBase64 = (binary: string) => btoa(binary).replaceAll(/.{76}/g, "$&\r\n").trimEnd();

function textWithOwnLinks(raw: string, isHtml: boolean, written: string): string {
  const { head, gap, body } = split(raw);
  const encoding = header(head, "Content-Transfer-Encoding").toLowerCase();
  const text = textOf(encoding, body);
  if (text === undefined) {
    return raw;
  }
  const own = trueLinks(text, isHtml, written);
  if (own === text) {
    return raw;
  }
  const isNamed = encoding !== "";
  const kept = isNamed
    ? head.replace(
        /^(Content-Transfer-Encoding:)[ \t]*.*(?:\r?\n[ \t].*)*/im,
        (_, name: string) => `${name} base64`,
      )
    : `${head}\r\nContent-Transfer-Encoding: base64`;
  return `${kept}${gap}${toBase64(binaryOf(new TextEncoder().encode(own)))}`;
}

// Gmail's MCP server routes links through Google's redirect page. This puts the email's own links back in its MIME
// source and leaves every other byte as it is. `written` is the text as it was sent to Google.
export function withOwnLinks(raw: string, written = ""): string {
  const { head, gap, body } = split(raw);
  const type = header(head, "Content-Type");
  const disposition = header(head, "Content-Disposition");
  if (
    /^attachment\b/i.test(disposition) ||
    /;\s*filename(?:\*\d*\*?)?\s*=/i.test(disposition) ||
    /;\s*name(?:\*\d*\*?)?\s*=/i.test(type)
  ) {
    return raw;
  }
  const boundary = parameter(type, "boundary");
  if (/^multipart\//i.test(type) && boundary !== undefined) {
    const mark = boundary.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
    const pieces = body.split(
      new RegExp(String.raw`((?:^|\r?\n)--${mark}(?:--)?[ \t]*(?:\r?\n|$))`),
    );
    // In MIME, the text before the first boundary and after the last belongs to no part.
    return `${head}${gap}${pieces
      .map((piece, index) =>
        index % 2 === 1 || index === 0 || index === pieces.length - 1
          ? piece
          : withOwnLinks(piece, written),
      )
      .join("")}`;
  }
  const kind = /^text\/(plain|html)\b/i.exec(type)?.[1]?.toLowerCase();
  const isReadable = /^(?:utf-?8|us-ascii)$/i.test(parameter(type, "charset") ?? "us-ascii");
  return kind === undefined || !isReadable ? raw : textWithOwnLinks(raw, kind === "html", written);
}

export const fromBase64Url = (text: string): string =>
  atob(text.replaceAll("-", "+").replaceAll("_", "/"));
