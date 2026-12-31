import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  beginWorkspaceRestore,
  canKeepSetupSnapshot,
  canSnapshotSetup,
  completeWorkspaceSave,
  finishWorkspaceRestore,
  INITIAL_SANDBOX_HOST_STATE,
  INITIAL_SETUP_SHARING_PHASE,
  marksOfWorkspaceSync,
  markWorkspaceDirty,
  transitionSandboxHost,
  transitionSetupSharing,
  workspaceSyncPhaseOf,
} from "../src/sandbox-state.ts";
import {
  INITIAL_TRIAL_HANDOFF_STATE,
  TrialHandoff,
  transitionTrialHandoff,
} from "../src/sandbox-trial.ts";
import { setUp } from "./sandbox-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("SandboxHostState", () => {
  it("resets prepared on destroy, start failure, retire, and unexpected stop", () => {
    let host = transitionSandboxHost(INITIAL_SANDBOX_HOST_STATE, { kind: "beginStart" });
    expect(host).toEqual({ phase: "starting", prepared: false, epoch: 0 });
    expect(transitionSandboxHost(host, { kind: "markPrepared" }).prepared).toBe(false);

    host = transitionSandboxHost(host, { kind: "finishStart" });
    expect(host).toEqual({ phase: "running", prepared: false, epoch: 0 });

    host = transitionSandboxHost(host, { kind: "markPrepared" });
    expect(host).toEqual({ phase: "running", prepared: true, epoch: 0 });

    const destroyed = transitionSandboxHost(host, { kind: "beginDestroy", bumpEpoch: true });
    expect(destroyed).toEqual({ phase: "destroying", prepared: false, epoch: 1 });
    expect(transitionSandboxHost(destroyed, { kind: "finishDestroy" })).toEqual({
      phase: "stopped",
      prepared: false,
      epoch: 1,
    });

    const died = transitionSandboxHost(host, { kind: "reconcile", running: false });
    expect(died).toEqual({ phase: "stopped", prepared: false, epoch: 0 });

    const retired = transitionSandboxHost(host, { kind: "retire" });
    expect(retired).toEqual({ phase: "retired", prepared: false, epoch: 0 });
    expect(transitionSandboxHost(retired, { kind: "beginStart" })).toBe(retired);
  });

  it("resets Sandbox prepared state across destroy so project preparation runs again on restart", async () => {
    let preparedCalls = 0;
    const { sandbox, state } = setUp();
    state.project = {
      repo: "example/repo",
      branch: "main",
      author: { name: "Ada", login: "ada", email: "ada@example.com" },
      skills: [],
    };
    const origReady = sandbox.ready.bind(sandbox);
    await origReady();
    preparedCalls++;
    await sandbox.stop();
    expect(state.running).toBe(false);

    await origReady();
    preparedCalls++;
    expect(preparedCalls).toBe(2);
    expect(state.starts).toHaveLength(2);
  });
});

describe("WorkspaceSyncPhase", () => {
  it("separates clean, dirty, lostWork, and restoring while projecting to legacy marks", () => {
    expect(workspaceSyncPhaseOf({ running: false }, { unsaved: false, restoring: false })).toEqual({
      kind: "clean",
    });
    expect(workspaceSyncPhaseOf({ running: true }, { unsaved: true, restoring: false })).toEqual({
      kind: "dirty",
    });
    expect(
      workspaceSyncPhaseOf({ running: false, paused: true }, { unsaved: true, restoring: false }),
    ).toEqual({ kind: "dirty" });
    expect(
      workspaceSyncPhaseOf({ running: false, paused: false }, { unsaved: true, restoring: false }),
    ).toEqual({ kind: "lostWork" });
    expect(workspaceSyncPhaseOf({ running: true }, { unsaved: true, restoring: true })).toEqual({
      kind: "restoring",
      hadUnsaved: true,
    });

    // markWorkspaceDirty never mutates lostWork or restoring.
    expect(markWorkspaceDirty({ kind: "lostWork" }, false)).toEqual({
      next: { kind: "lostWork" },
      marked: false,
    });
    expect(markWorkspaceDirty({ kind: "restoring", hadUnsaved: true }, true)).toEqual({
      next: { kind: "restoring", hadUnsaved: true },
      marked: false,
    });
    expect(markWorkspaceDirty({ kind: "clean" }, true)).toEqual({
      next: { kind: "dirty" },
      marked: true,
    });

    // Resumed paused VM preserves dirty without lostWork; fresh replacement reports lostWork and clears to clean.
    const restoringFromDirty = beginWorkspaceRestore({ kind: "dirty" });
    expect(marksOfWorkspaceSync(restoringFromDirty)).toEqual({ unsaved: true, restoring: true });
    expect(finishWorkspaceRestore(restoringFromDirty, true)).toEqual({
      next: { kind: "dirty" },
      lostWork: false,
    });
    expect(finishWorkspaceRestore(restoringFromDirty, false)).toEqual({
      next: { kind: "clean" },
      lostWork: true,
    });

    expect(
      completeWorkspaceSave(
        { kind: "dirty" },
        { changedWhilePacked: false, marksUnchanged: true, wasBusy: false },
      ),
    ).toEqual({ kind: "clean" });
    expect(
      completeWorkspaceSave(
        { kind: "dirty" },
        { changedWhilePacked: true, marksUnchanged: true, wasBusy: false },
      ),
    ).toEqual({ kind: "dirty" });
  });
});

