import { arr, bool, num, obj, opt, participant, type Static, str } from "@earendil-works/pi-roam/v1";
import { AskOption } from "./contract.ts";
import { messages } from "./messages.ts";
import { cloudPlugin } from "./plugin.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A question a cloud agent put to its owner, as a request of the Pi session that shows it: it counts in Pi's Inbox
 * and whatever draws a session's requests can answer it. `agent` and `id` name the question at the Worker.
 */
export const QuestionRequest = cloudPlugin.request("question", {
	version: 1,
	input: obj({
		agent: str(),
		id: str(),
		question: str(),
		options: arr(AskOption),
		pick: opt(str()),
		multiple: opt(bool()),
		picks: opt(arr(str())),
	}),
	answer: obj({ text: str({ min: 1, max: 4000 }) }),
	answeredBy: { atLeast: participant },
	raisedBy: "agents",
	// Pi closes a request after its type's time at the latest; the Worker keeps a question until it is answered.
	lasts: 90 * DAY_MS,
	title: messages.message("requestQuestion"),
	describe: ({ question }) => question,
});
export type QuestionInput = Static<typeof QuestionRequest.input>;

/**
 * A tool call of a cloud agent's that waits for a person's yes, as a request of the Pi session that shows it.
 * `agent`, `task` and `key` name the call at the Worker; `arguments` is what the tool would be given, as JSON.
 */
export const ApprovalRequest = cloudPlugin.request("approval", {
	version: 1,
	input: obj({
		agent: str(),
		key: str(),
		task: str(),
		tool: str(),
		arguments: str(),
		createdAt: num(),
		until: num(),
	}),
	answer: obj({ allow: bool(), reason: opt(str({ max: 2000 })) }),
	answeredBy: { atLeast: participant },
	raisedBy: "agents",
	// The Worker lets a call wait a day; each request is raised to last until its own call's time.
	lasts: 2 * DAY_MS,
	title: messages.message("requestApproval"),
	describe: ({ tool }) => tool,
});
export type ApprovalInput = Static<typeof ApprovalRequest.input>;

/**
 * Why a person's page declines a request whose question or call was settled at the Worker meanwhile, from the web
 * page, Slack or the command line: Pi lets only a person close it. The Worker is told nothing of such a decline.
 */
export const SETTLED_ELSEWHERE = "Settled outside Pi";
