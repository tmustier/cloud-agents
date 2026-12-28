import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { Approvals } from "../approvals.tsx";
import { moment } from "../schedule-label.ts";
import { WatchChips } from "../watch-chips.tsx";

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
	await page.user.click(page.screen.getByRole("button", { name: "Refuse with reason: send_email" }));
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
	await page.screen.findByText(`Ohne Antwort bis ${moment(approval.until, "de")} wird die Anfrage abgelehnt.`);
	assert.equal(page.screen.queryByRole("button"), null);
	page.render(<Approvals use={{ decide: async () => null }} approvals={[{ ...approval, until: Date.now() - 1 }]} />);
	await page.screen.findByText("Abgelaufen");
	assert.equal(page.screen.queryByRole("button"), null);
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
