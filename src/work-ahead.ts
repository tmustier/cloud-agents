// An experiment: https://github.com/tmustier/cloud-agents/issues/7
// agent-default (not a user rule): 2026-12-31 — half of the threads, and no helpers: a helper's loose ends go to its parent, and one that started agents of its own over each could multiply them.
export function worksAhead(agentId: string, parentId: string | undefined): boolean {
  const last = Number.parseInt(agentId.slice(-1), 16);
  return parentId === undefined && last % 2 === 0;
}
