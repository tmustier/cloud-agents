import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import type { RequestFormProps } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { QuestionForm } from "../cloud/request-forms.tsx";
import type { QuestionInput } from "../cloud/requests.ts";
import { useSeen } from "../cloud/session-shown.tsx";
import { ReplyChips } from "../cloud-coding/reply-chips.tsx";

const input: QuestionInput = {
	agent: "a1",
	id: "q1",
	question: "Which lunch?",
	pick: "Pizza",
	options: [{ label: "Pizza", about: "9 pounds a head." }, { label: "Sushi" }],
};

function form(over: Partial<RequestFormProps<QuestionInput, { text: string }>>) {
	const said: (string | null)[] = [];
	const props = {
		input,
		why: "",
		status: "open",
		canAnswer: true,
		pending: false,
		answer: async ({ text }: { text: string }) => void said.push(text),
		decline: async () => void said.push(null),
		...over,
	} as RequestFormProps<QuestionInput, { text: string }>;
	return { said, props };
}

it("answers a cloud agent's question with an option, with other words, or skips it", async () => {
	const page = await componentPage();
	const { said, props } = form({});
	page.render(<QuestionForm {...props} />);
	await page.user.click(await page.screen.findByRole("button", { name: /^Pizza/ }));
	const send = page.screen.getByRole("button", { name: "Send" });
	assert.ok(send.matches(":disabled"), "nothing to send before words are written");
	await page.user.type(page.screen.getByRole("textbox"), "  Neither, soup ");
	await page.user.click(send);
	await page.user.click(page.screen.getByRole("button", { name: "Skip" }));
	assert.deepEqual(said, ["Pizza", "Neither, soup", null]);
});

it("sends the options ticked together, in the order the agent gave them, with other words", async () => {
	const page = await componentPage();
	const { pick: _, ...rest } = input;
	const { said, props } = form({ input: { ...rest, multiple: true, picks: ["Pizza"] } });
	page.render(<QuestionForm {...props} />);
	await page.user.click(await page.screen.findByRole("button", { name: /Sushi/ }));
	await page.user.click(page.screen.getByRole("button", { name: /Pizza/ }));
	assert.deepEqual(said, [], "nothing goes before Send");
	await page.user.type(page.screen.getByRole("textbox"), "tea");
	await page.user.click(page.screen.getByRole("button", { name: "Send" }));
	assert.deepEqual(said, ["Pizza; Sushi; also: tea"]);
});

it("shows a question to someone who can't answer it, without a way to", async () => {
	const page = await componentPage();
	const { said, props } = form({ canAnswer: false });
	page.render(<QuestionForm {...props} />);
	const option = await page.screen.findByRole("button", { name: /^Sushi/ });
	assert.ok(option.matches(":disabled"));
	assert.equal(page.screen.queryByRole("textbox"), null);
	assert.equal(page.screen.queryByRole("button", { name: "Skip" }), null);
	assert.deepEqual(said, []);
});

it("sends Yes and No at once, and puts any other likely reply in the message box", async () => {
	const page = await componentPage();
	const sent: object[] = [];
	const written: string[] = [];
	const use = {
		send: async (of: object) => {
			sent.push(of);
			return { operation: "op" };
		},
	};
	const row = {
		id: "a1",
		name: "a1",
		task: "t",
		model: "m",
		status: "idle",
		pendingApprovals: 0,
		usageCost: 0,
		createdAt: 1,
		updatedAt: 1,
		saidThrough: 4,
		replies: ["Yes", "Use the other branch"],
	};
	const chips = (of: typeof row) => (
		<ReplyChips agent="a1" row={of} use={use} insert={(text) => written.push(text)} focus={() => written.push("|")} />
	);
	page.render(chips(row));
	await page.user.click(await page.screen.findByRole("button", { name: "Use the other branch" }));
	assert.deepEqual(written, ["Use the other branch", "|"]);
	assert.deepEqual(sent, []);
	await page.user.click(page.screen.getByRole("button", { name: "Yes" }));
	assert.deepEqual(sent, [{ agent: "a1", text: "Yes" }]);
	assert.equal(page.screen.queryByRole("button", { name: "Yes" }), null, "answered once, the replies go");
	page.render(chips({ ...row, saidThrough: 9, replies: ["No"] }));
	assert.ok(await page.screen.findByRole("button", { name: "No" }), "what it says next has replies of its own");
});

it("tells the Worker its owner has read an unread agent whose session a page shows, and nothing for a read one", async () => {
	const page = await componentPage();
	const seen: object[] = [];
	const use = {
		seen: async (of: object) => {
			seen.push(of);
			return null;
		},
	};
	function Shown({ row }: { readonly row: { unread?: boolean; saidThrough?: number } }) {
		useSeen(use, "a1", row);
		return <p>shown</p>;
	}
	page.render(<Shown row={{ unread: false, saidThrough: 4 }} />);
	await page.screen.findByText("shown");
	assert.deepEqual(seen, []);
	page.render(<Shown row={{ unread: true, saidThrough: 7 }} />);
	await waitFor(() => assert.deepEqual(seen, [{ agent: "a1", through: 7 }]));
	page.render(<Shown row={{ unread: true, saidThrough: 7 }} />);
	page.render(<Shown row={{ unread: false, saidThrough: 7 }} />);
	assert.deepEqual(seen, [{ agent: "a1", through: 7 }], "told once for what it said last");
});
