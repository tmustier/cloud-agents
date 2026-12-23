/** Pi puts a session's folder at `scratch/<session id>` beside a machine's uploads folder. */
export const HOME = "/cloud";
export const SESSION = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const AGENT_FOLDER = new RegExp(`^${HOME}/agents/(${SESSION})$`);

/** The folder of an agent started elsewhere, in the session that shows it. */
export const folderOfAgent = (agent: string): string => `${HOME}/agents/${agent}`;

const REPO_FOLDER = new RegExp(`^${HOME}/(?!(?:scratch|agents|uploads)/)([\\w-]+/[\\w.-]+)$`);

/** The GitHub repository a folder of the Cloud machine stands for, or "": a session started there gets a copy of its own. */
export const repoIn = (folder: string): string => REPO_FOLDER.exec(folder)?.[1] ?? "";

/** The agent started elsewhere that `folder` belongs to, or "". */
export const agentIn = (folder: string): string => AGENT_FOLDER.exec(folder)?.[1] ?? "";