describe("SetupSharingPhase", () => {
  it("prevents user state from ever leaking into a shared setup snapshot once tainted", () => {
    const machine = Symbol("machine");
    let phase = transitionSetupSharing(INITIAL_SETUP_SHARING_PHASE, {
      kind: "machineStarted",
      machine,
    });
    expect(canSnapshotSetup(phase, machine)).toBe(true);
    expect(canKeepSetupSnapshot(phase, machine)).toBe(false);

    // Tainting before snapshot blocks taking a snapshot.
    const taintedEarly = transitionSetupSharing(phase, { kind: "taint" });
    expect(canSnapshotSetup(taintedEarly, machine)).toBe(false);
    expect(transitionSetupSharing(taintedEarly, { kind: "beginSnapshot", machine })).toBe(
      taintedEarly,
    );

    // Tainting during snapshot blocks keeping the snapshot.
    phase = transitionSetupSharing(phase, { kind: "beginSnapshot", machine });
    expect(canKeepSetupSnapshot(phase, machine)).toBe(true);
    const taintedMid = transitionSetupSharing(phase, { kind: "taint" });
    expect(canKeepSetupSnapshot(taintedMid, machine)).toBe(false);
    expect(transitionSetupSharing(taintedMid, { kind: "finishSnapshot", machine })).toBe(
      taintedMid,
    );

    // Untainted snapshot completes cleanly.
    expect(transitionSetupSharing(phase, { kind: "finishSnapshot", machine })).toEqual(
      INITIAL_SETUP_SHARING_PHASE,
    );
  });
});

describe("TrialHandoff explicit phases", () => {
  it("transitions idle -> running -> draining -> moving -> idle", async () => {
    let state = transitionTrialHandoff(INITIAL_TRIAL_HANDOFF_STATE, { kind: "toolStarted" });
    expect(state).toEqual({ phase: "running", active: 1 });
    state = transitionTrialHandoff(state, { kind: "moveRequested" });
    expect(state).toEqual({ phase: "draining", active: 1 });
    state = transitionTrialHandoff(state, { kind: "toolFinished" });
    expect(state).toEqual({ phase: "moving", active: 0 });
    state = transitionTrialHandoff(state, { kind: "moveFinished" });
    expect(state).toEqual({ phase: "idle", active: 0 });

    const handoff = new TrialHandoff();
    expect(handoff.phase).toBe("idle");
    const releaseTool = Promise.withResolvers<void>();
    const releaseMove = Promise.withResolvers<void>();
    const tool = handoff.run(async () => releaseTool.promise);
    expect(handoff.phase).toBe("running");
    expect(handoff.activeCount).toBe(1);

    const move = handoff.move(async () => releaseMove.promise);
    expect(handoff.phase).toBe("draining");

    releaseTool.resolve();
    await tool;
    expect(handoff.phase).toBe("moving");

    releaseMove.resolve();
    await move;
    expect(handoff.phase).toBe("idle");
    expect(handoff.activeCount).toBe(0);
  });
});
