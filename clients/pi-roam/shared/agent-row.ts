import type { ScheduleRow } from "./schedule-label.ts";

/** How far a branch an agent committed to has got, as GitHub last said (`Landing` in the Worker). */
export type AgentLanding = {
	/** `owner/name` on GitHub. */
	readonly repo: string;
	readonly branch: string;
	/** `pushed` is on GitHub but not on the default branch; `merged` is on it; `released` is on the branch a repository releases from. */
	readonly stage: "unpushed" | "pushed" | "open" | "closed" | "merged" | "released";
	readonly pull?: number | undefined;
	/** Nothing more is expected: it is as far as its repository takes work, or its pull request was closed. */
	readonly over: boolean;
};

/** One of the things a conversation is about (`Topic` in the Worker). */
export type AgentTopic = {
	readonly title: string;
	readonly state: "yours" | "open" | "later" | "done";
	readonly note?: string | undefined;
};

/** A picture or a web page that goes with a question (`Shown` in the Worker). */
export type ShownFile = {
	readonly id: string;
	readonly name: string;
	readonly contentType: string;
	readonly size: number;
	/** Of a picture, in pixels. */
	readonly width?: number | undefined;
	readonly height?: number | undefined;
};

export type AskOption = {
	readonly label: string;
	readonly about?: string | undefined;
	readonly against?: string | undefined;
	readonly effect?: string | undefined;
	readonly shows?: ShownFile | undefined;
};

/** How agents use a secret (`SecretUse` in the Worker). */
export type AskedSecretUse =
	| { readonly kind: "proxy"; readonly hosts: string[]; readonly header: string }
	| { readonly kind: "proxy"; readonly hosts: string[]; readonly basicUser: string }
	| { readonly kind: "env" }
	| { readonly kind: "typed"; readonly form: "text" }
	| { readonly kind: "typed"; readonly form: "card"; readonly card: string };

export type AskedSecret = {
	readonly name: string;
	readonly use: AskedSecretUse;
	/** The page where its owner makes or finds the value. */
	readonly link?: string | undefined;
};

export type AskedSignIn = {
	readonly connector: string;
	readonly purpose: "agents" | "send";
	/** The name of the service. */
	readonly service?: string | undefined;
	/** Which of the directory it is. */
	readonly serviceId?: string | undefined;
	/** The ID of the app it goes through. */
	readonly client?: string | undefined;
};

/** `value` and `values` are what the agent would put there; `other` also takes an answer in words. */
export type AskedField =
	| { readonly label: string; readonly kind: "password" | "code" }
	| { readonly label: string; readonly kind: "text"; readonly value?: string | undefined }
	| {
			readonly label: string;
			readonly kind: "select";
			readonly options: readonly string[];
			readonly other?: boolean | undefined;
			readonly value?: string | undefined;
	  }
	| {
			readonly label: string;
			readonly kind: "multi_select";
			readonly options: readonly string[];
			readonly other?: boolean | undefined;
			readonly values?: readonly string[] | undefined;
	  };

export type AskedFill = { readonly site: string; readonly fields: readonly AskedField[] };

export type AgentAsk = {
	readonly id: string;
	/** One line that makes sense on its own. */
	readonly question: string;
	readonly why?: string | undefined;
	/** None for a question that only words answer. */
	readonly options: readonly AskOption[];
	/** The label of the option the agent would take. */
	readonly pick?: string | undefined;
	/** Any number of the options can be chosen; `picks` are those the agent would take. */
	readonly multiple?: boolean | undefined;
	readonly picks?: readonly string[] | undefined;
	readonly shows?: ShownFile | undefined;
	/** The secret it asks for (`SecretAsk` in the Worker), which its owner fills in on a form. */
	readonly secret?: AskedSecret | undefined;
	/** The sign-in it asks for (`ConnectAsk` in the Worker), which its owner does from a card. */
	readonly connect?: AskedSignIn | undefined;
	/** What a page wants (`FillAsk` in the Worker), which its owner enters on a card. */
	readonly fill?: AskedFill | undefined;
};

/** An agent in the Worker's list (`GET /agents`). */
export type AgentRow = {
	readonly id: string;
	readonly owner?: string | undefined;
	readonly name: string;
	readonly task: string;
	/** Present when only the beginning of the task travelled with this row. */
	readonly taskVersion?: number | undefined;
	readonly model: string;
	readonly status: string;
	/** What it does now, or how its last run ended. */
	readonly activity?: string | undefined;
	readonly parentId?: string | undefined;
	/** `start:<parent>:<callId>` when an `agent_start` call made it. */
	readonly requestId?: string | undefined;
	/** `page` when a person started it in the page; left out when a token, another agent or the Worker did. */
	readonly startedIn?: "page" | undefined;
	/** Where it works when that is no sandbox: `runner:<id>`. */
	readonly target?: string | undefined;
	/** The addresses on GitHub whose news wakes it. */
	readonly watches?: string[] | undefined;
	readonly schedules?: ScheduleRow[] | undefined;
	/** The web apps its owner may open. */
	readonly portals?: { readonly port: number; readonly title: string }[] | undefined;
	readonly pendingApprovals: number;
	readonly usageCost: number;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly archivedAt?: number | undefined;
	/** The GitHub repository it started in, `owner/name`. */
	readonly repo?: string | undefined;
	/** The project its owner keeps it in. */
	readonly project?: { readonly id: string; readonly name: string } | undefined;
	/** Its last run ended after its owner last looked. */
	readonly unread?: boolean | undefined;
	/** When the person last wrote to it. */
	readonly askedAt?: number | undefined;
	/** The newest entry of its last run, which `needsYou` and `replies` are about. */
	readonly saidThrough?: number | undefined;
	/** A question or failure waits until the agent runs again, read or not. */
	readonly needsYou?: "approval" | "question" | "failure" | undefined;
	/** Answers its owner is likely to give. */
	readonly replies?: readonly string[] | undefined;
	/** What it asks its owner, each open until it is answered (`Ask` in the Worker). */
	readonly asks?: readonly AgentAsk[] | undefined;
	/** What its conversation is about and where each of it stood `at` that time. */
	readonly topics?: { readonly list: readonly AgentTopic[]; readonly at: number } | undefined;
	/** The steps of what it is doing, and how many of them are done. */
	readonly plan?: { readonly steps: readonly string[]; readonly done: number } | undefined;
	/** Its model turned it away, and it asks again at `at` by itself. */
	readonly retry?: { readonly at: number; readonly why: string } | undefined;
	readonly pinned?: boolean | undefined;
	/** Where its owner put it among the pinned ones: the lower, the higher up. */
	readonly pinOrder?: number | undefined;
	/** Its owner put it out of sight `at` this time, `until` that one or until it has something new. */
	readonly later?:
		| { readonly at: number; readonly until?: number | undefined; readonly pin?: boolean | undefined }
		| undefined;
	/** When it last came to need its owner. */
	readonly needsAt?: number | undefined;
	/** When it last said something its owner was to hear. */
	readonly saidAt?: number | undefined;
	/** When its owner last had its newest answer on screen. */
	readonly seenAt?: number | undefined;
	/** Left out when it committed to no branch. */
	readonly landings?: readonly AgentLanding[] | undefined;
	/** Who besides its owner reaches it; left out when nobody does. */
	readonly sharing?: "private" | "view" | "prompt" | undefined;
	/** What the reader may do with it, on another member's agent only. */
	readonly access?: "view" | "prompt" | undefined;
};
