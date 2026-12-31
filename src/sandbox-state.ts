export type SandboxHostPhase =
  | "stopped"
  | "starting"
  | "running"
  | "destroying"
  | "maintenance"
  | "retired";

export type SandboxHostState = {
  readonly phase: SandboxHostPhase;
  readonly prepared: boolean;
  readonly epoch: number;
};

export const INITIAL_SANDBOX_HOST_STATE: SandboxHostState = {
  phase: "stopped",
  prepared: false,
  epoch: 0,
};

export type SandboxHostEvent =
  | { readonly kind: "beginStart" }
  | { readonly kind: "finishStart" }
  | { readonly kind: "failStart" }
  | { readonly kind: "markPrepared" }
  | { readonly kind: "beginDestroy"; readonly bumpEpoch: boolean }
  | { readonly kind: "finishDestroy" }
  | { readonly kind: "beginMaintenance" }
  | { readonly kind: "finishMaintenance" }
  | { readonly kind: "retire" }
  | { readonly kind: "reconcile"; readonly running: boolean };

/** Pure transition function for the sandbox host lifecycle; `prepared` is only ever true while `running`. */
export function transitionSandboxHost(
  state: SandboxHostState,
  event: SandboxHostEvent,
): SandboxHostState {
  switch (event.kind) {
    case "beginStart":
      if (state.phase === "retired") {
        return state;
      }
      return { ...state, phase: "starting", prepared: false };
    case "finishStart":
      if (state.phase !== "starting") {
        return state;
      }
      return { ...state, phase: "running", prepared: false };
    case "failStart":
      if (state.phase !== "starting") {
        return state;
      }
      return { ...state, phase: "stopped", prepared: false };
    case "markPrepared":
      if (state.phase !== "running") {
        return state;
      }
      return state.prepared ? state : { ...state, prepared: true };
    case "beginDestroy":
      return {
        phase: "destroying",
        prepared: false,
        epoch: event.bumpEpoch ? state.epoch + 1 : state.epoch,
      };
    case "finishDestroy":
      if (state.phase !== "destroying") {
        return state;
      }
      return { ...state, phase: "stopped", prepared: false };
    case "beginMaintenance":
      if (state.phase !== "stopped") {
        return state;
      }
      return { ...state, phase: "maintenance", prepared: false };
    case "finishMaintenance":
      if (state.phase !== "maintenance") {
        return state;
      }
      return { ...state, phase: "stopped", prepared: false };
    case "retire":
      return { ...state, phase: "retired", prepared: false };
    case "reconcile":
      if (
        state.phase === "starting" ||
        state.phase === "destroying" ||
        state.phase === "maintenance" ||
        state.phase === "retired"
      ) {
        return state;
      }
      if (event.running) {
        return state.phase === "running" ? state : { ...state, phase: "running", prepared: false };
      }
      return state.phase === "stopped" && !state.prepared
        ? state
        : { ...state, phase: "stopped", prepared: false };
  }
}

export type WorkspaceSyncPhase =
  | { readonly kind: "clean" }
  | { readonly kind: "dirty" }
  | { readonly kind: "lostWork" }
  | { readonly kind: "restoring"; readonly hadUnsaved: boolean };

export type WorkspaceSyncMarks = {
  readonly unsaved: boolean;
  readonly restoring: boolean;
};

/** Derives the explicit workspace sync phase from persisted `unsaved` / `restoring` marks and machine state. */
export function workspaceSyncPhaseOf(
  machine: { readonly running: boolean; readonly paused?: boolean },
  marks: WorkspaceSyncMarks,
): WorkspaceSyncPhase {
  if (marks.restoring) {
    return { kind: "restoring", hadUnsaved: marks.unsaved };
  }
  if (!marks.unsaved) {
    return { kind: "clean" };
  }
  return machine.running || machine.paused ? { kind: "dirty" } : { kind: "lostWork" };
}

