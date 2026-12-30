import { expect, it } from "vite-plus/test";
import type { TerminalClientMessage } from "../clients/pi-roam/shared/terminal-protocol";
import {
  decodeRunnerDataFrame,
  encodeRunnerDataFrame,
  parseRunnerControlMessage,
} from "../src/runner-protocol";
import type { RunnerControlMessage } from "../src/runner-protocol";
import { parseTerminalMessage } from "../src/terminal";
import { closeReason } from "../src/websocket-close";
import { fc } from "./property";

const unicode = fc.string({ unit: "binary" });
const name = fc.oneof(
  unicode,
  fc.constantFrom(
    "\ufeff",
    "\ufeffnet:x",
    "á",
    "🧵",
    "__proto__",
    "\ud800",
    "x".repeat(255),
    "🐑".repeat(64),
  ),
);
const idBytes = (s: string) => Buffer.byteLength(s, "utf8");
const validName = name.filter((s) => s.isWellFormed() && idBytes(s) > 0 && idBytes(s) <= 255);
const binary = fc.uint8Array();

it("runner frames preserve the exact session name and payload, including on a subview", () => {
  return fc.assert(
    fc.property(validName, binary, (id, payload) => {
      const wire = encodeRunnerDataFrame(id, payload);
      expect(wire[0]).toBe(idBytes(id));
      const view = Uint8Array.of(0, ...wire, 0).subarray(1, -1);
      expect(decodeRunnerDataFrame(view)).toEqual({ sessionId: id, payload });
      expect(decodeRunnerDataFrame(view.subarray(0, idBytes(id)))).toBeUndefined();
    }),
  );
});

it("runner ids that cannot fit on the wire are refused before sending", () => {
  return fc.assert(
    fc.property(name, (s) => {
      if (!s.isWellFormed() || idBytes(s) < 1 || idBytes(s) > 255) {
        expect(() => encodeRunnerDataFrame(s, new Uint8Array())).toThrow();
      }
    }),
  );
});

it("no malformed runner frame can alias another session's bytes", () => {
  return fc.assert(
    fc.property(binary, binary, fc.boolean(), (bytes, payload, sized) => {
      const frame = sized ? Uint8Array.of(bytes.length, ...bytes, ...payload) : bytes;
      const read = decodeRunnerDataFrame(frame);
      if (read) {
        expect(encodeRunnerDataFrame(read.sessionId, read.payload)).toEqual(frame);
      }
    }),
  );
});

const fields = fc.array(fc.tuple(unicode, unicode));
const id = validName.map((suffix) => `net:${suffix}`).filter((s) => idBytes(s) <= 255);
const control: fc.Arbitrary<RunnerControlMessage> = fc.oneof(
  fc.record({
    type: fc.constant("hello"),
    hostname: unicode,
    platform: unicode,
    cwd: unicode,
    capabilities: fc.array(unicode),
  }),
  fc.record({ type: fc.constant("open"), sessionId: validName, token: unicode }),
  fc.record({ type: fc.constant("opened"), sessionId: validName }),
  fc.record({ type: fc.constant("log"), sessionId: validName, line: unicode }),
  fc.record({ type: fc.constant("close"), sessionId: validName, reason: unicode }),
  fc.record({ type: fc.constantFrom("ping", "pong"), ts: fc.nat() }),
  fc.record({ type: fc.constant("request"), id, url: unicode, method: unicode, headers: fields }),
  fc.record({ type: fc.constant("connect"), id, authority: unicode }),
  fc.record({
    type: fc.constant("response"),
    id,
    status: fc.integer({ min: 200, max: 599 }),
    headers: fields,
  }),
  fc.record({ type: fc.constantFrom("credit", "cancel", "denied", "failed"), id }),
);
const noise = fc.oneof(unicode, fc.json(), fc.constantFrom("{", "null", "1e999", "-1e999"));
const corrupt = fc.oneof(
  fc
    .record({
      type: fc.constantFrom("open", "opened", "log", "close"),
      sessionId: name,
      token: unicode,
      line: unicode,
    })
    .map((v) => JSON.stringify(v)),
  fc
    .record({
      type: fc.constantFrom("request", "response", "connect"),
      id: name.map((s) => `net:${s}`),
      headers: fields,
      status: fc.constant(200),
      authority: unicode,
      url: unicode,
      method: unicode,
    })
    .map((v) => JSON.stringify(v)),
  fc
    .tuple(fc.constantFrom("ping", "pong"), noise)
    .map(([type, ts]) => `{"type":"${type}","ts":${ts}}`),
  noise,
);

it("a runner control that gets through can be sent back as JSON and addressed in binary", () => {
  return fc.assert(
    fc.property(control, corrupt, (valid, raw) => {
      expect(parseRunnerControlMessage(JSON.stringify(valid))).toEqual(valid);
      const read = parseRunnerControlMessage(raw);
      if (!read) {
        return;
      }
      expect(parseRunnerControlMessage(JSON.stringify(read))).toEqual(read);
      const key = "sessionId" in read ? read.sessionId : "id" in read ? read.id : undefined;
      if (key !== undefined) {
        const frame = encodeRunnerDataFrame(key, new Uint8Array());
        expect(decodeRunnerDataFrame(frame)?.sessionId).toBe(key);
      }
    }),
  );
});

const cells = fc.integer({ min: 1, max: 1000 });
const client: fc.Arbitrary<TerminalClientMessage> = fc.oneof(
  fc.constant({ type: "ping" }),
  fc.record({ type: fc.constant("resize"), cols: cells, rows: cells }),
  fc.record({ type: fc.constant("ack"), bytes: fc.nat() }),
);
const count = fc.oneof(
  noise,
  fc.integer({ min: -3, max: 1002 }).map(String),
  fc.constantFrom("1e999", "0.5", "9007199254740992"),
);

it("Pi terminal commands read back unchanged; noise cannot credit a fraction or resize outside the grid", () => {
  return fc.assert(
    fc.property(client, count, count, noise, (valid, x, y, raw) => {
      expect(parseTerminalMessage(JSON.stringify(valid))).toEqual(valid);
      for (const line of [
        raw,
        `{"type":"ack","bytes":${x}}`,
        `{"type":"resize","cols":${x},"rows":${y}}`,
      ]) {
        const read = parseTerminalMessage(line);
        if (read?.type === "ack") {
          expect(Number.isSafeInteger(read.bytes) && read.bytes >= 0).toBe(true);
        } else if (read?.type === "resize") {
          for (const n of [read.cols, read.rows]) {
            expect(Number.isInteger(n) && n > 0 && n <= 1000).toBe(true);
          }
        }
      }
    }),
  );
});

it("close reasons keep the longest whole UTF-8 prefix that fits the control frame", () => {
  return fc.assert(
    fc.property(name, unicode, fc.nat({ max: 130 }), (start, end, n) => {
      const reason = (start + "x".repeat(n) + end).toWellFormed();
      const kept = closeReason(reason);
      expect(kept.isWellFormed() && reason.startsWith(kept)).toBe(true);
      expect(idBytes(kept)).toBeLessThanOrEqual(123);
      const [next] = reason.slice(kept.length);
      if (next !== undefined) {
        expect(idBytes(kept + next)).toBeGreaterThan(123);
      }
    }),
  );
});
