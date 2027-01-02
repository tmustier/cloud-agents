import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { Approvals } from "../cloud/approvals.tsx";
import { Approvals as ApprovalsOfAnyPlugin } from "../cloud/contract.web.ts";
import cloudPage from "../cloud/web.tsx";
import { WatchChips } from "../cloud-coding/watch-chips.tsx";
import { moment } from "../shared/schedule-label.ts";

const approval = {
	agentId: "a",
	taskId: "1",
	key: "k",
	tool: "send_email",
	arguments: JSON.stringify({ to: "a@example.com", body: "Hello" }),
	createdAt: Date.now(),
	until: Date.now() + 60_000,
};
it("keeps a reason and a pending decision with their own call even when another has the same key", async () => {
	const page = await componentPage();
	const first = Promise.withResolvers<null>();
	const calls: object[] = [];
	const second = { ...approval, taskId: "2" };
	const use = {
		decide: async (input: object) => {
			calls.push(input);
			return calls.length === 1 ? first.promise : null;
		},
	};
	page.render(<Approvals use={use} approvals={[approval, second]} />);
	const name = "Approve: send_email";
	const [approve] = await page.screen.findAllByRole("button", { name });
	assert.ok(approve);
	await page.user.click(approve);
	const [busy, free] = page.screen.getAllByRole("textbox");
	assert.ok(busy?.matches(":disabled") && free);
	await page.user.type(free, " Please attach it ");
	assert.equal(page.screen.getAllByRole("button", { name }).length, 1);
	await page.user.click(page.screen.getByRole("button", { name: "Send back with this change: send_email" }));
	first.reject(new Error("Call closed"));
	await page.screen.findByText(/Call closed/);
	assert.deepEqual(calls, [
		{ key: "k", agentId: "a", taskId: "1", allow: true },
		{ key: "k", agentId: "a", taskId: "2", allow: false, reason: "Please attach it" },
	]);
	page.render(<Approvals use={use} approvals={[second]} />);
	await waitFor(() => assert.equal(page.screen.queryByText(/Call closed/), null));
	assert.ok(page.screen.getByDisplayValue("Please attach it"));
});

it("localises the deadline, with no decision after expiry or without permission", async () => {
	const page = await componentPage({ language: "de" });
	page.render(<Approvals use={undefined} approvals={[approval]} />);
	await page.screen.findByText(`Bis ${moment(approval.until, "de")}`);
	assert.equal(page.screen.queryByRole("button"), null);
	page.render(<Approvals use={{ decide: async () => null }} approvals={[{ ...approval, until: Date.now() - 1 }]} />);
	await page.screen.findByText("Abgelaufen");
	assert.equal(page.screen.queryByRole("button"), null);
	// Deadlines > 24.8 days (32-bit setTimeout overflow) must not immediately expire.
	const farFuture = Date.now() + 30 * 24 * 60 * 60 * 1000;
	page.render(<Approvals use={{ decide: async () => null }} approvals={[{ ...approval, until: farFuture }]} />);
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(page.screen.queryByText("Abgelaufen"), null);
	assert.ok(page.screen.getByRole("button", { name: "Genehmigen: send_email" }));
});

it("undoes one chip while another ends, and leaves a replacement agent alone", async () => {
	const page = await componentPage();
	const calls: object[] = [];
	const stop = async (input: object) => {
		calls.push(input);
		return null;
	};
	const use = { unwatch: stop, unschedule: stop };
	const url = "https://github.com/app/app/pull/12";
	const show = (agent: string) =>
		page.render(
			<WatchChips
				use={use}
				agent={agent}
				watches={[url]}
				schedules={[{ id: "s", time: { everyMinutes: 60 }, message: "Report", nextAt: Date.now() + 60_000 }]}
			/>,
		);
	show("old");
	const removeWatch = async () =>
		page.user.click(await page.screen.findByRole("button", { name: "Stop watching app#12" }));
	await removeWatch();
	show("new");
	await removeWatch();
	await page.user.click(page.screen.getByRole("button", { name: "Stop the schedule: Every hour" }));
	await page.user.click(page.screen.getByRole("button", { name: "Undo: Stop watching app#12" }));
	assert.deepEqual(calls, []);
	show("new");
	await waitFor(() => assert.deepEqual(calls, [{ agent: "new", id: "s" }]), { timeout: 8000 });
	assert.ok(page.screen.getByRole("button", { name: "Stop watching app#12" }));
});

