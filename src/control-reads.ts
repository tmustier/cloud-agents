import type { Control } from "./control";

type Stub = DurableObjectStub<Control>;

type Read =
  | "agent"
  | "agentConnections"
  | "agentDetails"
  | "agentEnvironmentVersion"
  | "agentSecrets"
  | "agentTree"
  | "antigravityPlan"
  | "approvedCard"
  | "archivePlan"
  | "billedOf"
  | "connector"
  | "connectorCatalog"
  | "connectorList"
  | "connectorProblems"
  | "connectorToolGate"
  | "costSettings"
  | "credentialInfo"
  | "credential"
  | "fleetText"
  | "getFile"
  | "getRunner"
  | "gitHubWatches"
  | "givenOnceProblem"
  | "goesOn"
  | "hasAntigravityLineage"
  | "hasSender"
  | "howOwnerDecides"
  | "instructions"
  | "isWorkBelow"
  | "keepNeedsApproval"
  | "listAgents"
  | "loadProfile"
  | "mayWake"
  | "network"
  | "openProject"
  | "ownProviders"
  | "pickedSandboxSize"
  | "planLimits"
  | "profile"
  | "profiles"
  | "projectImages"
  | "renewalPays"
  | "sandboxProvider"
  | "sandboxReport"
  | "sandboxSettings"
  | "sandboxSize"
  | "senderAddress"
  | "signInAbout"
  | "siteVisits"
  | "waitingIn"
  | "withoutTypedSecrets"
  | "workerFailures"
  | "workerWatches";

/**
 * What an agent asks of Control that leaves it as a second ask would: what it has, or what it fetches or renews to
 * answer. An agent reaches these through `readAgain` alone, so a Control that ended during the call is asked again.
 */
export type ControlReads = Pick<Stub, Read>;

/** The rest, which an agent asks once: the error of a lost call doesn't say whether a change was kept. */
export type ControlWrites = Omit<Stub, Read>;
