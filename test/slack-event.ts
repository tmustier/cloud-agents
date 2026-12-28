import { signSlackRequest } from "../src/slack.ts";

export const SLACK_SECRET = "offline-slack";

export async function slackMention(
  origin: string,
  event: { user: string; ts: string; thread_ts?: string; text: string },
): Promise<Request> {
  const body = JSON.stringify({
    type: "event_callback",
    event_id: `Ev${event.ts}`,
    event: { ...event, type: "app_mention", channel: "C1", text: `<@UBOT> ${event.text}` },
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  return new Request(`${origin}/slack/events`, {
    method: "POST",
    body,
    headers: {
      "content-type": "application/json",
      "x-slack-request-timestamp": timestamp,
      "x-slack-signature": await signSlackRequest(SLACK_SECRET, timestamp, body),
    },
  });
}