it("shows the prepared email, not the draft id, including addresses, attachments and link destinations", async () => {
	const page = await componentPage({ viewport: { width: 410, height: 710, phone: false } });
	const row = {
		...approval,
		tool: "gmail__send_draft",
		arguments: JSON.stringify({
			draftId: "hidden-456",
			to: [{ name: "Alex", email: "alex@example.org" }],
			cc: ["cc@example.org"],
			bcc: ["bcc@example.org"],
			subject: "Tomorrow",
			attachments: ["report.pdf"],
			body: '<p>Check <a href="https://example.org/details">here</a>.</p>',
			open_url: "https://example.org/draft",
		}),
	};
	page.render(<Approvals use={{ decide: async () => null }} approvals={[row]} />);
	await page.screen.findByText("Send this email?");
	for (const text of [
		"Alex <alex@example.org>",
		"cc@example.org",
		"bcc@example.org",
		"Tomorrow",
		"report.pdf",
		"Check here (https://example.org/details).",
	])
		assert.ok(page.screen.getByText(text));
	assert.ok(page.screen.getByText(`Until ${moment(approval.until, "en")}`));
	assert.ok(page.screen.getByPlaceholderText("Or say what to change"));
	assert.equal(
		page.screen.getByRole("link", { name: "Open the draft" }).getAttribute("href"),
		"https://example.org/draft",
	);
	assert.equal(page.screen.queryByText(/hidden-456/), null);
	assert.ok(page.screen.getByRole("button", { name: "Approve: gmail__send_draft" }));
	assert.equal(document.documentElement.scrollWidth, document.documentElement.clientWidth);
});
it("offers the chat and refusal, never approval, for an id alone or a partial draft", async () => {
	const page = await componentPage();
	const calls: object[] = [];
	const use = {
		decide: async (input: object) => {
			calls.push(input);
			return null;
		},
	};
	const rows = [
		{ draftId: "1" },
		{ draft_id: "2", to: "alex@example.org" },
		{ draft_id: "3", to: [], body: "Hello" },
		{ draft_id: "4", to: "alex@example.org", body: "<p></p>" },
	].map((args, index) => ({
		...approval,
		taskId: String(index),
		tool: "gmail__send_draft",
		arguments: JSON.stringify(args),
	}));
	page.render(<Approvals use={use} approvals={rows} url="https://worker.example" />);
	const chats = await page.screen.findAllByRole("link", { name: "Open the thread" });
	assert.equal(chats.length, 4);
	assert.ok(chats.every((link) => link.getAttribute("href") === "https://worker.example/a/a"));
	assert.equal(page.screen.queryByRole("button", { name: /Approve/ }), null);
	const [no] = page.screen.getAllByRole("button", { name: "Decline: gmail__send_draft" });
	assert.ok(no);
	await page.user.click(no);
	assert.deepEqual(calls, [{ key: "k", agentId: "a", taskId: "0", allow: false }]);
});

it("draws the calls that wait for a plugin that knows only the contract's token", async () => {
	const page = await componentPage({ facets: [{ name: "tmustier.cloud", facet: cloudPage }] });
	const decided: object[] = [];
	const use = {
		decide: async (input: object) => {
			decided.push(input);
			return null;
		},
	};
	page.render(<ApprovalsOfAnyPlugin use={use} approvals={[approval]} />);
	await page.user.click(await page.screen.findByRole("button", { name: "Approve: send_email" }));
	await waitFor(() => assert.equal(decided.length, 1));
});