/** Projects an explicit workspace sync phase back onto the backwards-compatible `unsaved` / `restoring` KV marks. */
export function marksOfWorkspaceSync(phase: WorkspaceSyncPhase): WorkspaceSyncMarks {
  switch (phase.kind) {
    case "clean":
      return { unsaved: false, restoring: false };
    case "dirty":
    case "lostWork":
      return { unsaved: true, restoring: false };
    case "restoring":
      return { unsaved: phase.hadUnsaved, restoring: true };
  }
}

export function beginWorkspaceRestore(
  phase: WorkspaceSyncPhase,
): Extract<WorkspaceSyncPhase, { kind: "restoring" }> {
  const hadUnsaved =
    phase.kind === "dirty" ||
    phase.kind === "lostWork" ||
    (phase.kind === "restoring" && phase.hadUnsaved);
  return { kind: "restoring", hadUnsaved };
}

export type WorkspaceRestoreResult = {
  readonly next: WorkspaceSyncPhase;
  readonly lostWork: boolean;
};

export type WorkspaceDirtyResult = {
  readonly next: WorkspaceSyncPhase;
  readonly marked: boolean;
};

export function finishWorkspaceRestore(
  phase: WorkspaceSyncPhase,
  resumed: boolean,
): WorkspaceRestoreResult {
  const hadUnsaved =
    phase.kind === "restoring"
      ? phase.hadUnsaved
      : phase.kind === "dirty" || phase.kind === "lostWork";
  return {
    next: resumed && hadUnsaved ? { kind: "dirty" } : { kind: "clean" },
    lostWork: hadUnsaved && !resumed,
  };
}

export function markWorkspaceDirty(
  phase: WorkspaceSyncPhase,
  machineRunning: boolean,
): WorkspaceDirtyResult {
  if (!machineRunning || phase.kind === "restoring" || phase.kind === "lostWork") {
    return { next: phase, marked: false };
  }
  return { next: { kind: "dirty" }, marked: true };
}

export function completeWorkspaceSave(
  phase: WorkspaceSyncPhase,
  outcome: {
    readonly changedWhilePacked: boolean;
    readonly marksUnchanged: boolean;
    readonly wasBusy: boolean;
  },
): WorkspaceSyncPhase {
  if (outcome.changedWhilePacked) {
    return { kind: "dirty" };
  }
  if (outcome.marksUnchanged && !outcome.wasBusy) {
    return { kind: "clean" };
  }
  return phase;
}

export type SetupSharingPhase =
  | { readonly kind: "idle" }
  | { readonly kind: "untouched"; readonly machine: symbol }
  | { readonly kind: "snapshotting"; readonly machine: symbol }
  | { readonly kind: "tainted" };

export const INITIAL_SETUP_SHARING_PHASE: SetupSharingPhase = { kind: "idle" };

export type SetupSharingEvent =
  | { readonly kind: "machineStarted"; readonly machine: symbol }
  | { readonly kind: "taint" }
  | { readonly kind: "beginSnapshot"; readonly machine: symbol }
  | { readonly kind: "finishSnapshot"; readonly machine: symbol }
  | { readonly kind: "reset" };

/** Ensures user actions irreversibly taint a machine so user state cannot leak into shared project snapshots. */
export function transitionSetupSharing(
  state: SetupSharingPhase,
  event: SetupSharingEvent,
): SetupSharingPhase {
  switch (event.kind) {
    case "machineStarted":
      return { kind: "untouched", machine: event.machine };
    case "taint":
      return { kind: "tainted" };
    case "beginSnapshot":
      if (state.kind !== "untouched" || state.machine !== event.machine) {
        return state;
      }
      return { kind: "snapshotting", machine: event.machine };
    case "finishSnapshot":
      if (state.kind !== "snapshotting" || state.machine !== event.machine) {
        return state;
      }
      return { kind: "idle" };
    case "reset":
      return { kind: "idle" };
  }
}

export function canSnapshotSetup(state: SetupSharingPhase, machine: symbol): boolean {
  return state.kind === "untouched" && state.machine === machine;
}

export function canKeepSetupSnapshot(state: SetupSharingPhase, machine: symbol): boolean {
  return state.kind === "snapshotting" && state.machine === machine;
}
