/**
 * `query` with each `agent_id LIKE '<hex prefix>%'` term joined by the same range on `agent_id`, which SQLite answers
 * from the indexes that begin with `agent_id`; on its own, such a LIKE reads every row, as the column compares case by
 * case and LIKE doesn't. Agent ids are lowercase hex and hyphens, so the range only restates what the LIKE matches. A term
 * whose neighbours might bind to it more tightly than AND, or a query with BETWEEN, whose AND reads alike, stays as written.
 */
export function withAgentIdRanges(query: string): string {
  const tokens = tokenize(query);
  const code = tokens.flatMap((token, at) => (token.kind === "space" ? [] : [at]));
  const word = (position: number) => {
    const at = code[position];
    const token = at === undefined ? undefined : tokens[at];
    return token === undefined
      ? undefined
      : token.kind === "word"
        ? token.text.toUpperCase()
        : token.text;
  };
  if (code.some((_, position) => word(position) === "BETWEEN")) {
    return query;
  }
  const replaced = new Map<number, { end: number; text: string }>();
  for (let position = 0; position < code.length; position += 1) {
    if (word(position) !== "AGENT_ID" || word(position + 1) !== "LIKE") {
      continue;
    }
    const literalAt = code[position + 2];
    const literal = literalAt === undefined ? undefined : tokens[literalAt];
    const prefix = literal?.kind === "string" ? PREFIX.exec(literal.text)?.[1] : undefined;
    if (literalAt === undefined || prefix === undefined) {
      continue;
    }
    const qualified =
      word(position - 1) === "." && tokens[code[position - 2] ?? -1]?.kind === "word";
    const first = qualified ? position - 2 : position;
    const before = word(first - 1);
    const beforeThat = word(first - 2);
    if (
      !(before === undefined || BEFORE.has(before)) ||
      (before === "NOT" && beforeThat === "IS") ||
      !AFTER.has(word(position + 3) ?? "")
    ) {
      continue;
    }
    const start = code[first] ?? 0;
    const column = tokens
      .slice(start, (code[position] ?? 0) + 1)
      .map((token) => token.text)
      .join("");
    const term = tokens
      .slice(start, literalAt + 1)
      .map((token) => token.text)
      .join("");
    const upper = `${prefix.slice(0, -1)}${String.fromCharCode((prefix.at(-1) ?? "").charCodeAt(0) + 1)}`;
    replaced.set(start, {
      end: literalAt,
      text: `(${term} AND ${column} >= '${prefix}' AND ${column} < '${upper}')`,
    });
  }
  if (replaced.size === 0) {
    return query;
  }
  let out = "";
  for (let at = 0; at < tokens.length; at += 1) {
    const replacement = replaced.get(at);
    if (replacement === undefined) {
      out += tokens[at]?.text ?? "";
    } else {
      out += replacement.text;
      at = replacement.end;
    }
  }
  return out;
}

const PREFIX = /^'([0-9a-f-]+)%'$/;
const BEFORE = new Set([
  "(",
  ",",
  "WHERE",
  "AND",
  "OR",
  "NOT",
  "ON",
  "WHEN",
  "THEN",
  "ELSE",
  "SELECT",
  "HAVING",
]);
const AFTER = new Set([
  "",
  ")",
  ",",
  ";",
  "AND",
  "OR",
  "AS",
  "FROM",
  "GROUP",
  "ORDER",
  "LIMIT",
  "HAVING",
  "WINDOW",
  "UNION",
  "INTERSECT",
  "EXCEPT",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  "WHERE",
  "JOIN",
  "LEFT",
  "RIGHT",
  "INNER",
  "CROSS",
  "FULL",
  "NATURAL",
]);

type Token = { kind: "space" | "string" | "quoted" | "word" | "other"; text: string };

/** SQLite's tokens, as far as telling strings, quoted names, comments and words apart. */
function tokenize(sql: string): Array<Token> {
  const tokens: Array<Token> = [];
  let at = 0;
  const until = (end: number) => {
    const text = sql.slice(at, end);
    at = end;
    return text;
  };
  const closing = (close: string, from: number, doubled: boolean) => {
    let end = from;
    for (;;) {
      const found = sql.indexOf(close, end);
      if (found < 0) {
        return sql.length;
      }
      if (doubled && sql[found + 1] === close) {
        end = found + 2;
        continue;
      }
      return found + close.length;
    }
  };
  while (at < sql.length) {
    const char = sql[at] ?? "";
    const next = sql[at + 1] ?? "";
    if (/\s/.test(char)) {
      tokens.push({
        kind: "space",
        text: until(at + (/^\s+/.exec(sql.slice(at))?.[0].length ?? 1)),
      });
    } else if (char === "-" && next === "-") {
      const end = sql.indexOf("\n", at);
      tokens.push({ kind: "space", text: until(end < 0 ? sql.length : end) });
    } else if (char === "/" && next === "*") {
      const end = sql.indexOf("*/", at + 2);
      tokens.push({ kind: "space", text: until(end < 0 ? sql.length : end + 2) });
    } else if (char === "'") {
      tokens.push({ kind: "string", text: until(closing("'", at + 1, true)) });
    } else if (char === '"' || char === "`") {
      tokens.push({ kind: "quoted", text: until(closing(char, at + 1, true)) });
    } else if (char === "[") {
      tokens.push({ kind: "quoted", text: until(closing("]", at + 1, false)) });
    } else if (/[\p{L}_]/u.test(char)) {
      tokens.push({
        kind: "word",
        text: until(at + (/^[\p{L}\p{N}_$]+/u.exec(sql.slice(at))?.[0].length ?? 1)),
      });
    } else {
      tokens.push({ kind: "other", text: until(at + 1) });
    }
  }
  return tokens;
}
