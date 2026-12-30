import type { AgentRecord } from "./protocol.ts";

/** The columns of an agent that Sessions copies. */
export type SessionAgent = Pick<
  AgentRecord,
  | "id"
  | "name"
  | "task"
  | "model"
  | "status"
  | "parentId"
  | "project"
  | "repo"
  | "createdAt"
  | "updatedAt"
  | "archivedAt"
  | "usageCost"
  | "target"
  | "sandbox"
>;

export function sessionAgent({
  id,
  name,
  task,
  model,
  status,
  parentId,
  project,
  repo,
  createdAt,
  updatedAt,
  archivedAt,
  usageCost,
  target,
  sandbox,
}: AgentRecord): SessionAgent {
  return {
    id,
    name,
    task,
    model,
    status,
    createdAt,
    updatedAt,
    usageCost,
    sandbox,
    ...(parentId !== undefined && { parentId }),
    ...(project !== undefined && { project }),
    ...(repo !== undefined && { repo }),
    ...(archivedAt !== undefined && { archivedAt }),
    ...(target !== undefined && { target }),
  };
}
