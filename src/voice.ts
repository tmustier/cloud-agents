import { decodeJwt } from "jose";
import { isJsonObject } from "./parse";

// agent-default (not a user rule): 2026-12-26 — leave space for Whisper's base64 and JSON copies within the isolate.
const MAX_BYTES = 8_000_000;

function failure(error: string, status: number): Response {
  return Response.json({ error }, { status, headers: { "cache-control": "no-store" } });
}

export async function dictate(
  request: Request,
  recognize: (audio: string) => Promise<string>,
): Promise<Response> {
  if (request.headers.get("content-type") !== "audio/wav") {
    return failure("Record a WAV file.", 415);
  }
  const size = Number(request.headers.get("content-length"));
  if (size > MAX_BYTES) {
    return failure("Record a shorter message (up to 8 MB).", 413);
  }
  if (size <= 44 || !Number.isSafeInteger(size)) {
    return failure("No recording received.", 400);
  }
  const wav = Buffer.from(await request.arrayBuffer());
  if (
    wav.length !== size ||
    wav.toString("ascii", 0, 4) !== "RIFF" ||
    wav.toString("ascii", 8, 12) !== "WAVE"
  ) {
    return failure("Invalid WAV recording.", 400);
  }
  try {
    const text = (await recognize(wav.toString("base64"))).trim();
    return text === ""
      ? failure("No speech detected. Try again.", 422)
      : new Response(text, { headers: { "cache-control": "no-store" } });
  } catch {
    return failure("Couldn't transcribe the recording. Try again.", 502);
  }
}

// https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/main/shared/live-voice/openai
const SDP_BYTES = 262_144;
const CALL =
  "https://chatgpt.com/backend-api/codex/realtime/calls?intent=quicksilver&architecture=avas";
const SIGN_IN = "Sign in to OpenAI Codex in Settings to use live voice.";

export async function liveCall(
  sdp: unknown,
  token: () => Promise<string | undefined>,
): Promise<Response> {
  if (typeof sdp !== "string" || !sdp.startsWith("v=0") || Buffer.byteLength(sdp) > SDP_BYTES) {
    return failure("Invalid voice call offer.", 400);
  }
  let access, account;
  try {
    access = await token();
    const auth = access && decodeJwt(access)["https://api.openai.com/auth"];
    account = isJsonObject(auth) ? auth["chatgpt_account_id"] : undefined;
  } catch {
    return failure(SIGN_IN, 403);
  }
  if (!access || typeof account !== "string" || account === "") {
    return failure(SIGN_IN, 403);
  }
  try {
    const response = await fetch(CALL, {
      method: "POST",
      redirect: "manual",
      headers: {
        authorization: `Bearer ${access}`,
        "chatgpt-account-id": account,
        "content-type": "application/json",
        "openai-alpha": "quicksilver=v2",
        originator: "pi",
        "user-agent": "pi-voice",
        "x-session-id": crypto.randomUUID(),
      },
      body: JSON.stringify({
        sdp,
        session: {
          model: "gpt-live-1.2-codex",
          instructions: `You are the voice interface to the user's cloud agent. Talk naturally and briefly. Delegate work and questions about the chat to the connected agent. Include all relevant details and corrections in each delegation. The agent receives delegations even while working, after its current step. A delivery receipt means the request was sent, not completed. Its progress and answers come back into this call and appear in chat. Relay them to the caller.`,
          // agent-default (not a user rule): 2026-12-26
          audio: { output: { voice: "cove" } },
          delegation: { type: "client", ack_filler: true },
        },
      }),
    });
    if (response.status === 401 || response.status === 403) {
      return failure(SIGN_IN, 403);
    }
    if (response.ok) {
      const answer = await response.text();
      if (answer.startsWith("v=0") && Buffer.byteLength(answer) <= SDP_BYTES) {
        return new Response(answer, {
          headers: { "cache-control": "no-store", "content-type": "application/sdp" },
        });
      }
    }
    return failure(`Codex Live couldn't start the call (${response.status}).`, 502);
  } catch {
    return failure("Couldn't connect to Codex Live.", 502);
  }
}
