import { expect, it } from "vite-plus/test";
import { watchLabel } from "../clients/pi-roam/shared/watch-label.ts";
import { parseWorkerName, readWorkerIssue, workerIssuesUrl } from "../src/worker-watch.ts";

// As Cloudflare sent it on 2026-12-23, without the fields that aren't read.
const ALERT = {
  data: {
    issue: {
      id: "d7049b68-f9a0-47f2-845e-94235c734fd7",
      title:
        "TypeError · Cannot read properties of undefined (reading 'total') · at priceOf (file:///bundle/index.js)",
      type: "ISSUE_TYPE_EXCEPTION",
      status: "ISSUE_STATUS_ACTIVE",
      count: "2",
      first_observed: "2026-12-23T16:03:25.914Z",
      last_observed: "2026-12-23T16:03:26.107Z",
      services: [{ type: "SERVICE_TYPE_WORKER", name: "shop" }],
    },
  },
  alert_type: "workers_observability_real_time_issue",
  event_id: "9de6c8cf-d235-47f4-9c7f-1ac06b641a34",
};

it("reads which Worker fails and how", () => {
  const issue = readWorkerIssue(ALERT);
  expect(issue?.id).toBe(ALERT.event_id);
  expect(issue?.workers).toEqual(["shop"]);
  expect(issue?.text).toContain("at priceOf (file:///bundle/index.js)");
  expect(issue?.text).toContain("Kind: exception. Seen 2 times");
});

it("ignores Cloudflare's test message and other alerts", () => {
  expect(readWorkerIssue({ text: "Hello World!", severity: "INFO" })).toBeUndefined();
  expect(readWorkerIssue({ ...ALERT, alert_type: "workers_alert" })).toBeUndefined();
});

it("takes only names a Worker can have, and labels a watch with it", () => {
  expect(parseWorkerName(" KB-view ")).toBe("kb-view");
  expect(parseWorkerName("https://kb.example.com/x")).toBeUndefined();
  expect(watchLabel(workerIssuesUrl("kb-view"))).toBe("kb-view");
});
